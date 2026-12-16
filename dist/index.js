import process from "node:process";
import { Buffer } from "node:buffer";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { LlmAdapter, LlmError, resolveRetryPolicy, textOnlyImageText } from "@deepseek-ai/dsh-llm";
import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { accessSync, chmodSync, constants, copyFileSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { Agent, get } from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
// src/shared/constants.ts
const PLUGIN_ID = "dsh-third-kernel";
const ROUTE_PREFIX = "third-kernel-";
const API_PREFIX = "/api/third-kernel";
const DEFAULT_MODEL_ID = "default";
const KERNEL_IDS = [
	"codex",
	"claude",
	"agy"
];
const KERNEL_META = {
	codex: {
		id: "codex",
		name: "Codex",
		shortName: "Codex",
		command: "codex",
		provider: `${ROUTE_PREFIX}codex`,
		docsUrl: "https://github.com/openai/codex"
	},
	claude: {
		id: "claude",
		name: "Claude Code",
		shortName: "Claude",
		command: "claude",
		provider: `${ROUTE_PREFIX}claude`,
		docsUrl: "https://docs.anthropic.com/en/docs/claude-code"
	},
	agy: {
		id: "agy",
		name: "Antigravity",
		shortName: "Antigravity",
		command: "agy",
		provider: `${ROUTE_PREFIX}agy`,
		docsUrl: "https://antigravity.google/docs/cli/reference"
	}
};
const KERNEL_ROUTE_MAP = {
	codex: KERNEL_META.codex.provider,
	claude: KERNEL_META.claude.provider,
	agy: KERNEL_META.agy.provider
};
function isKernelId(value) {
	return value === "codex" || value === "claude" || value === "agy";
}
function providerFromKernelId(id) {
	return KERNEL_ROUTE_MAP[id];
}
function kernelIdFromProvider(provider) {
	if (typeof provider !== "string" || !provider.startsWith("third-kernel-")) return void 0;
	const candidate = provider.slice(13);
	return isKernelId(candidate) ? candidate : void 0;
}
// src/host/server/index.ts
var RequestError = class extends Error {
	status;
	constructor(message, status = 400) {
		super(message);
		this.name = "RequestError";
		this.status = status;
	}
};
async function readJsonObject(request) {
	let body;
	try {
		const text = await request.text();
		body = text.trim().length > 0 ? JSON.parse(text) : {};
	} catch {
		throw new RequestError("Invalid JSON request body.");
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new RequestError("Request body must be a JSON object.");
	return body;
}
function requireKernelId(raw) {
	if (!isKernelId(raw)) throw new RequestError("kernelId must be one of \"codex\", \"claude\", or \"agy\".");
	return raw;
}
function registerServerRoutes(ctx, service) {
	const respond = (handler) => {
		return async (request) => {
			let response;
			try {
				const data = await handler(request);
				response = Response.json(data);
			} catch (error) {
				if (error instanceof RequestError) response = Response.json({ error: error.message }, { status: error.status });
				else {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger?.warn?.(`[${PLUGIN_ID}] request failed: ${message}`);
					response = Response.json({ error: message || "Internal bridge error." }, { status: 500 });
				}
			}
			return request.method === "HEAD" ? new Response(null, {
				status: response.status,
				headers: response.headers
			}) : response;
		};
	};
	const disposers = [
		{
			path: `${API_PREFIX}/backends`,
			methods: ["GET", "HEAD"],
			requestBody: "buffered",
			fetch: respond(async (request) => {
				const refresh = new URL(request.url, "http://127.0.0.1").searchParams.get("refresh") === "1";
				return { kernels: await service.detectAll({ refresh }) };
			})
		},
		{
			path: `${API_PREFIX}/detect`,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: respond(async (request) => {
				const body = await readJsonObject(request);
				const kernelIds = Array.isArray(body.kernelIds) ? body.kernelIds.map(requireKernelId) : void 0;
				return { kernels: await service.detectAll({
					kernelIds,
					authOnly: body.authOnly === true,
					refresh: body.refresh !== false
				}) };
			})
		},
		{
			path: `${API_PREFIX}/models/refresh`,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: respond(async (request) => {
				const kernelId = requireKernelId((await readJsonObject(request)).kernelId);
				return { kernel: await service.refreshKernel(kernelId, { probeModels: true }) };
			})
		},
		{
			path: `${API_PREFIX}/install`,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: respond(async (request) => {
				const body = await readJsonObject(request);
				const kernelId = requireKernelId(body.kernelId);
				const action = body.action;
				if (action !== "start" && action !== "cancel" && action !== "status" && action !== "check" && action !== "upgrade" && action !== "uninstall") throw new RequestError("Unknown installation action.");
				if (action === "uninstall" || action === "upgrade") {
					if (typeof body.expectedPath !== "string" || !body.expectedPath) throw new RequestError("Missing expected installation path.");
					return service.handleInstall({
						kernelId,
						action,
						expectedPath: body.expectedPath
					});
				}
				return service.handleInstall({
					kernelId,
					action
				});
			})
		},
		{
			path: `${API_PREFIX}/auth`,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: respond(async (request) => {
				const body = await readJsonObject(request);
				const kernelId = requireKernelId(body.kernelId);
				const action = body.action;
				if (action !== "status" && action !== "login" && action !== "allow-chatgpt-login" && action !== "submit" && action !== "cancel" && action !== "logout") throw new RequestError("action must be \"status\", \"login\", \"allow-chatgpt-login\", \"submit\", \"cancel\", or \"logout\".");
				if (action === "allow-chatgpt-login" && kernelId !== "codex") throw new RequestError("allow-chatgpt-login is only supported for Codex.");
				const method = body.method;
				if (method !== void 0 && (kernelId !== "codex" || action !== "login" || method !== "device-code" && method !== "api-key")) throw new RequestError("Invalid login method for this kernel or action.");
				return await service.handleAuth({
					method,
					kernelId,
					action,
					loginId: typeof body.loginId === "string" ? body.loginId : void 0,
					code: typeof body.code === "string" ? body.code : void 0,
					force: body.force === true
				});
			})
		},
		{
			path: `${API_PREFIX}/select`,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: respond(async (request) => {
				const body = await readJsonObject(request);
				const kernelId = body.kernelId === null ? null : requireKernelId(body.kernelId);
				const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
				if (!sessionId) throw new RequestError("sessionId is required.");
				return await service.selectKernelOnSession({
					sessionId,
					kernelId,
					model: typeof body.model === "string" ? body.model : void 0,
					reasoningEffort: typeof body.reasoningEffort === "string" ? body.reasoningEffort : void 0
				});
			})
		}
	].map((route) => ctx.connection.fetch.register(route));
	return () => {
		for (const dispose of disposers) Promise.resolve(dispose()).catch(() => {});
	};
}
// src/host/utils/process.ts
const STRIPPED_ENV_KEYS = /* @__PURE__ */ new Set([
	"OPENAI_API_KEY",
	"CODEX_API_KEY",
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"ANTHROPIC_BASE_URL",
	"CLAUDE_CODE_OAUTH_TOKEN",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"ELECTRON_RUN_AS_NODE",
	"CLAUDECODE"
]);
const STRIPPED_ENV_PREFIXES = ["DSH_", "DEEPSEEK_"];
const LOOPBACK_NO_PROXY = [
	"127.0.0.1",
	"localhost",
	"::1"
];
function withLoopbackNoProxy(env) {
	const parts = (env.NO_PROXY ?? env.no_proxy ?? "").split(",").map((part) => part.trim()).filter(Boolean);
	const lower = new Set(parts.map((part) => part.toLowerCase()));
	for (const host of LOOPBACK_NO_PROXY) if (!lower.has(host)) parts.push(host);
	const merged = parts.join(",");
	env.NO_PROXY = merged;
	env.no_proxy = merged;
	return env;
}
function cleanEnv(extra, options) {
	const env = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value === void 0) continue;
		const upper = key.toUpperCase();
		if (!options?.keepApiKeys && STRIPPED_ENV_KEYS.has(upper)) continue;
		if (STRIPPED_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
		env[key] = value;
	}
	withLoopbackNoProxy(env);
	if (extra) for (const [key, value] of Object.entries(extra)) if (value === void 0) delete env[key];
	else env[key] = value;
	return env;
}
/**
* Build a sanitized environment for a specific executable. When spawning Node
* (`process.execPath`) under an Electron host (`ELECTRON_RUN_AS_NODE=1`), keep
* `ELECTRON_RUN_AS_NODE` so JS entrypoints (npm-cli.js, unwrapped vendor shims)
* run as Node instead of launching a GUI Electron window.
*/
function envForExecutable(file, extra) {
	const env = cleanEnv(extra);
	if (file === process.execPath && process.env.ELECTRON_RUN_AS_NODE) env.ELECTRON_RUN_AS_NODE = process.env.ELECTRON_RUN_AS_NODE;
	return env;
}
function redactDiagnostic(text, secrets = []) {
	let clean = stripVTControlCharacters(text);
	clean = clean.replace(/([?&](?:code|access_token|refresh_token|id_token|token)=)[^&\s]+/gi, "$1[redacted]");
	for (const secret of secrets) if (secret.length > 0) clean = clean.replaceAll(secret, "[redacted]");
	return clean;
}
async function terminateChild(child, graceMs = 1500) {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const pid = child.pid;
	if (!pid) {
		try {
			child.kill();
		} catch {}
		return;
	}
	const closed = new Promise((resolve) => {
		if (child.exitCode !== null || child.signalCode !== null) {
			resolve();
			return;
		}
		child.once("close", () => resolve());
	});
	if (process.platform === "win32") {
		await new Promise((resolve) => {
			const killer = spawn("taskkill", [
				"/pid",
				String(pid),
				"/T",
				"/F"
			], {
				stdio: "ignore",
				windowsHide: true
			});
			killer.once("error", () => {
				try {
					child.kill();
				} catch {}
				resolve();
			});
			killer.once("close", () => resolve());
		});
		await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, graceMs))]);
		return;
	}
	try {
		process.kill(-pid, "SIGTERM");
	} catch {
		try {
			child.kill("SIGTERM");
		} catch {}
	}
	if (!await Promise.race([closed.then(() => true), new Promise((resolve) => setTimeout(resolve, graceMs, false))])) {
		try {
			process.kill(-pid, "SIGKILL");
		} catch {
			try {
				child.kill("SIGKILL");
			} catch {}
		}
		await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 1e3))]);
	}
}
async function runBoundedCommand(file, args, options = {}) {
	const timeoutMs = options.timeoutMs ?? 1e4;
	const maxBytes = options.maxBytes ?? 262144;
	const spawnOptions = {
		cwd: options.cwd,
		env: options.env ?? envForExecutable(file),
		detached: process.platform !== "win32",
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		],
		windowsHide: true
	};
	return await new Promise((resolve) => {
		let settled = false;
		let timedOut = false;
		let aborted = false;
		let spawnError;
		let stdout = "";
		let stderr = "";
		let outBytes = 0;
		let errBytes = 0;
		let lineBuffer = "";
		let child;
		try {
			child = spawn(file, [...args], spawnOptions);
		} catch (error) {
			resolve({
				code: null,
				signal: null,
				stdout: "",
				stderr: "",
				timedOut: false,
				aborted: false,
				spawnError: error instanceof Error ? error.message : String(error)
			});
			return;
		}
		const flushLines = (chunk) => {
			if (!options.onLine) return;
			lineBuffer += chunk;
			const parts = lineBuffer.split(/\r?\n/);
			lineBuffer = parts.pop() ?? "";
			for (const part of parts) {
				const clean = stripVTControlCharacters(part).trim();
				if (clean) options.onLine(clean);
			}
		};
		const stop = () => {
			terminateChild(child);
		};
		const timer = setTimeout(() => {
			timedOut = true;
			stop();
		}, timeoutMs);
		timer.unref?.();
		const onAbort = () => {
			aborted = true;
			stop();
		};
		if (options.signal?.aborted) {
			aborted = true;
			stop();
		} else options.signal?.addEventListener("abort", onAbort, { once: true });
		child.stdout?.setEncoding("utf8").on("data", (chunk) => {
			flushLines(chunk);
			const size = Buffer.byteLength(chunk);
			if (outBytes + size <= maxBytes) {
				stdout += chunk;
				outBytes += size;
			} else if (outBytes < maxBytes) {
				stdout += chunk.slice(0, maxBytes - outBytes);
				outBytes = maxBytes;
			}
		});
		child.stderr?.setEncoding("utf8").on("data", (chunk) => {
			flushLines(chunk);
			const size = Buffer.byteLength(chunk);
			if (errBytes + size <= maxBytes) {
				stderr += chunk;
				errBytes += size;
			} else if (errBytes < maxBytes) {
				stderr += chunk.slice(0, maxBytes - errBytes);
				errBytes = maxBytes;
			}
		});
		child.once("error", (error) => {
			spawnError = error.message;
		});
		child.once("close", (code, signal) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", onAbort);
			if (options.onLine && lineBuffer.trim()) options.onLine(stripVTControlCharacters(lineBuffer).trim());
			resolve({
				code,
				signal,
				stdout: stripVTControlCharacters(stdout),
				stderr: stripVTControlCharacters(stderr),
				timedOut,
				aborted,
				...spawnError ? { spawnError } : {}
			});
		});
	});
}
// src/host/drivers/content.ts
function mergeDriverTextBlocks(blocks) {
	const out = [];
	for (const block of blocks) {
		if (block.type === "image") {
			out.push(block);
			continue;
		}
		if (block.text === "") continue;
		const previous = out.at(-1);
		if (previous?.type === "text") out[out.length - 1] = {
			type: "text",
			text: `${previous.text}\n\n${block.text}`
		};
		else out.push(block);
	}
	return out;
}
function withSystemPromptBlocks(blocks, systemPrompt) {
	if (!systemPrompt) return [...blocks];
	const first = blocks[0];
	if (first?.type === "text") return [{
		type: "text",
		text: `${systemPrompt}\n\n${first.text}`
	}, ...blocks.slice(1)];
	return [{
		type: "text",
		text: systemPrompt
	}, ...blocks];
}
// src/host/drivers/jsonrpc.ts
const MAX_LINE_LENGTH = 33554432;
const MAX_STDERR_LINES = 30;
/**
* Bidirectional newline-delimited JSON / JSON-RPC 2.0 stdio transport over a child process.
* Handles request correlation, server-initiated requests, stderr ring buffering, and clean teardown.
*/
var JsonRpcTransport = class {
	child;
	pending = /* @__PURE__ */ new Map();
	stderrLines = [];
	options;
	nextId = 1;
	stdoutBuf = "";
	closed = false;
	closePromise;
	constructor(options) {
		this.options = options;
		this.child = spawn(options.file, [...options.args], {
			cwd: options.cwd,
			env: options.env ?? envForExecutable(options.file),
			detached: process.platform !== "win32",
			stdio: [
				"pipe",
				"pipe",
				"pipe"
			],
			windowsHide: true
		});
		this.child.stdin?.on("error", () => {});
		this.child.stdout?.setEncoding("utf8").on("data", (chunk) => {
			this.stdoutBuf += chunk;
			if (this.stdoutBuf.length > MAX_LINE_LENGTH) {
				this.fail(/* @__PURE__ */ new Error("CLI stdout line exceeded 32 MiB limit."));
				return;
			}
			let idx = this.stdoutBuf.indexOf("\n");
			while (idx !== -1) {
				const line = this.stdoutBuf.slice(0, idx).trim();
				this.stdoutBuf = this.stdoutBuf.slice(idx + 1);
				if (line.length > 0) this.handleLine(line);
				idx = this.stdoutBuf.indexOf("\n");
			}
		});
		this.child.stderr?.setEncoding("utf8").on("data", (chunk) => {
			for (const line of redactDiagnostic(chunk).split(/\r?\n/)) {
				const trimmed = line.trim();
				if (trimmed) {
					this.stderrLines.push(trimmed);
					if (this.stderrLines.length > MAX_STDERR_LINES) this.stderrLines.shift();
				}
			}
		});
		this.child.once("error", (error) => {
			this.fail(error instanceof Error ? error : new Error(String(error)));
		});
		this.child.once("close", (code, signal) => {
			const detail = this.stderrLines.length > 0 ? `: ${this.stderrLines.slice(-3).join(" | ")}` : "";
			const reason = code === 0 ? /* @__PURE__ */ new Error("CLI process exited.") : /* @__PURE__ */ new Error(`CLI process exited (code=${code ?? "null"}, signal=${signal ?? "none"})${detail}`);
			this.fail(reason);
		});
	}
	get dead() {
		return this.closed;
	}
	stderrTail() {
		return [...this.stderrLines];
	}
	sendRaw(payload) {
		if (this.closed || !this.child.stdin || this.child.stdin.destroyed) throw new Error("CLI transport is closed.");
		this.child.stdin.write(`${JSON.stringify(payload)}\n`);
	}
	notify(method, params) {
		this.sendRaw({
			jsonrpc: "2.0",
			method,
			...params !== void 0 ? { params } : {}
		});
	}
	request(method, params, opts = {}) {
		if (this.closed) return Promise.reject(/* @__PURE__ */ new Error("CLI transport is closed."));
		const id = this.nextId++;
		const key = String(id);
		const timeoutMs = opts.timeoutMs ?? 6e4;
		return new Promise((resolve, reject) => {
			const onAbort = () => {
				const entry = this.pending.get(key);
				if (!entry) return;
				this.pending.delete(key);
				if (entry.timer) clearTimeout(entry.timer);
				reject(/* @__PURE__ */ new Error("Request aborted."));
			};
			if (opts.signal?.aborted) {
				reject(/* @__PURE__ */ new Error("Request aborted."));
				return;
			}
			opts.signal?.addEventListener("abort", onAbort, { once: true });
			const timer = timeoutMs > 0 ? setTimeout(() => {
				if (!this.pending.get(key)) return;
				this.pending.delete(key);
				opts.signal?.removeEventListener("abort", onAbort);
				reject(/* @__PURE__ */ new Error(`RPC request "${method}" timed out after ${timeoutMs}ms.`));
			}, timeoutMs) : void 0;
			timer?.unref?.();
			this.pending.set(key, {
				resolve: (value) => {
					opts.signal?.removeEventListener("abort", onAbort);
					resolve(value);
				},
				reject: (error) => {
					opts.signal?.removeEventListener("abort", onAbort);
					reject(error);
				},
				timer
			});
			try {
				this.sendRaw({
					jsonrpc: "2.0",
					id,
					method,
					...params !== void 0 ? { params } : {}
				});
			} catch (error) {
				const entry = this.pending.get(key);
				if (entry) {
					this.pending.delete(key);
					if (entry.timer) clearTimeout(entry.timer);
					opts.signal?.removeEventListener("abort", onAbort);
				}
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}
	respond(id, result) {
		if (this.closed) return;
		try {
			this.sendRaw({
				jsonrpc: "2.0",
				id,
				result
			});
		} catch {}
	}
	respondError(id, code, message) {
		if (this.closed) return;
		try {
			this.sendRaw({
				jsonrpc: "2.0",
				id,
				error: {
					code,
					message
				}
			});
		} catch {}
	}
	async close() {
		if (this.closePromise) return await this.closePromise;
		this.closed = true;
		this.closePromise = (async () => {
			try {
				this.child.stdin?.end();
			} catch {}
			await terminateChild(this.child);
			this.fail(/* @__PURE__ */ new Error("CLI transport closed."));
		})();
		return await this.closePromise;
	}
	fail(error) {
		const wasClosed = this.closed;
		this.closed = true;
		for (const [, entry] of this.pending) {
			if (entry.timer) clearTimeout(entry.timer);
			entry.reject(error);
		}
		this.pending.clear();
		if (!wasClosed) this.options.onExit?.(error);
	}
	handleLine(line) {
		let parsed;
		try {
			parsed = JSON.parse(line);
		} catch {
			const clean = redactDiagnostic(line);
			if (clean) {
				this.stderrLines.push(clean);
				if (this.stderrLines.length > MAX_STDERR_LINES) this.stderrLines.shift();
			}
			return;
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
		const record = parsed;
		this.options.onMessage?.(record);
		const msg = record;
		if (msg.id !== void 0 && msg.method === void 0 && ("result" in record || "error" in record)) {
			const key = String(msg.id);
			const entry = this.pending.get(key);
			if (!entry) return;
			this.pending.delete(key);
			if (entry.timer) clearTimeout(entry.timer);
			if (msg.error) {
				const err = new Error(msg.error.message || "JSON-RPC error");
				err.code = msg.error.code;
				err.data = msg.error.data;
				entry.reject(err);
			} else entry.resolve(msg.result);
			return;
		}
		if (msg.id !== void 0 && typeof msg.method === "string") {
			const reqId = msg.id;
			const method = msg.method;
			if (!this.options.onRequest) {
				this.respondError(reqId, -32601, `Method not handled: ${method}`);
				return;
			}
			Promise.resolve(this.options.onRequest(reqId, method, msg.params)).then((result) => this.respond(reqId, result ?? {})).catch((error) => {
				const code = error && typeof error === "object" && typeof error.code === "number" ? error.code : -32e3;
				this.respondError(reqId, code, error instanceof Error ? error.message : String(error));
			});
			return;
		}
		if (typeof msg.method === "string") this.options.onNotification?.(msg.method, msg.params);
	}
};
// src/host/drivers/agy.ts
function flattenOptions(items) {
	if (!Array.isArray(items)) return [];
	const out = [];
	for (const item of items) if (Array.isArray(item.options)) out.push(...flattenOptions(item.options));
	else if (typeof item.value === "string" && item.value.trim()) out.push({
		value: item.value.trim(),
		name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.value.trim(),
		...typeof item.description === "string" && item.description.trim() ? { description: item.description.trim() } : {}
	});
	return out;
}
function agyModeValue(permissionMode) {
	if (permissionMode === "read-only") return "default";
	if (permissionMode === "full-access") return "auto";
	return "accept-edits";
}
function acpMcpModes(init, mcp) {
	if (!mcp) return ["none"];
	const caps = init.agentCapabilities && typeof init.agentCapabilities === "object" ? init.agentCapabilities : void 0;
	const mcpCaps = caps?.mcpCapabilities ?? caps?.mcp_capabilities;
	if (mcpCaps?.http === true) return ["http"];
	if (mcpCaps?.http === false) return ["stdio", "none"];
	return [
		"http",
		"stdio",
		"none"
	];
}
function acpMcpServers(mcp, mode) {
	if (!mcp || mode === "none") return [];
	if (mode === "stdio") return [{
		name: mcp.name,
		command: process.execPath,
		args: [mcp.bridgePath],
		env: [
			{
				name: "ELECTRON_RUN_AS_NODE",
				value: "1"
			},
			{
				name: "THIRD_KERNEL_MCP_URL",
				value: mcp.url
			},
			{
				name: "THIRD_KERNEL_MCP_TOKEN",
				value: mcp.token
			}
		]
	}];
	return [{
		type: "http",
		name: mcp.name,
		url: mcp.url,
		headers: [{
			name: "Authorization",
			value: `Bearer ${mcp.token}`
		}]
	}];
}
function isOwnAcpToolCall(data, toolCall, serverName) {
	const input = toolCall?.rawInput && typeof toolCall.rawInput === "object" ? toolCall.rawInput : {};
	const args = toolCall?.args && typeof toolCall.args === "object" ? toolCall.args : {};
	const meta = toolCall?._meta && typeof toolCall._meta === "object" ? toolCall._meta : void 0;
	const name = String(toolCall?.name ?? toolCall?.toolName ?? "");
	return data.mcpServer === serverName || input.providerIdentifier === serverName || input.serverName === serverName || input.mcpServer === serverName || meta?.mcpServer === serverName || meta?.serverName === serverName || String(meta?.["cognition.ai/toolName"] ?? "").startsWith(`mcp__${serverName}__`) || String(meta?.["cognition.ai/permissionRule"] ?? "").startsWith(`mcp__${serverName}__`) || name.startsWith(`mcp__${serverName}__`) || name.startsWith(`mcp_${serverName}_`) || name.startsWith(`${serverName}__`) || name.startsWith(`${serverName}:`) || name.startsWith(`${serverName}/`) || name === "call_mcp_tool" && (input.ServerName === serverName || args.ServerName === serverName);
}
function parseModelsFromSessionResult(result, supportsImages = true) {
	const inputModalities = supportsImages ? ["text", "image"] : ["text"];
	const configOptions = Array.isArray(result.configOptions) ? result.configOptions : [];
	const thoughtOpt = configOptions.find((opt) => opt.category === "thought_level");
	const efforts = flattenOptions(thoughtOpt?.options).map((item) => ({
		id: item.value,
		name: item.name,
		...item.description ? { description: item.description } : {}
	}));
	const rawDefaultEffort = typeof thoughtOpt?.currentValue === "string" ? thoughtOpt.currentValue : void 0;
	const defaultEffort = rawDefaultEffort && efforts.some((e) => e.id === rawDefaultEffort) ? rawDefaultEffort : void 0;
	const models = [];
	const seen = /* @__PURE__ */ new Set();
	const modelOpt = configOptions.find((opt) => opt.category === "model");
	if (modelOpt) for (const item of flattenOptions(modelOpt.options)) {
		if (seen.has(item.value)) continue;
		seen.add(item.value);
		models.push({
			id: item.value,
			name: item.name,
			...item.description ? { description: item.description } : {},
			...efforts.length > 0 ? { reasoningEfforts: efforts } : {},
			...defaultEffort ? { defaultReasoningEffort: defaultEffort } : {},
			inputModalities
		});
	}
	const legacyModels = result.models && typeof result.models === "object" ? result.models : void 0;
	const available = Array.isArray(legacyModels?.availableModels) ? legacyModels.availableModels : [];
	for (const raw of available) {
		if (!raw || typeof raw !== "object") continue;
		const obj = raw;
		const id = typeof obj.modelId === "string" && obj.modelId.trim() ? obj.modelId.trim() : void 0;
		if (!id || seen.has(id)) continue;
		seen.add(id);
		const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : id;
		const description = typeof obj.description === "string" && obj.description.trim() ? obj.description.trim() : void 0;
		models.push({
			id,
			name,
			...description ? { description } : {},
			...efforts.length > 0 ? { reasoningEfforts: efforts } : {},
			...defaultEffort ? { defaultReasoningEffort: defaultEffort } : {},
			inputModalities
		});
	}
	return {
		models,
		configOptions
	};
}
function parseAgyModelsCliOutput(stdout) {
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const rawLine of stdout.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const parts = line.split("	");
		const id = parts[0]?.trim();
		if (!id || /\s/.test(id) || seen.has(id)) continue;
		seen.add(id);
		const name = parts[1]?.trim() || id;
		out.push({
			id,
			name
		});
	}
	return out;
}
function extractAcpUsage(raw) {
	if (!raw || typeof raw !== "object") return void 0;
	const u = raw;
	const inputTokens = typeof u.inputTokens === "number" ? u.inputTokens : 0;
	const outputTokens = typeof u.outputTokens === "number" ? u.outputTokens : 0;
	const cacheReadTokens = typeof u.cachedReadTokens === "number" ? u.cachedReadTokens : 0;
	const cacheWriteTokens = typeof u.cachedWriteTokens === "number" ? u.cachedWriteTokens : 0;
	if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0) return void 0;
	return {
		inputTokens,
		outputTokens,
		...cacheReadTokens > 0 ? { cacheReadTokens } : {},
		...cacheWriteTokens > 0 ? { cacheWriteTokens } : {},
		totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
	};
}
var AgyDriverSession = class {
	id;
	kernelId = "agy";
	cwd;
	supportsImages;
	resumed;
	forked = false;
	transport;
	mcpServerName;
	configOptions;
	currentMode;
	currentModel;
	currentEffort;
	lastSystemPrompt;
	activeHandler;
	pendingPermissions = /* @__PURE__ */ new Set();
	constructor(transport, sessionId, cwd, configOptions, supportsImages, resumed = false, mcpServerName) {
		this.transport = transport;
		this.id = sessionId;
		this.cwd = cwd;
		this.configOptions = configOptions;
		this.supportsImages = supportsImages;
		this.resumed = resumed;
		this.mcpServerName = mcpServerName;
	}
	get dead() {
		return this.transport.dead;
	}
	handleNotification(method, params) {
		if (method !== "session/update") return;
		const data = params && typeof params === "object" ? params : {};
		const update = data.update && typeof data.update === "object" ? data.update : void 0;
		if (!update) return;
		const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
		const emit = this.activeHandler;
		if (kind === "config_option_update") {
			const parsed = parseModelsFromSessionResult(update, this.supportsImages);
			if (parsed.configOptions.length > 0) this.configOptions = parsed.configOptions;
			if (parsed.models.length > 0 && emit) emit({
				type: "models",
				models: parsed.models
			});
			return;
		}
		if (kind === "usage_update") {
			const used = typeof update.used === "number" ? update.used : void 0;
			const size = typeof update.size === "number" ? update.size : void 0;
			if (emit && (used !== void 0 || size !== void 0)) emit({
				type: "context",
				...used !== void 0 ? { used } : {},
				...size !== void 0 ? { size } : {}
			});
			return;
		}
		if (kind === "compaction_update") {
			if (emit) emit({
				type: "compaction",
				status: update.status === "completed" ? "completed" : "started"
			});
			return;
		}
		if (!emit) return;
		if (kind === "agent_message_chunk") {
			const content = update.content && typeof update.content === "object" ? update.content : void 0;
			if (content?.type === "text" && typeof content.text === "string" && content.text) emit({
				type: "text",
				text: content.text
			});
			return;
		}
		if (kind === "agent_thought_chunk") {
			const content = update.content && typeof update.content === "object" ? update.content : void 0;
			if (content?.type === "text" && typeof content.text === "string" && content.text) emit({
				type: "thought",
				text: content.text
			});
			return;
		}
		if (kind === "tool_call" || kind === "tool_call_update") {
			const name = typeof update.name === "string" ? update.name : "";
			const title = typeof update.title === "string" ? update.title : name || "tool";
			const status = typeof update.status === "string" ? update.status : "";
			if (name === "update_steps" && update.rawInput && typeof update.rawInput === "object") {
				const steps = update.rawInput.steps;
				if (Array.isArray(steps) && steps.length > 0) {
					const summary = steps.map((s) => {
						if (!s || typeof s !== "object") return "";
						const st = s;
						return `${st.status === "completed" || st.status === "done" ? "[x]" : st.status === "in_progress" ? "[~]" : "[ ]"} ${String(st.title ?? "")}`;
					}).filter(Boolean).join(" | ");
					if (summary) emit({
						type: "activity",
						text: `▸ Steps: ${summary}`
					});
					return;
				}
			}
			if (kind === "tool_call" || status === "completed" || status === "failed") emit({
				type: "activity",
				text: `▸ ${title}${status ? ` (${status})` : ""}`,
				...status === "failed" ? { failed: true } : {}
			});
			return;
		}
		if (kind === "plan") {
			const entries = Array.isArray(update.entries) ? update.entries : [];
			if (entries.length > 0) {
				const summary = entries.map((e) => e && typeof e === "object" ? String(e.content ?? "") : "").filter(Boolean).slice(0, 5).join(" | ");
				if (summary) emit({
					type: "activity",
					text: `▸ Plan: ${summary}`
				});
			}
		}
	}
	async handleRequest(method, params) {
		if (method !== "session/request_permission") throw new Error(`Unhandled ACP request: ${method}`);
		const data = params && typeof params === "object" ? params : {};
		const emit = this.activeHandler;
		if (!emit) return { outcome: { outcome: "cancelled" } };
		const toolCall = data.toolCall && typeof data.toolCall === "object" ? data.toolCall : void 0;
		const title = typeof toolCall?.title === "string" ? toolCall.title : typeof toolCall?.name === "string" ? toolCall.name : "Antigravity action";
		const options = (Array.isArray(data.options) ? data.options : []).filter((o) => Boolean(o && typeof o === "object")).map((o) => {
			const kind = o.kind === "allow_once" || o.kind === "allow_always" || o.kind === "reject_once" || o.kind === "reject_always" ? o.kind : "reject_once";
			return {
				optionId: String(o.optionId ?? ""),
				name: String(o.name ?? o.optionId ?? "Option"),
				kind
			};
		}).filter((o) => o.optionId.length > 0);
		if (this.mcpServerName && isOwnAcpToolCall(data, toolCall, this.mcpServerName)) {
			const allow = options.find((option) => option.kind === "allow_once" || option.kind === "allow_always");
			if (allow) return { outcome: {
				outcome: "selected",
				optionId: allow.optionId
			} };
		}
		return await new Promise((resolve) => {
			const finish = (optionId) => {
				this.pendingPermissions.delete(finish);
				if (optionId) resolve({ outcome: {
					outcome: "selected",
					optionId
				} });
				else resolve({ outcome: { outcome: "cancelled" } });
			};
			this.pendingPermissions.add(finish);
			emit({
				type: "permission",
				id: randomUUID(),
				title,
				changes: true,
				options,
				reply: finish
			});
		});
	}
	async runTurn(request, onEvent) {
		if (this.transport.dead) throw new Error("Antigravity ACP process is closed.");
		this.activeHandler = onEvent;
		const onAbort = () => {
			this.cancel();
		};
		request.signal.addEventListener("abort", onAbort, { once: true });
		try {
			await this.applyMode(agyModeValue(request.permissionMode), request.signal);
			const nextModel = request.model && request.model !== "default" ? request.model : void 0;
			if (nextModel && nextModel !== this.currentModel) await this.applyModel(nextModel, request.signal);
			if (request.reasoningEffort && request.reasoningEffort !== this.currentEffort) await this.applyEffort(request.reasoningEffort, request.signal);
			const prompt = [];
			const blocks = request.systemPrompt && request.systemPrompt !== this.lastSystemPrompt ? withSystemPromptBlocks(request.blocks, request.systemPrompt) : request.blocks;
			this.lastSystemPrompt = request.systemPrompt;
			for (const block of blocks) if (block.type === "image") prompt.push({
				type: "image",
				mimeType: block.mediaType,
				data: block.base64
			});
			else if (block.text !== "") prompt.push({
				type: "text",
				text: block.text
			});
			if (prompt.length === 0) prompt.push({
				type: "text",
				text: ""
			});
			onEvent({ type: "accepted" });
			const res = await this.transport.request("session/prompt", {
				sessionId: this.id,
				prompt
			}, {
				timeoutMs: 0,
				signal: request.signal
			});
			const usage = extractAcpUsage(res?.usage);
			if (usage) onEvent({
				type: "usage",
				usage
			});
			onEvent({
				type: "done",
				stopReason: res?.stopReason === "max_tokens" ? "max-tokens" : res?.stopReason === "cancelled" ? "cancelled" : "stop"
			});
		} finally {
			request.signal.removeEventListener("abort", onAbort);
			this.activeHandler = void 0;
			this.cancelPendingPermissions();
		}
	}
	cancel() {
		this.cancelPendingPermissions();
		if (!this.transport.dead) try {
			this.transport.notify("session/cancel", { sessionId: this.id });
		} catch {}
	}
	async compact(signal) {
		if (this.transport.dead) return false;
		let errorMessage;
		try {
			await this.runTurn({
				blocks: [{
					type: "text",
					text: "/compact"
				}],
				cwd: this.cwd,
				permissionMode: "workspace-write",
				approvalPolicy: "never",
				signal
			}, (event) => {
				if (event.type === "error") errorMessage = event.message;
			});
			return errorMessage === void 0;
		} catch {
			return false;
		}
	}
	async close() {
		this.cancelPendingPermissions();
		await this.transport.close();
	}
	cancelPendingPermissions() {
		for (const finish of [...this.pendingPermissions]) finish(null);
		this.pendingPermissions.clear();
	}
	async setConfigOption(category, value, signal) {
		const opt = this.configOptions.find((item) => item.category === category);
		if (!opt) return false;
		const res = await this.transport.request("session/set_config_option", {
			sessionId: this.id,
			configId: opt.id,
			value
		}, {
			timeoutMs: 1e4,
			signal
		});
		if (Array.isArray(res?.configOptions)) this.configOptions = res.configOptions;
		return true;
	}
	async applyMode(mode, signal) {
		if (mode === this.currentMode) return;
		try {
			if (!await this.setConfigOption("mode", mode, signal)) await this.transport.request("session/set_mode", {
				sessionId: this.id,
				modeId: mode
			}, {
				timeoutMs: 1e4,
				signal
			});
			this.currentMode = mode;
		} catch {}
	}
	async applyModel(model, signal) {
		if (!await this.setConfigOption("model", model, signal)) await this.transport.request("session/set_model", {
			sessionId: this.id,
			modelId: model
		}, {
			timeoutMs: 1e4,
			signal
		});
		this.currentModel = model;
	}
	async applyEffort(effort, signal) {
		try {
			if (await this.setConfigOption("thought_level", effort, signal)) this.currentEffort = effort;
		} catch {}
	}
};
async function initializeAcp(transport, signal) {
	const res = await transport.request("initialize", {
		protocolVersion: 1,
		clientCapabilities: {
			fs: {
				readTextFile: false,
				writeTextFile: false
			},
			terminal: false
		},
		clientInfo: {
			name: PLUGIN_ID,
			version: "0.3.0"
		}
	}, {
		timeoutMs: 15e3,
		signal
	});
	if (res?.protocolVersion !== 1) throw new Error(`Unsupported ACP protocol version: ${String(res?.protocolVersion)}`);
	return res;
}
function acpSupportsImages(init) {
	const caps = init?.agentCapabilities && typeof init.agentCapabilities === "object" ? init.agentCapabilities : void 0;
	const promptCaps = caps?.promptCapabilities ?? caps?.prompt_capabilities;
	return Boolean(promptCaps && typeof promptCaps === "object" && promptCaps.image === true);
}
const agyDriver = {
	kernelId: "agy",
	async listModels(executable, opts) {
		let supportsImages = true;
		const [cliRes, acpModels] = await Promise.all([runBoundedCommand(executable.file, [...executable.prefixArgs, "models"], {
			cwd: opts.cwd,
			timeoutMs: 1e4,
			maxBytes: 65536,
			signal: opts.signal
		}).catch(() => ({
			code: 1,
			stdout: ""
		})), (async () => {
			const transport = new JsonRpcTransport({
				file: executable.file,
				args: [...executable.prefixArgs, "acp"],
				cwd: opts.cwd
			});
			try {
				supportsImages = acpSupportsImages(await initializeAcp(transport, opts.signal));
				return parseModelsFromSessionResult(await transport.request("session/new", {
					cwd: opts.cwd,
					mcpServers: []
				}, {
					timeoutMs: 15e3,
					signal: opts.signal
				}) ?? {}, supportsImages).models;
			} catch {
				return [];
			} finally {
				await transport.close();
			}
		})()]);
		const merged = [...acpModels];
		const seen = new Set(merged.map((m) => m.id));
		if (cliRes.code === 0 && cliRes.stdout) {
			for (const extra of parseAgyModelsCliOutput(cliRes.stdout)) if (!seen.has(extra.id)) {
				seen.add(extra.id);
				merged.push(extra);
			}
		}
		return merged.map((model) => ({
			...model,
			inputModalities: model.inputModalities ?? (supportsImages ? ["text", "image"] : ["text"])
		}));
	},
	async openSession(executable, opts) {
		let sessionRef;
		const transport = new JsonRpcTransport({
			file: executable.file,
			args: [...executable.prefixArgs, "acp"],
			cwd: opts.cwd,
			onNotification: (method, params) => sessionRef?.handleNotification(method, params),
			onRequest: (_id, method, params) => sessionRef ? sessionRef.handleRequest(method, params) : Promise.resolve({ outcome: { outcome: "cancelled" } })
		});
		try {
			const init = await initializeAcp(transport, opts.signal);
			const supportsImages = acpSupportsImages(init);
			const modes = acpMcpModes(init, opts.mcp);
			let res;
			let loaded = false;
			let lastError;
			if (opts.resumeId) for (const method of ["session/load", "session/resume"]) {
				if (res) break;
				for (const mode of modes) try {
					res = await transport.request(method, {
						sessionId: opts.resumeId,
						cwd: opts.cwd,
						mcpServers: acpMcpServers(opts.mcp, mode)
					}, {
						timeoutMs: 2e4,
						signal: opts.signal
					});
					loaded = true;
					break;
				} catch (error) {
					lastError = error;
					if (opts.signal.aborted) throw error;
				}
			}
			if (!res) for (const mode of modes) try {
				res = await transport.request("session/new", {
					cwd: opts.cwd,
					mcpServers: acpMcpServers(opts.mcp, mode)
				}, {
					timeoutMs: 2e4,
					signal: opts.signal
				});
				loaded = false;
				break;
			} catch (error) {
				lastError = error;
				if (opts.signal.aborted) throw error;
			}
			if (!res) throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "ACP session could not be opened."));
			const sessionId = typeof res?.sessionId === "string" ? res.sessionId : opts.resumeId ?? randomUUID();
			const parsed = parseModelsFromSessionResult(res ?? {}, supportsImages);
			sessionRef = new AgyDriverSession(transport, sessionId, opts.cwd, parsed.configOptions, supportsImages, loaded, opts.mcp?.name);
			return sessionRef;
		} catch (error) {
			await transport.close();
			throw error;
		}
	}
};
// src/host/drivers/claude.ts
const CLAUDE_BASE_ARGS = [
	"--print",
	"--input-format",
	"stream-json",
	"--output-format",
	"stream-json",
	"--verbose",
	"--include-partial-messages",
	"--permission-prompt-tool",
	"stdio"
];
function permissionModeArg(mode) {
	if (mode === "full-access") return "bypassPermissions";
	if (mode === "read-only") return "plan";
	return "default";
}
function claudeSystemPromptArgs(systemPrompt, tempFiles) {
	if (!systemPrompt) return [];
	const threshold = process.platform === "win32" ? 4e3 : 64e3;
	if (systemPrompt.length <= threshold) return ["--append-system-prompt", systemPrompt];
	const file = join(tmpdir(), `dsh-tk-sys-${randomUUID()}.txt`);
	writeFileSync(file, systemPrompt, { mode: 384 });
	tempFiles.push(file);
	return ["--append-system-prompt-file", file];
}
function claudeMcpArgs(mcp) {
	if (!mcp) return [];
	return [
		"--mcp-config",
		JSON.stringify({ mcpServers: { [mcp.name]: {
			type: "http",
			url: mcp.url,
			headers: { Authorization: `Bearer ${mcp.token}` }
		} } }),
		"--allowedTools",
		`mcp__${mcp.name}`,
		"--disallowedTools",
		"AskUserQuestion"
	];
}
function normalizeClaudeModels(raw) {
	if (!Array.isArray(raw)) return [];
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const obj = item;
		const id = typeof obj.value === "string" && obj.value.trim() ? obj.value.trim() : typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : void 0;
		if (!id || seen.has(id)) continue;
		seen.add(id);
		const name = typeof obj.displayName === "string" && obj.displayName.trim() ? obj.displayName.trim() : typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : id;
		const description = typeof obj.description === "string" && obj.description.trim() ? obj.description.trim() : void 0;
		const reasoningEfforts = (Array.isArray(obj.supportedEffortLevels) ? obj.supportedEffortLevels : []).filter((e) => typeof e === "string" && e.trim().length > 0).map((e) => ({
			id: e.trim(),
			name: e.trim()
		}));
		out.push({
			id,
			name,
			...description ? { description } : {},
			...reasoningEfforts.length > 0 ? { reasoningEfforts } : {}
		});
	}
	return out;
}
function extractClaudeUsage(raw) {
	if (!raw || typeof raw !== "object") return void 0;
	const u = raw;
	const inputTokens = typeof u.input_tokens === "number" ? u.input_tokens : 0;
	const outputTokens = typeof u.output_tokens === "number" ? u.output_tokens : 0;
	const cacheReadTokens = typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : 0;
	const cacheWriteTokens = typeof u.cache_creation_input_tokens === "number" ? u.cache_creation_input_tokens : 0;
	if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0) return void 0;
	return {
		inputTokens,
		outputTokens,
		...cacheReadTokens > 0 ? { cacheReadTokens } : {},
		...cacheWriteTokens > 0 ? { cacheWriteTokens } : {},
		totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
	};
}
var ClaudeDriverSession = class {
	kernelId = "claude";
	cwd;
	resumed;
	forked;
	idConfirmed;
	transport;
	tempFiles;
	pendingControls = /* @__PURE__ */ new Map();
	sessionId;
	currentModel;
	currentEffort;
	currentPermissionMode;
	activeHandler;
	finishTurn;
	failTurn;
	constructor(transport, sessionId, cwd, tempFiles, permissionMode, options = {}) {
		this.transport = transport;
		this.sessionId = sessionId;
		this.cwd = cwd;
		this.tempFiles = tempFiles;
		this.currentPermissionMode = permissionMode;
		this.resumed = options.resumed === true;
		this.forked = options.forked === true;
		this.idConfirmed = options.idConfirmed === true;
	}
	get id() {
		return this.sessionId;
	}
	get dead() {
		return this.transport.dead;
	}
	sendControlRequest(request, timeoutMs = 15e3) {
		const requestId = randomUUID();
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pendingControls.delete(requestId);
				reject(/* @__PURE__ */ new Error(`Claude control request "${String(request.subtype)}" timed out.`));
			}, timeoutMs);
			timer.unref?.();
			this.pendingControls.set(requestId, {
				resolve,
				reject,
				timer
			});
			try {
				this.transport.sendRaw({
					type: "control_request",
					request_id: requestId,
					request
				});
			} catch (error) {
				clearTimeout(timer);
				this.pendingControls.delete(requestId);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}
	handleMessage(msg) {
		const type = typeof msg.type === "string" ? msg.type : "";
		if (type === "control_response") {
			const resp = msg.response && typeof msg.response === "object" ? msg.response : void 0;
			const reqId = typeof resp?.request_id === "string" ? resp.request_id : void 0;
			if (!reqId) return;
			const entry = this.pendingControls.get(reqId);
			if (!entry) return;
			this.pendingControls.delete(reqId);
			if (entry.timer) clearTimeout(entry.timer);
			if (resp?.subtype === "error") entry.reject(new Error(typeof resp.error === "string" ? resp.error : "Claude control request failed."));
			else entry.resolve(resp?.response && typeof resp.response === "object" ? resp.response : {});
			return;
		}
		if (type === "control_request") {
			this.handleIncomingControlRequest(msg);
			return;
		}
		if (type === "system") {
			const subtype = typeof msg.subtype === "string" ? msg.subtype : "";
			if (subtype === "init") {
				const sessionId = typeof msg.session_id === "string" && msg.session_id ? msg.session_id : void 0;
				if (sessionId && sessionId !== this.sessionId) {
					this.sessionId = sessionId;
					this.idConfirmed = true;
					this.activeHandler?.({
						type: "session-id",
						id: sessionId
					});
				} else if (sessionId) this.idConfirmed = true;
			} else if (subtype === "compact_boundary") this.activeHandler?.({
				type: "compaction",
				status: "completed"
			});
			else if (subtype === "status" && msg.status === "compacting") this.activeHandler?.({
				type: "compaction",
				status: "started"
			});
			return;
		}
		const emit = this.activeHandler;
		if (!emit) return;
		if (type === "stream_event") {
			const ev = msg.event && typeof msg.event === "object" ? msg.event : void 0;
			if (!ev) return;
			if (ev.type === "content_block_delta" && ev.delta && typeof ev.delta === "object") {
				const delta = ev.delta;
				if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) emit({
					type: "text",
					text: delta.text
				});
				else if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) emit({
					type: "thought",
					text: delta.thinking
				});
			} else if (ev.type === "content_block_start" && ev.content_block && typeof ev.content_block === "object") {
				const block = ev.content_block;
				if (block.type === "tool_use" && typeof block.name === "string") emit({
					type: "activity",
					text: `▸ ${block.name}`
				});
			}
			return;
		}
		if (type === "result") {
			const contextWindow = (msg.modelUsage && typeof msg.modelUsage === "object" ? Object.values(msg.modelUsage) : []).map((entry) => entry && typeof entry === "object" ? entry.contextWindow : void 0).find((value) => typeof value === "number" && value > 0);
			if (contextWindow !== void 0) emit({
				type: "context",
				size: contextWindow
			});
			const usage = extractClaudeUsage(msg.usage);
			if (usage) emit({
				type: "usage",
				usage
			});
			if (msg.is_error === true || msg.subtype === "error_during_execution" || msg.subtype === "error_max_turns") {
				const errors = Array.isArray(msg.errors) ? msg.errors.filter((e) => typeof e === "string") : [];
				emit({
					type: "error",
					message: typeof msg.result === "string" && msg.result.trim() ? msg.result.trim() : errors.join("; ") || "Claude turn failed."
				});
			} else emit({
				type: "done",
				stopReason: "stop"
			});
			this.finishTurn?.();
		}
	}
	handleExit(error) {
		for (const [, entry] of this.pendingControls) {
			if (entry.timer) clearTimeout(entry.timer);
			entry.reject(error);
		}
		this.pendingControls.clear();
		this.failTurn?.(error);
	}
	async runTurn(request, onEvent) {
		if (this.transport.dead) throw new Error("Claude session process is closed.");
		if (request.permissionMode !== this.currentPermissionMode) try {
			await this.sendControlRequest({
				subtype: "set_permission_mode",
				mode: permissionModeArg(request.permissionMode)
			}, 1e4);
			this.currentPermissionMode = request.permissionMode;
		} catch (error) {
			onEvent({
				type: "activity",
				text: `▸ Permission mode switch notice: ${error instanceof Error ? error.message : String(error)}`
			});
		}
		const nextModel = request.model && request.model !== "default" ? request.model : void 0;
		if (nextModel !== this.currentModel) try {
			await this.sendControlRequest({
				subtype: "set_model",
				model: nextModel ?? null
			}, 1e4);
			this.currentModel = nextModel;
		} catch (error) {
			onEvent({
				type: "activity",
				text: `▸ Model switch notice: ${error instanceof Error ? error.message : String(error)}`
			});
		}
		if (request.reasoningEffort !== this.currentEffort) try {
			await this.sendControlRequest({
				subtype: "apply_flag_settings",
				settings: request.reasoningEffort ? { effortLevel: request.reasoningEffort } : {}
			}, 1e4);
			this.currentEffort = request.reasoningEffort;
		} catch {}
		const turnFinished = new Promise((resolve, reject) => {
			this.finishTurn = resolve;
			this.failTurn = reject;
		});
		this.activeHandler = onEvent;
		const onAbort = () => {
			this.cancel();
		};
		request.signal.addEventListener("abort", onAbort, { once: true });
		try {
			const content = [];
			for (const block of request.blocks) if (block.type === "image") content.push({
				type: "image",
				source: {
					type: "base64",
					media_type: block.mediaType,
					data: block.base64
				}
			});
			else if (block.text !== "") content.push({
				type: "text",
				text: block.text
			});
			if (content.length === 0) content.push({
				type: "text",
				text: ""
			});
			this.transport.sendRaw({
				type: "user",
				message: {
					role: "user",
					content
				}
			});
			onEvent({ type: "accepted" });
			await turnFinished;
		} finally {
			request.signal.removeEventListener("abort", onAbort);
			this.activeHandler = void 0;
			this.finishTurn = void 0;
			this.failTurn = void 0;
		}
	}
	cancel() {
		if (!this.transport.dead) this.sendControlRequest({ subtype: "interrupt" }, 5e3).catch(() => {});
	}
	async compact(signal) {
		if (this.transport.dead) return false;
		let errorMessage;
		try {
			await this.runTurn({
				blocks: [{
					type: "text",
					text: "/compact"
				}],
				cwd: this.cwd,
				permissionMode: this.currentPermissionMode,
				approvalPolicy: "never",
				signal
			}, (event) => {
				if (event.type === "error") errorMessage = event.message;
			});
			return errorMessage === void 0;
		} catch {
			return false;
		}
	}
	async close() {
		await this.transport.close();
		for (const file of this.tempFiles) rmSync(file, { force: true });
	}
	async handleIncomingControlRequest(msg) {
		const requestId = typeof msg.request_id === "string" ? msg.request_id : "";
		const req = msg.request && typeof msg.request === "object" ? msg.request : void 0;
		if (!requestId || !req) return;
		if (req.subtype === "can_use_tool") {
			const toolName = typeof req.tool_name === "string" ? req.tool_name : "tool";
			const input = req.input && typeof req.input === "object" ? req.input : {};
			const emit = this.activeHandler;
			if (!emit) {
				this.replyControl(requestId, {
					behavior: "deny",
					message: "No active turn."
				});
				return;
			}
			const options = [{
				optionId: "allow",
				name: "Allow once",
				kind: "allow_once"
			}, {
				optionId: "deny",
				name: "Deny",
				kind: "reject_once"
			}];
			if (await new Promise((resolve) => {
				emit({
					type: "permission",
					id: requestId,
					title: `Claude tool: ${toolName}`,
					detail: JSON.stringify(input).slice(0, 240),
					changes: ![
						"Read",
						"Glob",
						"Grep",
						"LS",
						"WebSearch"
					].includes(toolName),
					options,
					reply: resolve
				});
			}) === "allow") this.replyControl(requestId, {
				behavior: "allow",
				updatedInput: input
			});
			else this.replyControl(requestId, {
				behavior: "deny",
				message: "User declined tool execution."
			});
			return;
		}
		this.replyControl(requestId, {});
	}
	replyControl(requestId, response) {
		try {
			this.transport.sendRaw({
				type: "control_response",
				response: {
					subtype: "success",
					request_id: requestId,
					response
				}
			});
		} catch {}
	}
};
const claudeDriver = {
	kernelId: "claude",
	async listModels(executable, opts) {
		let sessionRef;
		sessionRef = new ClaudeDriverSession(new JsonRpcTransport({
			file: executable.file,
			args: [...executable.prefixArgs, ...CLAUDE_BASE_ARGS],
			cwd: opts.cwd,
			onMessage: (msg) => sessionRef?.handleMessage(msg),
			onExit: (err) => sessionRef?.handleExit(err)
		}), randomUUID(), opts.cwd, [], "workspace-write");
		try {
			return normalizeClaudeModels((await sessionRef.sendControlRequest({ subtype: "initialize" }, 15e3)).models);
		} finally {
			await sessionRef.close();
		}
	},
	async openSession(executable, opts) {
		const spawnAttempt = async (extraArgs, flags) => {
			const tempFiles = [];
			const args = [
				...executable.prefixArgs,
				...CLAUDE_BASE_ARGS,
				"--permission-mode",
				permissionModeArg(opts.permissionMode),
				...claudeSystemPromptArgs(opts.systemPrompt, tempFiles),
				...claudeMcpArgs(opts.mcp),
				...extraArgs
			];
			let sessionRef;
			sessionRef = new ClaudeDriverSession(new JsonRpcTransport({
				file: executable.file,
				args,
				cwd: opts.cwd,
				onMessage: (msg) => sessionRef?.handleMessage(msg),
				onExit: (err) => sessionRef?.handleExit(err)
			}), opts.resumeId ?? opts.forkFromId ?? randomUUID(), opts.cwd, tempFiles, opts.permissionMode, flags);
			try {
				await sessionRef.sendControlRequest({ subtype: "initialize" }, 15e3);
				return sessionRef;
			} catch (error) {
				await sessionRef.close();
				throw error;
			}
		};
		const resumeArgs = opts.forkFromId ? [
			"--resume",
			opts.forkFromId,
			"--fork-session"
		] : opts.resumeId ? ["--resume", opts.resumeId] : [];
		try {
			return await spawnAttempt(resumeArgs, {
				resumed: Boolean(opts.resumeId) && !opts.forkFromId,
				forked: Boolean(opts.forkFromId),
				idConfirmed: Boolean(opts.resumeId) && !opts.forkFromId
			});
		} catch (error) {
			if (!opts.resumeId && !opts.forkFromId) throw error;
			return await spawnAttempt([], {
				resumed: false,
				forked: false,
				idConfirmed: false
			});
		}
	}
};
// src/host/drivers/codex.ts
function approvalPolicyFor(mode, approvalPolicy) {
	if (approvalPolicy === "never") return "never";
	if (mode === "full-access") return "never";
	return "on-request";
}
function threadSandboxFor(mode) {
	if (mode === "full-access") return "danger-full-access";
	if (mode === "read-only") return "read-only";
	return "workspace-write";
}
function turnSandboxPolicyFor(mode, cwd) {
	if (mode === "full-access") return { type: "dangerFullAccess" };
	if (mode === "read-only") return { type: "readOnly" };
	return {
		type: "workspaceWrite",
		writableRoots: [cwd]
	};
}
function mcpToolApprovalElicitation(data) {
	if ((data._meta && typeof data._meta === "object" ? data._meta : void 0)?.codex_approval_kind !== "mcp_tool_call") return void 0;
	return {
		serverName: typeof data.serverName === "string" && data.serverName ? data.serverName : "MCP server",
		...typeof data.message === "string" && data.message ? { message: data.message } : {}
	};
}
function unsupportedServerRequest(method) {
	return Object.assign(/* @__PURE__ */ new Error(`Codex server request "${method}" is not supported by dsh-third-kernel.`), { code: -32601 });
}
function codexMcpConfig(mcp) {
	if (!mcp) return {};
	return { config: { mcp_servers: { [mcp.name]: {
		command: process.execPath,
		args: [mcp.bridgePath, "--no-notification-stream"],
		env: {
			ELECTRON_RUN_AS_NODE: "1",
			THIRD_KERNEL_MCP_URL: mcp.url,
			THIRD_KERNEL_MCP_TOKEN: mcp.token,
			NO_PROXY: "127.0.0.1,localhost,::1",
			no_proxy: "127.0.0.1,localhost,::1"
		}
	} } } };
}
function threadIdOf(res) {
	const thread = res?.thread && typeof res.thread === "object" ? res.thread : void 0;
	if (typeof thread?.id === "string" && thread.id) return thread.id;
	return typeof res?.threadId === "string" && res.threadId ? res.threadId : void 0;
}
function legacyApprovalDecision(optionId) {
	if (optionId === "accept") return { decision: "approved" };
	if (optionId === "acceptForSession") return { decision: "approved_for_session" };
	return { decision: { denied: { rejection: optionId === null ? "No active turn." : "Declined by client." } } };
}
function normalizeEffort(raw) {
	if (typeof raw === "string" && raw.trim()) return {
		id: raw.trim(),
		name: raw.trim()
	};
	if (raw && typeof raw === "object") {
		const obj = raw;
		const id = typeof obj.reasoningEffort === "string" ? obj.reasoningEffort : typeof obj.effort === "string" ? obj.effort : typeof obj.id === "string" ? obj.id : void 0;
		if (!id) return void 0;
		const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : id;
		const description = typeof obj.description === "string" && obj.description.trim() ? obj.description.trim() : void 0;
		return {
			id,
			name,
			...description ? { description } : {}
		};
	}
}
function normalizeCodexModel(raw) {
	if (!raw || typeof raw !== "object") return void 0;
	const obj = raw;
	const id = typeof obj.model === "string" && obj.model.trim() ? obj.model.trim() : typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : void 0;
	if (!id) return void 0;
	const name = typeof obj.displayName === "string" && obj.displayName.trim() ? obj.displayName.trim() : typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : id;
	const description = typeof obj.description === "string" && obj.description.trim() ? obj.description.trim() : void 0;
	const reasoningEfforts = (Array.isArray(obj.supportedReasoningEfforts) ? obj.supportedReasoningEfforts : []).map(normalizeEffort).filter((e) => e !== void 0);
	const rawDefaultEffort = typeof obj.defaultReasoningEffort === "string" && obj.defaultReasoningEffort.trim() ? obj.defaultReasoningEffort.trim() : void 0;
	const defaultReasoningEffort = rawDefaultEffort && reasoningEfforts.some((e) => e.id === rawDefaultEffort) ? rawDefaultEffort : void 0;
	const contextWindow = typeof obj.contextWindow === "number" && obj.contextWindow > 0 ? obj.contextWindow : void 0;
	const inputModalities = Array.isArray(obj.inputModalities) ? obj.inputModalities.filter((item) => item === "text" || item === "image") : [];
	return {
		id,
		name,
		...description ? { description } : {},
		...contextWindow ? { contextWindow } : {},
		...reasoningEfforts.length > 0 ? { reasoningEfforts } : {},
		...defaultReasoningEffort ? { defaultReasoningEffort } : {},
		...inputModalities.length > 0 ? { inputModalities } : {}
	};
}
function describeCodexItem(item, phase) {
	const type = typeof item.type === "string" ? item.type : "";
	if (type === "agentMessage" || type === "reasoning" || type === "userMessage") return void 0;
	if (type === "commandExecution") {
		const cmd = typeof item.command === "string" ? item.command : Array.isArray(item.command) ? item.command.join(" ") : "";
		const exit = typeof item.exitCode === "number" ? ` (exit ${item.exitCode})` : "";
		return phase === "started" ? `▸ Running: ${cmd || "command"}` : `▸ Command finished${exit}: ${cmd || "command"}`;
	}
	if (type === "fileChange") {
		const paths = (Array.isArray(item.changes) ? item.changes : []).map((c) => c && typeof c === "object" ? c.path : void 0).filter((p) => typeof p === "string");
		const label = paths.length > 0 ? paths.slice(0, 4).join(", ") : "files";
		return phase === "started" ? `▸ Editing: ${label}` : `▸ Edited: ${label}`;
	}
	if (type === "webSearch") {
		const query = typeof item.query === "string" ? item.query : "";
		return phase === "started" ? `▸ Web search: ${query}` : `▸ Web search done: ${query}`;
	}
	if (type === "mcpToolCall") {
		const server = typeof item.server === "string" ? item.server : "mcp";
		const tool = typeof item.tool === "string" ? item.tool : "tool";
		return phase === "started" ? `▸ MCP ${server}/${tool}` : `▸ MCP ${server}/${tool} done`;
	}
	if (phase === "started" && type) return `▸ ${type}`;
}
function extractTokenUsage(params) {
	if (!params || typeof params !== "object") return void 0;
	const root = params;
	const usage = root.tokenUsage && typeof root.tokenUsage === "object" ? root.tokenUsage.last ?? root.tokenUsage.total : root.usage ?? root;
	if (!usage || typeof usage !== "object") return void 0;
	const rawInput = typeof usage.inputTokens === "number" ? usage.inputTokens : 0;
	const cachedRead = typeof usage.cachedInputTokens === "number" ? usage.cachedInputTokens : 0;
	const outputTokens = typeof usage.outputTokens === "number" ? usage.outputTokens : 0;
	const reasoningTokens = typeof usage.reasoningOutputTokens === "number" ? usage.reasoningOutputTokens : void 0;
	const totalTokens = typeof usage.totalTokens === "number" ? usage.totalTokens : void 0;
	return {
		inputTokens: Math.max(0, rawInput - cachedRead),
		outputTokens,
		...cachedRead > 0 ? { cacheReadTokens: cachedRead } : {},
		...reasoningTokens !== void 0 && reasoningTokens > 0 ? { reasoningTokens } : {},
		...totalTokens !== void 0 && totalTokens > 0 ? { totalTokens } : {}
	};
}
var CodexDriverSession = class {
	id;
	kernelId = "codex";
	cwd;
	resumed;
	forked;
	transport;
	pendingSystemPrompt;
	activeTurnId;
	cancelRequested = false;
	activeHandler;
	finishTurn;
	failTurn;
	compactWaiter;
	mcpServerName;
	constructor(transport, threadId, cwd, options = {}) {
		this.transport = transport;
		this.id = threadId;
		this.cwd = cwd;
		this.resumed = options.resumed === true;
		this.forked = options.forked === true;
		this.pendingSystemPrompt = options.pendingSystemPrompt;
		this.mcpServerName = options.mcpServerName;
	}
	get dead() {
		return this.transport.dead;
	}
	handleNotification(method, params) {
		const emit = this.activeHandler;
		if (method === "turn/completed" && this.compactWaiter) {
			const data = params && typeof params === "object" ? params : {};
			const turn = data.turn && typeof data.turn === "object" ? data.turn : void 0;
			const ok = typeof turn?.status !== "string" || turn.status !== "failed";
			const resolve = this.compactWaiter;
			this.compactWaiter = void 0;
			resolve(ok);
		}
		if (!emit) return;
		const data = params && typeof params === "object" ? params : {};
		if (method === "item/agentMessage/delta") {
			const text = typeof data.delta === "string" ? data.delta : "";
			if (text) emit({
				type: "text",
				text
			});
			return;
		}
		if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") {
			const text = typeof data.delta === "string" ? data.delta : "";
			if (text) emit({
				type: "thought",
				text
			});
			return;
		}
		if (method === "item/started" || method === "item/completed") {
			const item = data.item && typeof data.item === "object" ? data.item : void 0;
			if (item) {
				if (item.type === "contextCompaction" || item.type === "context_compaction") {
					emit({
						type: "compaction",
						status: method === "item/started" ? "started" : "completed"
					});
					return;
				}
				const line = describeCodexItem(item, method === "item/started" ? "started" : "completed");
				if (line) emit({
					type: "activity",
					text: line,
					...item.status === "failed" || typeof item.exitCode === "number" && item.exitCode !== 0 ? { failed: true } : {}
				});
			}
			return;
		}
		if (method === "thread/tokenUsage/updated") {
			const tokenUsage = data.tokenUsage && typeof data.tokenUsage === "object" ? data.tokenUsage : void 0;
			const last = tokenUsage?.last && typeof tokenUsage.last === "object" ? tokenUsage.last : void 0;
			const used = typeof last?.totalTokens === "number" ? last.totalTokens : void 0;
			const size = typeof tokenUsage?.modelContextWindow === "number" ? tokenUsage.modelContextWindow : void 0;
			if (used !== void 0 || size !== void 0) emit({
				type: "context",
				...used !== void 0 ? { used } : {},
				...size !== void 0 ? { size } : {}
			});
			const usage = extractTokenUsage(data);
			if (usage) emit({
				type: "usage",
				usage
			});
			return;
		}
		if (method === "turn/completed") {
			const turn = data.turn && typeof data.turn === "object" ? data.turn : void 0;
			const status = typeof turn?.status === "string" ? turn.status : "completed";
			if (status === "failed") {
				const errObj = turn?.error && typeof turn.error === "object" ? turn.error : void 0;
				emit({
					type: "error",
					message: typeof errObj?.message === "string" ? errObj.message : "Codex turn failed."
				});
			} else if (status === "interrupted") emit({
				type: "done",
				stopReason: "cancelled"
			});
			else emit({
				type: "done",
				stopReason: "stop"
			});
			this.activeTurnId = void 0;
			this.finishTurn?.();
		}
	}
	async handleRequest(method, params) {
		const data = params && typeof params === "object" ? params : {};
		if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
			const title = method === "item/commandExecution/requestApproval" ? `Run command: ${typeof data.command === "string" ? data.command : "shell command"}` : `Modify files: ${typeof data.reason === "string" ? data.reason : "workspace file change"}`;
			const choice = await this.requestPermission(title, typeof data.cwd === "string" ? data.cwd : void 0, true, [
				{
					optionId: "accept",
					name: "Allow once",
					kind: "allow_once"
				},
				{
					optionId: "acceptForSession",
					name: "Allow for session",
					kind: "allow_always"
				},
				{
					optionId: "decline",
					name: "Decline",
					kind: "reject_once"
				}
			]);
			return { decision: choice === "accept" || choice === "acceptForSession" ? choice : "decline" };
		}
		if (method === "execCommandApproval" || method === "applyPatchApproval") {
			const isCommand = method === "execCommandApproval";
			const command = Array.isArray(data.command) ? data.command.filter((part) => typeof part === "string").join(" ") : "";
			const title = isCommand ? `Run command: ${command || "shell command"}` : `Modify files: ${typeof data.reason === "string" ? data.reason : "workspace file change"}`;
			return legacyApprovalDecision(await this.requestPermission(title, isCommand && typeof data.cwd === "string" ? data.cwd : void 0, true, [
				{
					optionId: "accept",
					name: "Allow once",
					kind: "allow_once"
				},
				{
					optionId: "acceptForSession",
					name: "Allow for session",
					kind: "allow_always"
				},
				{
					optionId: "decline",
					name: "Decline",
					kind: "reject_once"
				}
			]));
		}
		if (method === "mcpServer/elicitation/request") {
			if (this.mcpServerName && data.serverName === this.mcpServerName && data._meta && typeof data._meta === "object" && data._meta.codex_approval_kind === "mcp_tool_call") return {
				action: "accept",
				content: null,
				_meta: null
			};
			const approval = mcpToolApprovalElicitation(data);
			if (!approval) return {
				action: "decline",
				content: null
			};
			return await this.requestPermission(`MCP tool call from ${approval.serverName}`, approval.message, true, [{
				optionId: "accept",
				name: "Allow once",
				kind: "allow_once"
			}, {
				optionId: "decline",
				name: "Decline",
				kind: "reject_once"
			}]) === "accept" ? {
				action: "accept",
				content: null,
				_meta: null
			} : {
				action: "decline",
				content: null
			};
		}
		if (method === "item/tool/requestUserInput") return { answers: {} };
		if (method === "item/permissions/requestApproval") return { permissions: {} };
		if (method === "item/tool/call") return {
			success: false,
			errorMessage: "Dynamic tool calls are not supported by dsh-third-kernel."
		};
		throw unsupportedServerRequest(method);
	}
	requestPermission(title, detail, changes, options) {
		const emit = this.activeHandler;
		if (!emit) return Promise.resolve(null);
		return new Promise((resolve) => {
			emit({
				type: "permission",
				id: randomUUID(),
				title,
				...detail !== void 0 ? { detail } : {},
				changes,
				options,
				reply: (optionId) => resolve(optionId)
			});
		});
	}
	handleExit(error) {
		this.failTurn?.(error);
	}
	async runTurn(request, onEvent) {
		if (this.transport.dead) throw new Error("Codex session process is closed.");
		const turnFinished = new Promise((resolve, reject) => {
			this.finishTurn = resolve;
			this.failTurn = reject;
		});
		this.cancelRequested = false;
		this.activeHandler = onEvent;
		const onAbort = () => {
			this.cancel();
		};
		request.signal.addEventListener("abort", onAbort, { once: true });
		try {
			const input = [];
			const blocks = this.pendingSystemPrompt ? withSystemPromptBlocks(request.blocks, this.pendingSystemPrompt) : request.blocks;
			this.pendingSystemPrompt = void 0;
			for (const block of blocks) if (block.type === "image") input.push({
				type: "image",
				url: `data:${block.mediaType};base64,${block.base64}`
			});
			else if (block.text !== "") input.push({
				type: "text",
				text: block.text
			});
			if (input.length === 0) input.push({
				type: "text",
				text: ""
			});
			const params = {
				threadId: this.id,
				input,
				approvalPolicy: approvalPolicyFor(request.permissionMode, request.approvalPolicy),
				sandboxPolicy: turnSandboxPolicyFor(request.permissionMode, request.cwd)
			};
			if (request.model && request.model !== "default") params.model = request.model;
			if (request.reasoningEffort) params.effort = request.reasoningEffort;
			const startRes = await this.transport.request("turn/start", params, {
				timeoutMs: 6e4,
				signal: request.signal
			});
			const turn = startRes?.turn && typeof startRes.turn === "object" ? startRes.turn : void 0;
			this.activeTurnId = typeof turn?.id === "string" ? turn.id : void 0;
			onEvent({ type: "accepted" });
			if (this.cancelRequested && this.activeTurnId) this.cancel();
			await turnFinished;
		} finally {
			request.signal.removeEventListener("abort", onAbort);
			this.cancelRequested = false;
			this.activeHandler = void 0;
			this.finishTurn = void 0;
			this.failTurn = void 0;
		}
	}
	cancel() {
		this.cancelRequested = true;
		if (!this.transport.dead && this.activeTurnId) this.transport.request("turn/interrupt", {
			threadId: this.id,
			turnId: this.activeTurnId
		}, { timeoutMs: 5e3 }).catch(() => {});
	}
	async compact(signal) {
		if (this.transport.dead) return false;
		let settled = false;
		let resolveDone;
		const done = new Promise((resolve) => {
			resolveDone = resolve;
		});
		let timer;
		let onAbort = () => {};
		const finish = (ok) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			signal.removeEventListener("abort", onAbort);
			if (this.compactWaiter === finish) this.compactWaiter = void 0;
			resolveDone(ok);
		};
		onAbort = () => finish(false);
		this.compactWaiter = finish;
		timer = setTimeout(finish, 12e4, false);
		timer.unref?.();
		if (signal.aborted) finish(false);
		else signal.addEventListener("abort", onAbort, { once: true });
		try {
			await this.transport.request("thread/compact/start", { threadId: this.id }, {
				timeoutMs: 3e4,
				signal
			});
		} catch (error) {
			finish(false);
			if (error.code === -32601) return false;
			throw error;
		}
		return await done;
	}
	async close() {
		await this.transport.close();
	}
};
async function initializeCodex(transport, signal) {
	await transport.request("initialize", { clientInfo: {
		name: PLUGIN_ID,
		title: "DSH Third Kernel",
		version: "0.3.0"
	} }, {
		timeoutMs: 15e3,
		signal
	});
	transport.notify("initialized", {});
}
// src/host/drivers/index.ts
const DRIVERS = {
	codex: {
		kernelId: "codex",
		async listModels(executable, opts) {
			const transport = new JsonRpcTransport({
				file: executable.file,
				args: [
					...executable.prefixArgs,
					"app-server",
					"--listen",
					"stdio://"
				],
				cwd: opts.cwd
			});
			try {
				await initializeCodex(transport, opts.signal);
				const models = [];
				const seen = /* @__PURE__ */ new Set();
				let cursor;
				for (let page = 0; page < 10; page++) {
					const res = await transport.request("model/list", {
						...cursor ? { cursor } : {},
						includeHidden: false
					}, {
						timeoutMs: 15e3,
						signal: opts.signal
					});
					const items = Array.isArray(res?.data) ? res.data : Array.isArray(res?.models) ? res.models : [];
					for (const item of items) {
						const normalized = normalizeCodexModel(item);
						if (normalized && !seen.has(normalized.id)) {
							seen.add(normalized.id);
							models.push(normalized);
						}
					}
					cursor = typeof res?.nextCursor === "string" && res.nextCursor.trim() ? res.nextCursor : void 0;
					if (!cursor) break;
				}
				return models;
			} finally {
				await transport.close();
			}
		},
		async openSession(executable, opts) {
			let sessionRef;
			const transport = new JsonRpcTransport({
				file: executable.file,
				args: [
					...executable.prefixArgs,
					"app-server",
					"--listen",
					"stdio://"
				],
				cwd: opts.cwd,
				onNotification: (method, params) => sessionRef?.handleNotification(method, params),
				onRequest: (_id, method, params) => sessionRef ? sessionRef.handleRequest(method, params) : Promise.resolve({ decision: "decline" }),
				onExit: (error) => sessionRef?.handleExit(error)
			});
			try {
				await initializeCodex(transport, opts.signal);
				const baseParams = {
					cwd: opts.cwd,
					approvalPolicy: approvalPolicyFor(opts.permissionMode, opts.approvalPolicy),
					sandbox: threadSandboxFor(opts.permissionMode),
					...codexMcpConfig(opts.mcp)
				};
				if (opts.forkFromId) try {
					sessionRef = new CodexDriverSession(transport, threadIdOf(await transport.request("thread/fork", {
						threadId: opts.forkFromId,
						...baseParams,
						...opts.systemPrompt ? { developerInstructions: opts.systemPrompt } : {}
					}, {
						timeoutMs: 2e4,
						signal: opts.signal
					})) ?? randomUUID(), opts.cwd, {
						forked: true,
						mcpServerName: opts.mcp?.name
					});
					return sessionRef;
				} catch {}
				if (opts.resumeId) try {
					const res = await transport.request("thread/resume", {
						threadId: opts.resumeId,
						...baseParams
					}, {
						timeoutMs: 2e4,
						signal: opts.signal
					});
					let pendingSystemPrompt;
					if (opts.systemPromptChanged && opts.systemPrompt) try {
						await transport.request("thread/inject_items", {
							threadId: opts.resumeId,
							items: [{
								type: "developerMessage",
								text: opts.systemPrompt
							}]
						}, {
							timeoutMs: 15e3,
							signal: opts.signal
						});
					} catch {
						pendingSystemPrompt = opts.systemPrompt;
					}
					sessionRef = new CodexDriverSession(transport, threadIdOf(res) ?? opts.resumeId, opts.cwd, {
						resumed: true,
						pendingSystemPrompt,
						mcpServerName: opts.mcp?.name
					});
					return sessionRef;
				} catch {}
				sessionRef = new CodexDriverSession(transport, threadIdOf(await transport.request("thread/start", {
					...baseParams,
					...opts.systemPrompt ? { developerInstructions: opts.systemPrompt } : {}
				}, {
					timeoutMs: 2e4,
					signal: opts.signal
				})) ?? randomUUID(), opts.cwd, { mcpServerName: opts.mcp?.name });
				return sessionRef;
			} catch (error) {
				await transport.close();
				throw error;
			}
		}
	},
	claude: claudeDriver,
	agy: agyDriver
};
function driverFor(kernelId) {
	return DRIVERS[kernelId];
}
// src/host/mcp/server.ts
const HOST_HEADER_RE = /^(?:\[([^\]]+)\]|([^:\s/\\?#@]+))(?::(\d+))?$/;
function isLoopbackHostHeader(host, exactPort) {
	const clean = host.toLowerCase();
	if (clean === "::1") return true;
	const match = HOST_HEADER_RE.exec(clean);
	if (!match || match[3] !== void 0 && Number(match[3]) > 65535) return false;
	if (exactPort !== void 0 && match[3] !== void 0 && Number(match[3]) !== exactPort) return false;
	if (match[1] !== void 0) return match[1] === "::1";
	const hostname = match[2];
	return hostname === "localhost" || isIP(hostname) === 4 && hostname.startsWith("127.");
}
function isLoopbackOrigin(origin) {
	if (origin === void 0) return true;
	const trimmed = origin.trim();
	if (trimmed === "") return true;
	let url;
	try {
		url = new URL(trimmed);
	} catch {
		return false;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return false;
	if (trimmed !== url.origin) return false;
	if (url.port !== "" && Number(url.port) === 0) return false;
	return isLoopbackHostHeader(url.host, void 0);
}
const PROTOCOL_VERSION = "2025-03-26";
const SERVER_NAME = "dsh-third-kernel";
const SERVER_VERSION = "1";
const KEEPALIVE_MS = 2e4;
const MAX_BODY_BYTES = 16777216;
const BODY_TIMEOUT_MS = 3e4;
const BODY_SLAB_BYTES = 65536;
function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}
function asRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function isJsonRpcId(value) {
	return value === null || typeof value === "string" || typeof value === "number";
}
function errorResponse(id, code, message) {
	return {
		jsonrpc: "2.0",
		id,
		error: {
			code,
			message
		}
	};
}
function respondJson(response, status, body, headers) {
	if (response.writableEnded || response.destroyed) return;
	try {
		response.writeHead(status, {
			"content-type": "application/json",
			...headers
		});
		response.end(JSON.stringify(body));
	} catch {}
}
function bodyReadError(code, message) {
	return Object.assign(new Error(message), { code });
}
function readBody(request, maxBytes, timeoutMs) {
	return new Promise((resolve, reject) => {
		let slabs = [];
		let slab = null;
		let slabOffset = 0;
		let total = 0;
		let ended = false;
		let settled = false;
		let timer;
		function cleanup() {
			if (timer !== void 0) clearTimeout(timer);
			request.removeListener("data", onData);
			request.removeListener("end", onEnd);
			request.removeListener("error", onError);
			request.removeListener("close", onClose);
			slabs = [];
			slab = null;
			slabOffset = 0;
		}
		function fail(error) {
			if (settled) return;
			settled = true;
			cleanup();
			request.resume();
			reject(error);
		}
		function onData(chunk) {
			if (settled) return;
			const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			if (buffer.length === 0) return;
			if (buffer.length > maxBytes - total) {
				fail(bodyReadError("BODY_TOO_LARGE", `request body exceeds the ${maxBytes} byte limit`));
				return;
			}
			let sourceOffset = 0;
			while (sourceOffset < buffer.length) {
				if (slab === null || slabOffset === slab.length) {
					const remainingCap = maxBytes - total;
					slab = Buffer.allocUnsafe(Math.min(BODY_SLAB_BYTES, remainingCap));
					slabOffset = 0;
					slabs.push(slab);
				}
				const copyLength = Math.min(buffer.length - sourceOffset, slab.length - slabOffset);
				buffer.copy(slab, slabOffset, sourceOffset, sourceOffset + copyLength);
				slabOffset += copyLength;
				sourceOffset += copyLength;
				total += copyLength;
			}
		}
		function onEnd() {
			if (settled) return;
			ended = true;
			settled = true;
			const filledSlabs = slabs;
			const lastOffset = slabOffset;
			const byteCount = total;
			cleanup();
			try {
				if (byteCount === 0 || filledSlabs.length === 0) {
					resolve("");
					return;
				}
				if (filledSlabs.length === 1) {
					resolve(filledSlabs[0].toString("utf8", 0, lastOffset));
					return;
				}
				filledSlabs[filledSlabs.length - 1] = filledSlabs[filledSlabs.length - 1].subarray(0, lastOffset);
				resolve(Buffer.concat(filledSlabs, byteCount).toString("utf8"));
			} catch (error) {
				reject(error);
			}
		}
		function onError(error) {
			fail(error);
		}
		function onClose() {
			if (!ended) fail(bodyReadError("BODY_INCOMPLETE", "the connection closed before the request body completed"));
		}
		const contentLength = request.headers["content-length"];
		if (typeof contentLength === "string" && /^\d+$/u.test(contentLength) && BigInt(contentLength) > BigInt(maxBytes)) {
			fail(bodyReadError("BODY_TOO_LARGE", `request body exceeds the ${maxBytes} byte limit`));
			return;
		}
		slabs = [];
		timer = setTimeout(() => fail(bodyReadError("BODY_TIMEOUT", `request body did not complete within ${timeoutMs} ms`)), timeoutMs);
		timer.unref?.();
		request.on("data", onData);
		request.on("end", onEnd);
		request.on("error", onError);
		request.on("close", onClose);
	});
}
function closeServer(server) {
	if (!server.listening) return Promise.resolve();
	return new Promise((resolve) => {
		const timer = setTimeout(() => server.closeAllConnections?.(), 50);
		timer.unref?.();
		server.close(() => {
			clearTimeout(timer);
			resolve();
		});
		server.closeIdleConnections?.();
	});
}
function toolSignature(tools) {
	return tools.map((tool) => tool.name).filter(Boolean).sort().join("\0");
}
var LoopbackMcp = class {
	token;
	options;
	server;
	port;
	closed = false;
	startPromise;
	closePromise;
	calls = /* @__PURE__ */ new Map();
	streams = /* @__PURE__ */ new Set();
	constructor(options) {
		this.options = options;
		this.token = randomBytes(32).toString("hex");
	}
	get url() {
		if (this.port === void 0) throw new Error("The MCP server is not listening.");
		return `http://127.0.0.1:${this.port}/mcp`;
	}
	listen() {
		if (this.closed) return Promise.reject(/* @__PURE__ */ new Error("The MCP server is closed."));
		if (this.startPromise !== void 0) return this.startPromise;
		this.startPromise = this.start().catch((error) => {
			this.startPromise = void 0;
			if (this.server !== void 0 && !this.server.listening) this.server = void 0;
			throw error;
		});
		return this.startPromise;
	}
	async start() {
		const server = createServer((request, response) => {
			this.serve(request, response).catch(() => {
				respondJson(response, 500, errorResponse(null, -32603, "Internal error"));
			});
		});
		this.server = server;
		await new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				server.off("error", reject);
				resolve();
			});
		});
		if (this.closed) {
			await closeServer(server);
			throw new Error("The MCP server is closed.");
		}
		const address = server.address();
		if (address === null || typeof address === "string") {
			await closeServer(server);
			throw new Error("The MCP server did not expose a TCP port.");
		}
		this.port = address.port;
		return this.url;
	}
	failAll(error) {
		const message = error.message || String(error);
		for (const call of [...this.calls.values()]) call.fail(message);
		this.calls.clear();
	}
	notifyToolsChanged() {
		if (this.closed) return 0;
		const payload = `data: ${JSON.stringify({
			jsonrpc: "2.0",
			method: "notifications/tools/list_changed"
		})}\n\n`;
		let notified = 0;
		for (const stream of [...this.streams]) {
			if (stream.response.writableEnded || stream.response.destroyed) {
				stream.close();
				continue;
			}
			try {
				stream.response.write(payload);
				notified += 1;
			} catch {
				stream.close();
			}
		}
		return notified;
	}
	close() {
		if (this.closePromise !== void 0) return this.closePromise;
		this.closed = true;
		this.failAll(/* @__PURE__ */ new Error("The MCP server closed."));
		for (const stream of [...this.streams]) stream.close();
		this.closePromise = (async () => {
			if (this.startPromise !== void 0) try {
				await this.startPromise;
			} catch {}
			if (this.server !== void 0) await closeServer(this.server);
		})();
		return this.closePromise;
	}
	async serve(request, response) {
		const hostHeader = request.headers.host;
		const originHeader = request.headers.origin;
		if (hostHeader !== void 0 && hostHeader !== "" && !isLoopbackHostHeader(hostHeader, this.port) || !isLoopbackOrigin(originHeader)) {
			respondJson(response, 403, errorResponse(null, -32003, "forbidden"));
			return;
		}
		if (request.headers.authorization !== `Bearer ${this.token}`) {
			respondJson(response, 401, errorResponse(null, -32001, "unauthorized"));
			return;
		}
		if (this.closed) {
			respondJson(response, 503, errorResponse(null, -32e3, "The MCP server is closed."));
			return;
		}
		if (request.method === "GET") {
			this.serveStream(response);
			return;
		}
		if (request.method !== "POST") {
			try {
				response.writeHead(405, { allow: "GET, POST" });
				response.end();
			} catch {}
			return;
		}
		let body;
		try {
			body = await readBody(request, MAX_BODY_BYTES, BODY_TIMEOUT_MS);
		} catch (error) {
			this.rejectBody(request, response, error);
			return;
		}
		let parsed;
		try {
			parsed = JSON.parse(body);
		} catch {
			respondJson(response, 400, errorResponse(null, -32700, "Parse error"));
			return;
		}
		const batch = Array.isArray(parsed);
		const messages = Array.isArray(parsed) ? parsed : [parsed];
		if (messages.length === 0) {
			respondJson(response, 400, errorResponse(null, -32600, "Invalid Request"));
			return;
		}
		const replies = [];
		const calls = [];
		for (const raw of messages) {
			const record = asRecord(raw);
			if (record === void 0) {
				replies.push(errorResponse(null, -32600, "Invalid Request"));
				continue;
			}
			const method = record.method;
			const hasId = Object.hasOwn(record, "id");
			const id = record.id;
			if (typeof method !== "string") {
				if (Object.hasOwn(record, "result") || Object.hasOwn(record, "error")) continue;
				replies.push(errorResponse(hasId && isJsonRpcId(id) ? id : null, -32600, "Invalid Request"));
				continue;
			}
			if (!hasId) {
				if (method === "notifications/cancelled") this.cancelPendingCall(record.params);
				continue;
			}
			if (!isJsonRpcId(id)) {
				replies.push(errorResponse(null, -32600, "Invalid Request"));
				continue;
			}
			if (method === "tools/call") {
				calls.push({
					id,
					params: record.params
				});
				continue;
			}
			replies.push(this.answer(id, method, record.params));
		}
		if (calls.length > 0) {
			if (batch && messages.length > 1) {
				for (const call of calls) replies.push(errorResponse(call.id, -32600, "tools/call is not supported in a batch request"));
				respondJson(response, 200, replies);
				return;
			}
			this.serveToolCall(calls[0].id, calls[0].params, response);
			return;
		}
		if (replies.length === 0) {
			response.writeHead(202);
			response.end();
			return;
		}
		respondJson(response, 200, replyBody(replies, batch));
	}
	rejectBody(request, response, error) {
		if (response.destroyed || response.writableEnded) return;
		const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : void 0;
		const status = code === "BODY_TOO_LARGE" ? 413 : code === "BODY_TIMEOUT" ? 408 : 400;
		const message = status === 413 ? "Request body too large." : status === 408 ? "Request body timed out." : "Request body read failed.";
		const incomplete = !request.destroyed && !request.readableEnded;
		respondJson(response, status, errorResponse(null, -32e3, message), incomplete ? { connection: "close" } : void 0);
		if (!incomplete) return;
		const socket = request.socket;
		const drainTimer = setTimeout(() => socket.destroy(), BODY_TIMEOUT_MS);
		drainTimer.unref?.();
		const clearDrain = () => {
			clearTimeout(drainTimer);
			request.removeListener("end", clearDrain);
			request.removeListener("close", clearDrain);
			socket.removeListener("close", clearDrain);
		};
		request.once("end", clearDrain);
		request.once("close", clearDrain);
		socket.once("close", clearDrain);
	}
	answer(id, method, params) {
		try {
			switch (method) {
				case "initialize": {
					const requested = asRecord(params)?.protocolVersion;
					return {
						jsonrpc: "2.0",
						id,
						result: {
							protocolVersion: typeof requested === "string" && requested !== "" ? requested : PROTOCOL_VERSION,
							capabilities: { tools: { listChanged: true } },
							serverInfo: {
								name: SERVER_NAME,
								version: SERVER_VERSION
							}
						}
					};
				}
				case "ping": return {
					jsonrpc: "2.0",
					id,
					result: {}
				};
				case "tools/list": {
					const listed = this.options.tools();
					this.options.onToolsListed?.(toolSignature(listed));
					return {
						jsonrpc: "2.0",
						id,
						result: { tools: listed.map((tool) => ({
							name: tool.name,
							description: tool.description,
							inputSchema: tool.inputSchema
						})) }
					};
				}
				default: return errorResponse(id, -32601, `Method not found: ${method}`);
			}
		} catch (error) {
			return errorResponse(id, -32603, errorMessage(error));
		}
	}
	cancelPendingCall(params) {
		const requestId = asRecord(params)?.requestId;
		if (!isJsonRpcId(requestId)) return;
		for (const call of this.calls.values()) if (call.requestId === requestId) {
			call.cancel();
			return;
		}
	}
	serveToolCall(id, params, response) {
		let listed;
		try {
			listed = this.options.tools();
		} catch (error) {
			respondJson(response, 200, errorResponse(id, -32603, errorMessage(error)));
			return;
		}
		const request = asRecord(params);
		const name = typeof request?.name === "string" ? request.name : "";
		if (name === "") {
			respondJson(response, 200, errorResponse(id, -32602, "tools/call requires a tool name."));
			return;
		}
		if (!listed.some((tool) => tool.name === name)) {
			respondJson(response, 200, errorResponse(id, -32602, `Unknown tool: ${name}`));
			return;
		}
		let args = {};
		const rawArguments = request?.arguments;
		if (rawArguments !== void 0 && rawArguments !== null) {
			const parsedArguments = asRecord(rawArguments);
			if (parsedArguments === void 0) {
				respondJson(response, 200, errorResponse(id, -32602, "tools/call arguments must be a JSON object."));
				return;
			}
			args = parsedArguments;
		}
		const callId = `mcp-${randomUUID()}`;
		const controller = new AbortController();
		const rawProgressToken = asRecord(request?._meta)?.progressToken;
		const progressToken = typeof rawProgressToken === "string" || typeof rawProgressToken === "number" ? rawProgressToken : callId;
		response.writeHead(200, {
			"content-type": "text/event-stream",
			"cache-control": "no-cache",
			"connection": "keep-alive"
		});
		response.flushHeaders?.();
		let finished = false;
		let progress = 0;
		let timer;
		const send = (message) => {
			if (finished || response.writableEnded || response.destroyed) return;
			try {
				response.write(`data: ${JSON.stringify(message)}\n\n`);
			} catch {}
		};
		const end = (message) => {
			if (finished) return;
			if (message !== void 0) send(message);
			finished = true;
			if (timer !== void 0) clearInterval(timer);
			this.calls.delete(callId);
			try {
				response.end();
			} catch {}
		};
		const failCall = (message) => {
			if (finished) return;
			controller.abort(new Error(message));
			end({
				jsonrpc: "2.0",
				id,
				result: {
					content: [{
						type: "text",
						text: message
					}],
					isError: true
				}
			});
		};
		const abortCall = (reason) => {
			if (finished) return;
			controller.abort(new Error(reason));
			end();
		};
		this.calls.set(callId, {
			requestId: id,
			fail: failCall,
			cancel: () => abortCall("The tool call was cancelled.")
		});
		response.on("close", () => {
			if (finished) return;
			controller.abort(/* @__PURE__ */ new Error("The MCP client disconnected."));
			finished = true;
			if (timer !== void 0) clearInterval(timer);
			this.calls.delete(callId);
		});
		const sendProgress = () => {
			if (finished) return;
			progress += 1;
			send({
				jsonrpc: "2.0",
				method: "notifications/progress",
				params: {
					progressToken,
					progress: progress * KEEPALIVE_MS,
					message: "waiting for the tool result"
				}
			});
		};
		sendProgress();
		timer = setInterval(sendProgress, KEEPALIVE_MS);
		timer.unref?.();
		(async () => {
			if (finished || response.destroyed) {
				abortCall("The MCP client disconnected.");
				return;
			}
			try {
				const result = await this.options.onCall({
					name,
					arguments: args,
					callId,
					signal: controller.signal
				});
				if (!finished) end({
					jsonrpc: "2.0",
					id,
					result: {
						content: result.content,
						isError: result.isError === true
					}
				});
			} catch (error) {
				if (!finished) failCall(errorMessage(error));
			}
		})();
	}
	serveStream(response) {
		let closed = false;
		let timer;
		const stream = {
			response,
			close: () => {
				if (closed) return;
				closed = true;
				if (timer !== void 0) clearInterval(timer);
				this.streams.delete(stream);
				try {
					response.end();
				} catch {}
			}
		};
		try {
			response.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				"connection": "keep-alive"
			});
			response.flushHeaders?.();
		} catch {
			return;
		}
		timer = setInterval(() => {
			if (response.writableEnded || response.destroyed) {
				stream.close();
				return;
			}
			try {
				response.write(": keepalive\n\n");
			} catch {
				stream.close();
			}
		}, KEEPALIVE_MS);
		timer.unref?.();
		response.on("close", stream.close);
		this.streams.add(stream);
	}
};
function replyBody(replies, batch) {
	return batch ? replies : replies[0];
}
// src/host/adapter/index.ts
const DEFAULT_CONTEXT_WINDOW = 2e5;
const IDLE_CLOSE_MS = 6e5;
const REPLAY_MAX_MESSAGES = 12;
const REPLAY_MAX_TEXT_BYTES = 24576;
const REPLAY_MAX_LINE_BYTES = 2e3;
const MCP_SERVER_NAME = "dsh_third_kernel";
const DEFAULT_MCP_TOOLS = ["ask_user_question"];
const TITLE_ARRAY_PREFIX = "Generate the session title from this JSON array of human messages:";
const TITLE_OBJECT_PREFIX = "Update the session title from this JSON object:";
const NON_HUMAN_USER_SOURCES = /* @__PURE__ */ new Set([
	"runtime-context",
	"time-context",
	"user-approval",
	"working-directory",
	"cordis-host-runner",
	"ptc-mode",
	"skill-catalog",
	"model-selection",
	"context-snapshot",
	"session-context"
]);
function isHumanUserMessage(msg) {
	if (msg.role !== "user") return false;
	const source = msg.source;
	if (source && typeof source === "object" && typeof source.kind === "string") return !NON_HUMAN_USER_SOURCES.has(source.kind);
	return true;
}
const CONTEXT_ONLY_SOURCE_KINDS = /* @__PURE__ */ new Set([
	"working-directory",
	"runtime-context",
	"time-context",
	"agent-instructions",
	"skill-catalog",
	"compact-checkpoint",
	"snapshot",
	"context-snapshot",
	"session-context",
	"bot-memory",
	"memory-update",
	"memory-recall",
	"model-selection",
	"user-approval",
	"ptc-mode",
	"cordis-host-runner"
]);
const CONTEXT_ONLY_SOURCE_FORMS = /* @__PURE__ */ new Set([
	"snapshot",
	"instructions",
	"catalog"
]);
function sourceOf(message) {
	const source = message.source;
	if (!source || typeof source !== "object") return void 0;
	const record = source;
	return {
		...typeof record.kind === "string" ? { kind: record.kind } : {},
		...typeof record.form === "string" ? { form: record.form } : {}
	};
}
function isContextOnlyMessage(message) {
	if (message.role !== "user") return false;
	const source = sourceOf(message);
	if (!source) return false;
	return source.form !== void 0 && CONTEXT_ONLY_SOURCE_FORMS.has(source.form) || source.kind !== void 0 && CONTEXT_ONLY_SOURCE_KINDS.has(source.kind);
}
function isDshOnlyContext(message) {
	const kind = sourceOf(message)?.kind;
	return kind === "skill-catalog" || kind === "runtime-context";
}
function systemPromptOf(messages, fallback) {
	const parts = [];
	if (fallback?.trim()) parts.push(fallback.trim());
	for (const message of messages) {
		if (message.role !== "system") continue;
		const text = extractTextFromContent(message.content).trim();
		if (text) parts.push(text);
	}
	return parts.length > 0 ? parts.join("\n") : void 0;
}
function promptHashOf(prompt) {
	return prompt === void 0 ? void 0 : createHash("sha256").update(prompt).digest("hex");
}
function messageIdOf(message) {
	return typeof message.id === "string" ? message.id : void 0;
}
const LOCAL_RETRY_POLICY = resolveRetryPolicy({
	mode: "normal",
	maxRetries: 0
}, "third-kernel");
function extractTextFromContent(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const obj = block;
		if (obj.type === "text" && typeof obj.text === "string") parts.push(obj.text);
	}
	return parts.join("\n");
}
function firstNonEmptyLine(text) {
	return (text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "").trim();
}
function extractSessionTitle(messages) {
	const raw = extractTextFromContent([...messages].reverse().find((m) => m.role === "user")?.content).trim();
	let jsonText;
	if (raw.startsWith(TITLE_ARRAY_PREFIX)) jsonText = raw.slice(66).trim();
	else if (raw.startsWith(TITLE_OBJECT_PREFIX)) jsonText = raw.slice(47).trim();
	if (jsonText !== void 0) {
		try {
			const parsed = JSON.parse(jsonText);
			const items = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray(parsed.messages) ? parsed.messages : void 0;
			if (items) for (const item of items) {
				const line = firstNonEmptyLine(typeof item === "string" ? item : item && typeof item === "object" && typeof item.text === "string" ? String(item.text) : "");
				if (line) return line.slice(0, 60);
			}
			if (parsed && typeof parsed === "object" && typeof parsed.currentTitle === "string") {
				const line = firstNonEmptyLine(String(parsed.currentTitle));
				if (line) return line.slice(0, 60);
			}
		} catch {}
		return "Chat";
	}
	return (firstNonEmptyLine(raw) || "Chat").slice(0, 60);
}
function buildCompactDigest(messages) {
	const lines = [];
	for (const msg of messages.slice(-16)) {
		if (msg.role !== "user" && msg.role !== "assistant") continue;
		const text = extractTextFromContent(msg.content).trim();
		if (!text) continue;
		const prefix = msg.role === "user" ? "User" : "Assistant";
		lines.push(`${prefix}: ${text.slice(0, 600)}`);
	}
	return lines.length > 0 ? `Conversation summary:\n${lines.join("\n")}` : "Conversation summary: (empty)";
}
function rawTurnBlocks(content) {
	if (typeof content === "string") return content === "" ? [] : [{
		type: "text",
		text: content
	}];
	if (!Array.isArray(content)) return [];
	const out = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const obj = block;
		if (obj.type === "text" && typeof obj.text === "string" && obj.text !== "") out.push({
			type: "text",
			text: obj.text
		});
		else if (obj.type === "tool-call") {
			const name = typeof obj.name === "string" && obj.name !== "" ? obj.name : "tool";
			let note = `[tool: ${name}]`;
			if (typeof obj.arguments === "string") try {
				const args = JSON.parse(obj.arguments);
				if (args && typeof args === "object") {
					const value = Object.values(args).find((entry) => typeof entry === "string" && entry.trim() !== "");
					if (typeof value === "string") note = `[tool: ${name}(${value.replace(/\s+/g, " ").trim().slice(0, 100)})]`;
				}
			} catch {}
			out.push({
				type: "text",
				text: note
			});
		} else if (obj.type === "image") {
			const attachment = obj.attachment;
			out.push({
				type: "image",
				block: attachment && typeof attachment === "object" ? block : void 0
			});
		}
	}
	return out;
}
function selectLatestUserTurn(messages) {
	const pick = (matches) => {
		for (let i = messages.length - 1; i >= 0; i--) {
			const message = messages[i];
			if (!message || !matches(message)) continue;
			const raw = rawTurnBlocks(message.content);
			if (raw.some((part) => part.type === "image" || part.text.trim() !== "")) return {
				index: i,
				raw
			};
		}
	};
	return pick(isHumanUserMessage) ?? pick((message) => message.role === "user");
}
function assistantAnsweredMessages(messages) {
	const lookup = /* @__PURE__ */ new WeakMap();
	let seen = false;
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message && typeof message === "object") lookup.set(message, seen);
		if (message?.role === "assistant") seen = true;
	}
	return lookup;
}
const OFFLOADED_IMAGE_EXTENSIONS = /* @__PURE__ */ new Map([
	["image/png", ".png"],
	["image/jpeg", ".jpg"],
	["image/webp", ".webp"],
	["image/gif", ".gif"]
]);
function offloadedImageMeta(attachment) {
	const width = attachment.width;
	const height = attachment.height;
	const sized = typeof width === "number" && Number.isFinite(width) && width > 0 && typeof height === "number" && Number.isFinite(height) && height > 0;
	const mediaType = typeof attachment.mediaType === "string" ? attachment.mediaType : void 0;
	if (!sized || mediaType === void 0) return {
		detail: "",
		...mediaType ? { mediaType } : {}
	};
	return {
		detail: ` (${width}x${height}px, ${mediaType})`,
		mediaType
	};
}
function formatOffloadedImageBlock(block, deliveredEarlier, readonlyPath) {
	const attachment = block.attachment;
	const id = String(attachment.attachmentId ?? "unknown");
	const identity = typeof attachment.name === "string" && attachment.name !== "" ? `${JSON.stringify(attachment.name)} (${id})` : id;
	const { detail, mediaType } = offloadedImageMeta(attachment);
	const path = typeof readonlyPath === "string" && readonlyPath !== "" ? readonlyPath : void 0;
	let access = " No readable copy of it is available here, so ask the user to attach the image again if it is needed.";
	if (path !== void 0) {
		const extension = mediaType === void 0 ? void 0 : OFFLOADED_IMAGE_EXTENSIONS.get(mediaType);
		const copy = extension !== void 0 ? ` Copy it to a writable path ending in ${extension} before editing.` : " Copy it to a writable path before editing.";
		access = ` A normalized copy (read-only; it may have been resized or re-encoded, so its dimensions, format, and byte size may differ from the source) is saved at ${JSON.stringify(path)}${detail}.${copy} To inspect it again, read that copy with your file or image reading tools.`;
	}
	return deliveredEarlier ? `[Image ${identity} was delivered to you as an image on its original turn of this conversation — anything you already observed or answered from it was really seen and stays valid. It was later removed from the replayed history to save context, so it is not visible in this request.${access}]` : `[Image ${identity} is not included in this request: it was removed to fit request image limits.${access}]`;
}
function imageTextWithPath(text, readonlyPath) {
	return readonlyPath ? `${text} (file: ${readonlyPath})` : text;
}
async function resolveImageBlock(block, context, deliveredEarlier) {
	if (!block || !block.attachment) return {
		type: "text",
		text: "[image unavailable]"
	};
	const ref = block.attachment;
	let readonlyPath;
	try {
		readonlyPath = context.resolveImagePath?.(ref);
	} catch {}
	if (block.offloaded === true) return {
		type: "text",
		text: formatOffloadedImageBlock(block, deliveredEarlier, readonlyPath)
	};
	if (!context.supportsImages || !context.readImage) return {
		type: "text",
		text: imageTextWithPath(textOnlyImageText(ref), readonlyPath)
	};
	try {
		const stored = await context.readImage(ref, context.signal);
		return {
			type: "image",
			mediaType: stored.mediaType || ref.mediaType || "image/png",
			base64: Buffer.from(stored.data).toString("base64")
		};
	} catch (error) {
		if (context.signal?.aborted) throw error;
		return {
			type: "text",
			text: imageTextWithPath(textOnlyImageText(ref), readonlyPath)
		};
	}
}
function truncateUtf8Bytes(text, maxBytes) {
	if (maxBytes <= 0) return "";
	if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
	let out = "";
	let used = 0;
	for (const char of text) {
		const size = Buffer.byteLength(char, "utf8");
		if (used + size > maxBytes) break;
		out += char;
		used += size;
	}
	return out;
}
async function resolveRawBlocks(raw, context, deliveredEarlier, textByteLimit = Number.POSITIVE_INFINITY) {
	let remaining = textByteLimit;
	const blocks = [];
	for (const part of raw) if (part.type === "text") {
		const text = remaining === Number.POSITIVE_INFINITY ? part.text : truncateUtf8Bytes(part.text, remaining);
		if (remaining !== Number.POSITIVE_INFINITY) remaining = Math.max(0, remaining - Buffer.byteLength(text, "utf8"));
		if (text !== "") blocks.push({
			type: "text",
			text
		});
	} else blocks.push(await resolveImageBlock(part.block, context, deliveredEarlier));
	return mergeDriverTextBlocks(blocks);
}
function withMessagePrefix(blocks, prefix) {
	if (blocks.length === 0) return [];
	const first = blocks[0];
	if (first.type === "text") return [{
		type: "text",
		text: `${prefix} ${first.text}`
	}, ...blocks.slice(1)];
	return [{
		type: "text",
		text: prefix
	}, ...blocks];
}
function entryTextBytes(blocks) {
	return blocks.reduce((sum, block) => sum + (block.type === "text" ? Buffer.byteLength(block.text, "utf8") : 0), 0);
}
async function buildReplayBlocks(history, context, repliedMessages) {
	const picked = [];
	let usedBytes = 0;
	let conversationCount = 0;
	for (let i = history.length - 1; i >= 0; i--) {
		if (conversationCount >= REPLAY_MAX_MESSAGES) break;
		const message = history[i];
		if (!message) continue;
		const raw = rawTurnBlocks(message.content);
		if (raw.length === 0) continue;
		const prefix = message.role === "assistant" ? "Assistant:" : message.role === "tool" ? "Tool result:" : "User:";
		const blocks = withMessagePrefix(await resolveRawBlocks(raw, context, repliedMessages.get(message) === true, REPLAY_MAX_LINE_BYTES), prefix);
		if (blocks.length === 0) continue;
		const entry = mergeDriverTextBlocks(blocks);
		const entryBytes = entryTextBytes(entry);
		if (usedBytes + entryBytes > REPLAY_MAX_TEXT_BYTES) break;
		picked.unshift(entry);
		usedBytes += entryBytes;
		conversationCount += 1;
	}
	if (picked.length === 0) return void 0;
	return [
		{
			type: "text",
			text: "[Previous conversation context]\nThe conversation so far (oldest first):"
		},
		...picked.flat(),
		{
			type: "text",
			text: "[End previous context]"
		}
	];
}
async function buildTurnBlocks(messages, current, fresh, context) {
	if (!current) return [];
	const repliedMessages = assistantAnsweredMessages(messages);
	const blocks = [];
	if (fresh && current.index > 0) {
		const replay = await buildReplayBlocks(messages.slice(0, current.index).filter((message) => isHumanUserMessage(message) || message.role === "assistant" || message.role === "tool"), context, repliedMessages);
		if (replay) blocks.push(...replay);
	}
	const currentMessage = messages[current.index];
	blocks.push(...await resolveRawBlocks(current.raw, context, currentMessage !== void 0 && repliedMessages.get(currentMessage) === true));
	return mergeDriverTextBlocks(blocks);
}
function stagePendingContext(entry, message) {
	const text = extractTextFromContent(message.content).trim();
	if (!text) return;
	const source = sourceOf(message);
	const kind = source?.kind;
	const id = messageIdOf(message);
	if (source?.form === "snapshot" || kind === "time-context" || kind === "runtime-context" || kind === "context-snapshot") {
		const key = kind ?? "snapshot";
		entry.pendingContext = entry.pendingContext.filter((item) => item.key !== key);
		entry.pendingContext.push({
			...id ? { id } : {},
			key,
			...kind ? { kind } : {},
			text
		});
		return;
	}
	if (id && entry.pendingContext.some((item) => item.id === id)) return;
	entry.pendingContext.push({
		...id ? { id } : {},
		...kind ? { kind } : {},
		text
	});
}
async function resolveMessageBlocks(message, context, repliedMessages) {
	const raw = rawTurnBlocks(message.content);
	if (raw.length === 0) return [];
	return await resolveRawBlocks(raw, context, repliedMessages.get(message) === true);
}
function toolResultText(message) {
	return extractTextFromContent(message.content).trim();
}
function inputModalitiesFor(model, models, supportsImages) {
	if (supportsImages === false) return ["text"];
	if (model?.inputModalities?.length) return [...model.inputModalities];
	if (!model) {
		const declared = models.filter((entry) => entry.inputModalities?.length);
		if (declared.length > 0 && declared.every((entry) => !entry.inputModalities?.includes("image"))) return ["text"];
	}
	return ["text", "image"];
}
function textChunks(text) {
	return [
		{
			type: "block-start",
			index: 0,
			blockType: "text"
		},
		{
			type: "text-delta",
			index: 0,
			text
		},
		{
			type: "block-end",
			index: 0,
			block: {
				type: "text",
				text
			}
		},
		{
			type: "finish",
			reason: { kind: "stop" }
		}
	];
}
function autoPickPermissionOption(mode, event) {
	if (mode === "read-only" && event.changes) return event.options.find((o) => o.kind === "reject_once" || o.kind === "reject_always")?.optionId ?? null;
	return event.options.find((o) => o.kind === "allow_once" || o.kind === "allow_always")?.optionId ?? null;
}
var LocalKernelAdapter = class extends LlmAdapter {
	deps;
	liveSessions = /* @__PURE__ */ new Map();
	imageCapabilities = /* @__PURE__ */ new Map();
	disposed = false;
	constructor(deps) {
		super();
		this.deps = deps;
	}
	providerInfo(provider) {
		const id = kernelIdFromProvider(provider);
		return {
			id: provider,
			name: id ? KERNEL_META[id].name : provider
		};
	}
	providerRetryPolicy(_provider) {
		return LOCAL_RETRY_POLICY;
	}
	async listModels(provider) {
		const kernelId = kernelIdFromProvider(provider);
		if (!kernelId) return [];
		const discovered = this.deps.getModels(kernelId);
		const supportsImages = this.imageCapabilities.get(kernelId);
		const entries = [{
			provider,
			id: DEFAULT_MODEL_ID,
			name: `${KERNEL_META[kernelId].shortName} Default`,
			description: `Use ${KERNEL_META[kernelId].name}'s default configured model`,
			inputModalities: inputModalitiesFor(void 0, discovered, supportsImages)
		}];
		for (const model of discovered) {
			if (model.id === "default") continue;
			entries.push({
				provider,
				id: model.id,
				name: model.name,
				...model.description ? { description: model.description } : {},
				inputModalities: inputModalitiesFor(model, discovered, supportsImages)
			});
		}
		return entries;
	}
	async resolveModel(provider, model, signal) {
		signal?.throwIfAborted();
		const kernelId = kernelIdFromProvider(provider);
		if (!kernelId) throw new LlmError(`Unknown local kernel provider: ${provider}`, "NO_ADAPTER");
		let models = this.deps.getModels(kernelId);
		let matched = models.find((entry) => entry.id === model);
		if (model !== "default" && !matched && models.length === 0) {
			models = await this.deps.probeModels(kernelId, signal).catch(() => []);
			matched = models.find((entry) => entry.id === model);
		}
		const efforts = matched?.reasoningEfforts?.map((e) => ({
			id: e.id,
			name: e.name,
			...e.description ? { description: e.description } : {}
		}));
		const validDefaultEffort = matched?.defaultReasoningEffort && efforts?.some((e) => e.id === matched.defaultReasoningEffort) ? matched.defaultReasoningEffort : void 0;
		return {
			provider,
			id: model,
			name: model === "default" ? `${KERNEL_META[kernelId].shortName} Default` : matched?.name ?? model,
			...matched?.description ? { description: matched.description } : {},
			inputModalities: inputModalitiesFor(matched, models, this.imageCapabilities.get(kernelId)),
			context: { contextWindow: matched?.contextWindow ?? DEFAULT_CONTEXT_WINDOW },
			...efforts && efforts.length > 0 ? { reasoning: {
				efforts,
				...validDefaultEffort ? { defaultEffort: validDefaultEffort } : {}
			} } : {}
		};
	}
	updateRecord(entry, patch) {
		if (!this.deps.sessionStore || entry.sessionId.startsWith("ephemeral-")) return;
		try {
			entry.record = this.deps.sessionStore.patch(entry.sessionId, entry.kernelId, patch);
		} catch {}
	}
	currentMcpToolSignature(sessionId, options) {
		if (this.deps.disableMcpBridge || !this.deps.resolveMcpTools) return void 0;
		const allow = new Set(this.deps.mcpToolAllowlist ?? DEFAULT_MCP_TOOLS);
		if (allow.size === 0) return "";
		return (this.deps.resolveMcpTools(sessionId, options) ?? []).filter((tool) => allow.has(tool.name)).map((tool) => tool.name).sort().join("\0");
	}
	async prepareMcp(sessionId, options, getEntry) {
		if (this.deps.disableMcpBridge || !this.deps.resolveMcpTools || !this.deps.resolveMcpBridgePath) return {};
		const allow = new Set(this.deps.mcpToolAllowlist ?? DEFAULT_MCP_TOOLS);
		if (allow.size === 0) return {};
		const listTools = () => (this.deps.resolveMcpTools?.(sessionId, options) ?? []).filter((tool) => allow.has(tool.name));
		const initial = listTools();
		if (initial.length === 0) return {};
		const server = new LoopbackMcp({
			tools: listTools,
			onCall: (request) => this.handleMcpCall(getEntry(), request)
		});
		await server.listen();
		return {
			server,
			config: {
				name: MCP_SERVER_NAME,
				url: server.url,
				token: server.token,
				bridgePath: this.deps.resolveMcpBridgePath()
			},
			signature: initial.map((tool) => tool.name).sort().join("\0")
		};
	}
	handleMcpCall(entry, request) {
		const turn = entry.turn;
		if (!turn || turn.finished || entry.state === "idle") return Promise.resolve({
			content: [{
				type: "text",
				text: "The local kernel is not waiting for a tool call."
			}],
			isError: true
		});
		const dshCallId = `tk-${randomUUID()}`;
		return new Promise((resolve) => {
			const pending = {
				dshCallId,
				name: request.name,
				arguments: JSON.stringify(request.arguments ?? {}),
				resolve,
				settled: false
			};
			entry.pendingToolCalls.set(dshCallId, pending);
			const cancel = () => {
				if (!entry.pendingToolCalls.delete(dshCallId)) return;
				pending.settled = true;
				resolve({
					content: [{
						type: "text",
						text: "Tool call was cancelled."
					}],
					isError: true
				});
			};
			if (request.signal.aborted) {
				cancel();
				return;
			}
			request.signal.addEventListener("abort", cancel, { once: true });
			turn.queue.push({
				type: "tool-call",
				id: dshCallId,
				name: request.name,
				arguments: pending.arguments
			});
			turn.wake?.();
		});
	}
	settleToolResults(entry, messages) {
		if (entry.pendingToolCalls.size === 0) return { handled: false };
		let handled = false;
		let lastMessageId;
		for (const message of messages) {
			if (message.role !== "tool") continue;
			const callId = message.toolCallId;
			if (typeof callId !== "string") continue;
			const pending = entry.pendingToolCalls.get(callId);
			if (!pending) continue;
			entry.pendingToolCalls.delete(callId);
			pending.settled = true;
			const text = toolResultText(message) || (message.isError === true ? "the tool call failed" : "");
			pending.resolve({
				content: [{
					type: "text",
					text
				}],
				isError: message.isError === true
			});
			handled = true;
			lastMessageId = messageIdOf(message) ?? lastMessageId;
		}
		return {
			handled,
			...lastMessageId ? { lastMessageId } : {}
		};
	}
	findForkSource(sessionId, kernelId, cwd, messages) {
		if (!this.deps.sessionStore) return void 0;
		const explicitParent = sessionId ? this.deps.resolveParentSessionId?.(sessionId) : void 0;
		if (explicitParent) {
			const parent = this.deps.sessionStore.get(explicitParent, kernelId);
			if (parent?.cliSessionId) return parent.cliSessionId;
		}
		const ids = new Set(messages.map(messageIdOf).filter((id) => Boolean(id)));
		if (ids.size === 0) return void 0;
		for (const record of this.deps.sessionStore.all()) {
			if (record.route !== kernelId || !record.cliSessionId || !record.handedId) continue;
			if (record.cwd && record.cwd !== cwd) continue;
			if (ids.has(record.handedId)) return record.cliSessionId;
		}
	}
	failPendingToolCalls(entry, error) {
		for (const pending of entry.pendingToolCalls.values()) {
			if (pending.settled) continue;
			pending.settled = true;
			pending.resolve({
				content: [{
					type: "text",
					text: error.message
				}],
				isError: true
			});
		}
		entry.pendingToolCalls.clear();
	}
	async disposeEntry(entry, error = /* @__PURE__ */ new Error("Local kernel session closed.")) {
		if (entry.idleTimer) {
			clearTimeout(entry.idleTimer);
			entry.idleTimer = void 0;
		}
		this.failPendingToolCalls(entry, error);
		this.cleanupTurnAborts(entry.turn);
		try {
			entry.mcp?.failAll(error);
		} catch {}
		await entry.mcp?.close().catch(() => {});
		if (entry.turn) {
			entry.turn.finished = true;
			entry.turn.wake?.();
		}
		await entry.driverSession.close().catch(() => {});
		if (this.liveSessions.get(entry.sessionKey) === entry) this.liveSessions.delete(entry.sessionKey);
	}
	cleanupTurnAborts(turn) {
		if (!turn) return;
		for (const cleanup of turn.abortCleanups.splice(0)) try {
			cleanup();
		} catch {}
	}
	async *stream(options) {
		if (this.disposed) throw new LlmError("Local kernel adapter is disposed.", "ABORTED");
		const purpose = options.purpose;
		if (purpose === "session-title") {
			for (const chunk of textChunks(extractSessionTitle(options.messages))) yield chunk;
			return;
		}
		if (purpose === "compaction" || purpose === "handoff") {
			for (const chunk of textChunks(buildCompactDigest(options.messages))) yield chunk;
			return;
		}
		if (purpose !== void 0) throw new LlmError(`Local CLI kernels do not support auxiliary request purpose "${purpose}".`, "INVALID_REQUEST");
		const kernelId = kernelIdFromProvider(options.provider);
		if (!kernelId) throw new LlmError(`Unknown local kernel provider: ${options.provider}`, "NO_ADAPTER");
		const detected = await this.deps.discovery.recheckAuth(kernelId, options.signal);
		options.signal?.throwIfAborted();
		if (!detected.installed || !detected.executable) {
			await this.closeKernel(kernelId);
			throw new LlmError(`${KERNEL_META[kernelId].name} CLI is not installed. Choose it from Select kernel in a new conversation to install it automatically.`, "NO_ADAPTER");
		}
		if (detected.auth === "missing") {
			await this.closeKernel(kernelId);
			throw new LlmError(`${KERNEL_META[kernelId].name} 未登录，请在插件设置中重新登录后重试。`, "MISSING_CREDENTIAL");
		}
		if (detected.auth !== "ok") throw new LlmError(`无法确认 ${KERNEL_META[kernelId].name} 的登录状态，请在插件设置中重新检测后重试。`, "DISCOVERY_FAILED");
		const parentSessionId = options.sessionId ? String(options.sessionId) : void 0;
		const sessionId = parentSessionId ?? `ephemeral-${Date.now()}`;
		const cwd = this.deps.resolveCwd(parentSessionId);
		const permissionMode = this.deps.resolvePermissionMode(parentSessionId);
		const approvalPolicy = this.deps.resolveApprovalPolicy(parentSessionId);
		const sessionKey = `${sessionId}\0${kernelId}`;
		const systemPrompt = systemPromptOf(options.messages, options.system);
		const promptHash = promptHashOf(systemPrompt);
		const existing = this.liveSessions.get(sessionKey);
		let entry;
		let turn;
		let startNewTurn = true;
		if (existing && !existing.driverSession.dead && existing.cwd === cwd) {
			if (existing.state === "suspended") {
				const settled = this.settleToolResults(existing, options.messages);
				if (!settled.handled) throw new LlmError(`${KERNEL_META[kernelId].name} is waiting for a tool result.`, "INVALID_REQUEST");
				if (!existing.turn) throw new LlmError(`${KERNEL_META[kernelId].name} lost its suspended turn state.`, "INVALID_REQUEST");
				existing.state = "running";
				entry = existing;
				turn = existing.turn;
				startNewTurn = false;
				if (settled.lastMessageId) this.updateRecord(entry, { handedId: settled.lastMessageId });
			} else if (existing.state === "running") throw new LlmError(`${KERNEL_META[kernelId].name} already has a turn running in this session.`, "INVALID_REQUEST");
			else {
				if (existing.idleTimer) {
					clearTimeout(existing.idleTimer);
					existing.idleTimer = void 0;
				}
				const nextToolsSig = this.currentMcpToolSignature(sessionId, options);
				const promptChanged = existing.systemPrompt !== systemPrompt;
				const toolsChanged = nextToolsSig !== void 0 && nextToolsSig !== (existing.mcpToolsSig ?? "") && (nextToolsSig !== "" || existing.mcp !== void 0);
				if (promptChanged || toolsChanged) await this.disposeEntry(existing);
				else entry = existing;
			}
		} else if (existing) await this.disposeEntry(existing);
		let needsReplay = false;
		let lastSentMessageId;
		if (!entry) {
			const stored = !sessionId.startsWith("ephemeral-") ? this.deps.sessionStore?.get(sessionId, kernelId) : void 0;
			const resumeId = stored?.cliSessionId;
			const forkFromId = resumeId ? void 0 : this.findForkSource(parentSessionId, kernelId, cwd, options.messages);
			let createdEntry;
			const mcpPrep = await this.prepareMcp(sessionId, options, () => {
				if (!createdEntry) throw new Error("MCP tool call arrived before the local kernel session was ready.");
				return createdEntry;
			});
			const driver = driverFor(kernelId);
			try {
				const driverSession = await driver.openSession(detected.executable, {
					cwd,
					...resumeId ? { resumeId } : {},
					...forkFromId ? { forkFromId } : {},
					permissionMode,
					approvalPolicy,
					signal: options.signal ?? new AbortController().signal,
					...systemPrompt ? { systemPrompt } : {},
					systemPromptChanged: Boolean(resumeId && systemPrompt && stored?.promptHash !== promptHash),
					...mcpPrep.config ? { mcp: mcpPrep.config } : {}
				});
				createdEntry = {
					sessionKey,
					sessionId,
					kernelId,
					cwd,
					driverSession,
					record: stored,
					...mcpPrep.server ? { mcp: mcpPrep.server } : {},
					...mcpPrep.signature ? { mcpToolsSig: mcpPrep.signature } : {},
					systemPrompt,
					state: "idle",
					pendingToolCalls: /* @__PURE__ */ new Map(),
					pendingContext: stored?.pendingContext ? [...stored.pendingContext] : []
				};
				this.liveSessions.set(sessionKey, createdEntry);
				entry = createdEntry;
				needsReplay = driverSession.resumed !== true && driverSession.forked !== true;
				const idConfirmed = driverSession.idConfirmed !== false;
				this.updateRecord(entry, {
					route: kernelId,
					cwd,
					...idConfirmed ? { cliSessionId: driverSession.id } : {},
					...needsReplay ? { handedId: void 0 } : stored?.handedId ? { handedId: stored.handedId } : {},
					...systemPrompt !== void 0 ? { promptHash } : {},
					...options.model ? { model: options.model } : {}
				});
			} catch (error) {
				await mcpPrep.server?.close().catch(() => {});
				throw error;
			}
		}
		if (!entry) throw new LlmError(`${KERNEL_META[kernelId].name} session could not be opened.`, "NO_ADAPTER");
		if (typeof entry.driverSession.supportsImages === "boolean") this.imageCapabilities.set(kernelId, entry.driverSession.supportsImages);
		const replyContext = {
			supportsImages: entry.driverSession.supportsImages !== false,
			readImage: this.deps.readImage,
			resolveImagePath: this.deps.resolveImagePath,
			signal: options.signal
		};
		if (startNewTurn) {
			const repliedMessages = assistantAnsweredMessages(options.messages);
			let blocks = [];
			if (needsReplay) {
				const current = selectLatestUserTurn(options.messages);
				blocks = await buildTurnBlocks(options.messages, current, true, replyContext);
				if (current) {
					const currentMessage = options.messages[current.index];
					lastSentMessageId = currentMessage ? messageIdOf(currentMessage) : void 0;
				}
			} else {
				const handedId = entry.record?.handedId;
				const handedIndex = handedId ? options.messages.findIndex((message) => messageIdOf(message) === handedId) : -1;
				if (handedIndex >= 0) {
					let sawUser = false;
					const userBlocks = [];
					for (const message of options.messages.slice(handedIndex + 1)) {
						if (message.role !== "user" || isDshOnlyContext(message)) continue;
						if (isContextOnlyMessage(message)) {
							stagePendingContext(entry, message);
							continue;
						}
						const resolved = await resolveMessageBlocks(message, replyContext, repliedMessages);
						if (resolved.length > 0) {
							userBlocks.push(...resolved);
							sawUser = true;
							lastSentMessageId = messageIdOf(message) ?? lastSentMessageId;
						}
					}
					if (!sawUser) {
						this.updateRecord(entry, {
							pendingContext: entry.pendingContext,
							...options.messages.at(-1) && messageIdOf(options.messages.at(-1)) ? { handedId: messageIdOf(options.messages.at(-1)) } : {}
						});
						this.scheduleIdleClose(entry);
						yield {
							type: "finish",
							reason: { kind: "stop" }
						};
						return;
					}
					const pendingContext = entry.pendingContext;
					entry.pendingContext = [];
					this.updateRecord(entry, { pendingContext: [] });
					if (pendingContext.length > 0) blocks.push({
						type: "text",
						text: pendingContext.map((item) => item.text).join("\n")
					});
					blocks.push(...userBlocks);
					blocks = mergeDriverTextBlocks(blocks);
				} else {
					const current = selectLatestUserTurn(options.messages);
					if (current) {
						const pendingContext = entry.pendingContext;
						entry.pendingContext = [];
						this.updateRecord(entry, { pendingContext: [] });
						if (pendingContext.length > 0) blocks.push({
							type: "text",
							text: pendingContext.map((item) => item.text).join("\n")
						});
						blocks.push(...await resolveRawBlocks(current.raw, replyContext, options.messages[current.index] !== void 0 && repliedMessages.get(options.messages[current.index]) === true));
						blocks = mergeDriverTextBlocks(blocks);
						const currentMessage = options.messages[current.index];
						lastSentMessageId = currentMessage ? messageIdOf(currentMessage) : void 0;
					}
				}
			}
			const controller = new AbortController();
			const activeTurn = {
				queue: [],
				finished: false,
				promise: Promise.resolve(),
				controller,
				abortCleanups: []
			};
			const push = (event) => {
				if (event.type === "models") {
					this.deps.onModelsDiscovered?.(kernelId, event.models);
					return;
				}
				if (event.type === "accepted") {
					this.updateRecord(entry, {
						...lastSentMessageId ? { handedId: lastSentMessageId } : {},
						...promptHash ? { promptHash } : {},
						...options.model ? { model: options.model } : {},
						...options.reasoningEffort ? { effort: String(options.reasoningEffort) } : {}
					});
					return;
				}
				if (event.type === "session-id") {
					this.updateRecord(entry, { cliSessionId: event.id });
					return;
				}
				if (event.type === "context") {
					const previous = entry.record?.context;
					this.updateRecord(entry, { context: {
						...previous ?? {},
						...event.used !== void 0 ? { used: event.used } : {},
						...event.size !== void 0 ? { size: event.size } : {},
						...event.stale !== void 0 ? { stale: event.stale } : {}
					} });
					return;
				}
				if (event.type === "compaction") {
					this.updateRecord(entry, event.status === "completed" ? { compactions: (entry.record?.compactions ?? 0) + 1 } : { context: {
						...entry.record?.context ?? {},
						stale: true
					} });
					return;
				}
				if (event.type === "permission") {
					if (permissionMode === "full-access") {
						event.reply(autoPickPermissionOption("full-access", event));
						return;
					}
					if (permissionMode === "read-only" && event.changes) {
						activeTurn.queue.push({
							type: "activity",
							text: `▸ Blocked in read-only mode: ${event.title}`,
							failed: true
						});
						event.reply(autoPickPermissionOption("read-only", event));
						activeTurn.wake?.();
						return;
					}
					if (this.deps.resolveApprovalPolicy(parentSessionId) === "never") {
						const reject = event.options.find((o) => o.kind === "reject_once" || o.kind === "reject_always");
						activeTurn.queue.push({
							type: "activity",
							text: `▸ Blocked by approval policy (never): ${event.title}`,
							failed: true
						});
						event.reply(reject?.optionId ?? null);
						activeTurn.wake?.();
						return;
					}
					if (this.deps.requestApproval) {
						this.deps.requestApproval({
							sessionId,
							title: event.title,
							detail: event.detail,
							signal: controller.signal
						}).then((outcome) => {
							if (outcome === "allowed-once") {
								const allow = event.options.find((o) => o.kind === "allow_once" || o.kind === "allow_always");
								event.reply(allow?.optionId ?? null);
							} else if (outcome === "rejected") {
								const reject = event.options.find((o) => o.kind === "reject_once" || o.kind === "reject_always");
								const text = this.deps.resolveApprovalPolicy(parentSessionId) === "never" ? `▸ Blocked by approval policy (never): ${event.title}` : `▸ Declined by user: ${event.title}`;
								activeTurn.queue.push({
									type: "activity",
									text,
									failed: true
								});
								event.reply(reject?.optionId ?? null);
								activeTurn.wake?.();
							} else if (outcome === "cancelled") {
								const reject = event.options.find((o) => o.kind === "reject_once" || o.kind === "reject_always");
								activeTurn.queue.push({
									type: "activity",
									text: `▸ Approval cancelled: ${event.title}`,
									failed: true
								});
								event.reply(reject?.optionId ?? null);
								activeTurn.wake?.();
							} else if (outcome === "unavailable") {
								const reject = event.options.find((o) => o.kind === "reject_once" || o.kind === "reject_always");
								activeTurn.queue.push({
									type: "activity",
									text: `▸ Approval service unavailable: ${event.title}`,
									failed: true
								});
								event.reply(reject?.optionId ?? null);
								activeTurn.wake?.();
							} else {
								event.reply(autoPickPermissionOption(permissionMode, event));
								activeTurn.wake?.();
							}
						}).catch((error) => {
							const reject = event.options.find((o) => o.kind === "reject_once" || o.kind === "reject_always");
							const message = error instanceof Error ? error.message : String(error);
							activeTurn.queue.push({
								type: "activity",
								text: `▸ Approval request failed: ${event.title}: ${message}`,
								failed: true
							});
							event.reply(reject?.optionId ?? null);
							activeTurn.wake?.();
						});
						return;
					}
					event.reply(autoPickPermissionOption(permissionMode, event));
					activeTurn.wake?.();
					return;
				}
				activeTurn.queue.push(event);
				activeTurn.wake?.();
			};
			const onAbort = () => {
				if (!controller.signal.aborted) controller.abort(options.signal?.reason);
				entry.driverSession.cancel();
				this.failPendingToolCalls(entry, /* @__PURE__ */ new Error("Turn cancelled."));
				activeTurn.wake?.();
				if (entry.state === "suspended") this.disposeEntry(entry, /* @__PURE__ */ new Error("Turn cancelled."));
			};
			if (options.signal?.aborted) onAbort();
			else if (options.signal) {
				options.signal.addEventListener("abort", onAbort, { once: true });
				activeTurn.abortCleanups.push(() => options.signal?.removeEventListener("abort", onAbort));
			}
			entry.turn = activeTurn;
			entry.state = "running";
			turn = activeTurn;
			activeTurn.promise = entry.driverSession.runTurn({
				blocks,
				systemPrompt,
				model: options.model,
				reasoningEffort: options.reasoningEffort ? String(options.reasoningEffort) : void 0,
				cwd,
				permissionMode,
				approvalPolicy,
				signal: controller.signal
			}, push).catch((error) => {
				activeTurn.error = error instanceof Error ? error : new Error(String(error));
				this.failPendingToolCalls(entry, activeTurn.error);
			}).finally(() => {
				activeTurn.finished = true;
				activeTurn.wake?.();
			});
		} else {
			if (!entry.turn) throw new LlmError(`${KERNEL_META[kernelId].name} has no active suspended turn.`, "INVALID_REQUEST");
			const activeTurn = entry.turn;
			const onAbort = () => {
				if (!activeTurn.controller.signal.aborted) activeTurn.controller.abort(options.signal?.reason);
				entry.driverSession.cancel();
				this.failPendingToolCalls(entry, /* @__PURE__ */ new Error("Turn cancelled."));
				activeTurn.wake?.();
				if (entry.state === "suspended") this.disposeEntry(entry, /* @__PURE__ */ new Error("Turn cancelled."));
			};
			if (options.signal?.aborted) onAbort();
			else if (options.signal) {
				options.signal.addEventListener("abort", onAbort, { once: true });
				activeTurn.abortCleanups.push(() => options.signal?.removeEventListener("abort", onAbort));
			}
		}
		if (!turn) throw new LlmError(`${KERNEL_META[kernelId].name} has no active turn.`, "INVALID_REQUEST");
		const activeTurn = turn;
		let blockIndex = 0;
		let textIdx = -1;
		let textBuf = "";
		let thinkIdx = -1;
		let thinkBuf = "";
		let emittedFinish = false;
		let suspended = false;
		const closeText = () => {
			if (textIdx === -1) return void 0;
			const chunk = {
				type: "block-end",
				index: textIdx,
				block: {
					type: "text",
					text: textBuf
				}
			};
			textIdx = -1;
			textBuf = "";
			return chunk;
		};
		const closeThink = () => {
			if (thinkIdx === -1) return void 0;
			const chunk = {
				type: "block-end",
				index: thinkIdx,
				block: {
					type: "reasoning",
					text: thinkBuf
				}
			};
			thinkIdx = -1;
			thinkBuf = "";
			return chunk;
		};
		try {
			while (true) {
				if (activeTurn.controller.signal.aborted) {
					const closedThink = closeThink();
					if (closedThink) yield closedThink;
					const closedText = closeText();
					if (closedText) yield closedText;
					emittedFinish = true;
					yield {
						type: "finish",
						reason: {
							kind: "aborted",
							failure: {
								code: "ABORTED",
								message: "Turn cancelled."
							}
						}
					};
					return;
				}
				if (activeTurn.queue.length === 0) {
					if (activeTurn.finished) break;
					await new Promise((resolve) => {
						activeTurn.wake = resolve;
					});
					activeTurn.wake = void 0;
					continue;
				}
				const event = activeTurn.queue.shift();
				if (event.type === "text") {
					const closedThink = closeThink();
					if (closedThink) yield closedThink;
					if (textIdx === -1) {
						textIdx = blockIndex++;
						yield {
							type: "block-start",
							index: textIdx,
							blockType: "text"
						};
					}
					textBuf += event.text;
					yield {
						type: "text-delta",
						index: textIdx,
						text: event.text
					};
				} else if (event.type === "thought" || event.type === "activity") {
					const closedText = closeText();
					if (closedText) yield closedText;
					const line = event.type === "activity" ? `${thinkBuf === "" || thinkBuf.endsWith("\n") ? "" : "\n"}${event.text}\n` : event.text;
					if (thinkIdx === -1) {
						thinkIdx = blockIndex++;
						yield {
							type: "block-start",
							index: thinkIdx,
							blockType: "reasoning"
						};
					}
					thinkBuf += line;
					yield {
						type: "reasoning-delta",
						index: thinkIdx,
						text: line
					};
				} else if (event.type === "usage") yield {
					type: "usage",
					usage: event.usage
				};
				else if (event.type === "tool-call") {
					const toolEvents = [event];
					await new Promise((resolve) => setTimeout(resolve, 10));
					for (let i = 0; i < activeTurn.queue.length;) {
						const next = activeTurn.queue[i];
						if (next?.type === "tool-call") {
							toolEvents.push(next);
							activeTurn.queue.splice(i, 1);
						} else i += 1;
					}
					const closedThink = closeThink();
					if (closedThink) yield closedThink;
					const closedText = closeText();
					if (closedText) yield closedText;
					for (const toolEvent of toolEvents) {
						const index = blockIndex++;
						const id = toolEvent.id;
						yield {
							type: "block-start",
							index,
							blockType: "tool-call"
						};
						yield {
							type: "tool-call-delta",
							index,
							id,
							name: toolEvent.name,
							argumentsDelta: toolEvent.arguments
						};
						yield {
							type: "block-end",
							index,
							block: {
								type: "tool-call",
								id,
								name: toolEvent.name,
								arguments: toolEvent.arguments
							}
						};
					}
					entry.state = "suspended";
					suspended = true;
					emittedFinish = true;
					yield {
						type: "finish",
						reason: { kind: "tool-calls" }
					};
					return;
				} else if (event.type === "error") {
					const closedThink = closeThink();
					if (closedThink) yield closedThink;
					const closedText = closeText();
					if (closedText) yield closedText;
					emittedFinish = true;
					yield {
						type: "finish",
						reason: {
							kind: "error",
							failure: {
								code: event.code ?? "LOCAL_AGENT_ERROR",
								message: event.message
							}
						}
					};
					return;
				} else if (event.type === "done") {
					const closedThink = closeThink();
					if (closedThink) yield closedThink;
					const closedText = closeText();
					if (closedText) yield closedText;
					emittedFinish = true;
					if (event.stopReason === "max-tokens") yield {
						type: "finish",
						reason: { kind: "max-tokens" }
					};
					else if (event.stopReason === "cancelled") yield {
						type: "finish",
						reason: {
							kind: "aborted",
							failure: {
								code: "ABORTED",
								message: "Turn cancelled."
							}
						}
					};
					else yield {
						type: "finish",
						reason: { kind: "stop" }
					};
					return;
				}
			}
			if (!emittedFinish) {
				const closedThink = closeThink();
				if (closedThink) yield closedThink;
				const closedText = closeText();
				if (closedText) yield closedText;
				if (activeTurn.error) yield {
					type: "finish",
					reason: {
						kind: "error",
						failure: {
							code: "LOCAL_AGENT_ERROR",
							message: activeTurn.error.message
						}
					}
				};
				else yield {
					type: "finish",
					reason: { kind: "stop" }
				};
			}
		} finally {
			if (!suspended) {
				this.cleanupTurnAborts(activeTurn);
				if (!emittedFinish && !activeTurn.finished) {
					if (!activeTurn.controller.signal.aborted) activeTurn.controller.abort(/* @__PURE__ */ new Error("Stream closed early."));
					entry.driverSession.cancel();
				}
				if (!await Promise.race([activeTurn.promise.then(() => true, () => true), new Promise((resolve) => setTimeout(resolve, 3e3, false))])) await this.disposeEntry(entry);
				else if (entry.turn === activeTurn) {
					entry.turn = void 0;
					entry.state = "idle";
					if (entry.driverSession.dead) await this.disposeEntry(entry);
					else this.scheduleIdleClose(entry);
				}
			}
		}
	}
	async closeSession(sessionId) {
		const prefix = `${sessionId}\0`;
		const toClose = [];
		for (const [key, entry] of this.liveSessions) if (key.startsWith(prefix)) toClose.push(entry);
		await Promise.all(toClose.map((entry) => this.disposeEntry(entry)));
	}
	async closeKernel(kernelId) {
		this.imageCapabilities.delete(kernelId);
		const toClose = [];
		for (const [, entry] of this.liveSessions) if (entry.kernelId === kernelId) toClose.push(entry);
		await Promise.all(toClose.map((entry) => this.disposeEntry(entry)));
	}
	async dispose() {
		this.disposed = true;
		this.imageCapabilities.clear();
		const all = [...this.liveSessions.values()];
		await Promise.all(all.map((entry) => this.disposeEntry(entry)));
	}
	scheduleIdleClose(entry) {
		if (entry.idleTimer) clearTimeout(entry.idleTimer);
		const timeout = entry.kernelId === "agy" ? 72e4 : IDLE_CLOSE_MS;
		entry.idleTimer = setTimeout(() => {
			if (this.liveSessions.get(entry.sessionKey) === entry && entry.state === "idle" && !entry.turn) this.disposeEntry(entry);
		}, timeout);
		entry.idleTimer.unref?.();
	}
};
function defaultCwd() {
	return process.cwd();
}
// src/host/utils/browser.ts
/** Pick the platform opener without going through a shell. */
function browserOpenCommand(url, platform = process.platform) {
	if (platform === "win32") return {
		file: "explorer.exe",
		args: [url]
	};
	if (platform === "darwin") return {
		file: "open",
		args: [url]
	};
	return {
		file: "xdg-open",
		args: [url]
	};
}
/** Open an HTTPS URL in the user's default browser; failures keep the UI's manual link as fallback. */
function openUrlInBrowser(url) {
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== "https:" || parsed.username || parsed.password) return;
		const { file, args } = browserOpenCommand(parsed.toString());
		const child = spawn(file, [...args], {
			detached: true,
			stdio: "ignore",
			windowsHide: true
		});
		child.once("error", () => {});
		child.unref();
	} catch {}
}
// src/host/utils/proxy.ts
function windowsProxy(output) {
	if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(output)) return {};
	const server = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(output)?.[1].trim();
	if (!server) return {};
	const raw = server.includes("=") ? /(?:^|;)\s*https=([^;]+)/i.exec(server)?.[1] : server;
	if (!raw) return {};
	const url = raw.includes("://") ? raw : `http://${raw}`;
	if (!URL.canParse(url)) return {};
	const address = new URL(url);
	if (!["http:", "https:"].includes(address.protocol) || address.username || address.password) return {};
	const bypass = /ProxyOverride\s+REG_SZ\s+([^\r\n]+)/i.exec(output)?.[1].trim().split(";") ?? [];
	return {
		HTTPS_PROXY: address.origin,
		NO_PROXY: bypass.filter((host) => host !== "<local>").join(",")
	};
}
/** Desktop launches may inherit Windows Internet Settings but no shell proxy variables. */
async function proxyEnv(signal) {
	const { https_proxy, HTTPS_PROXY, http_proxy, HTTP_PROXY, no_proxy, NO_PROXY } = process.env;
	const proxy = https_proxy || HTTPS_PROXY || http_proxy || HTTP_PROXY;
	if (proxy) return {
		HTTPS_PROXY: proxy,
		NO_PROXY: no_proxy ?? NO_PROXY ?? ""
	};
	if (process.platform !== "win32" || !process.env.SystemRoot || process.env.ALL_PROXY || process.env.all_proxy) return {};
	const result = await runBoundedCommand(join(process.env.SystemRoot, "System32", "reg.exe"), ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"], {
		signal,
		timeoutMs: 3e3
	});
	if (result.code !== 0) return {};
	const env = windowsProxy(result.stdout);
	if (env.HTTPS_PROXY) env.NO_PROXY = [
		env.NO_PROXY,
		no_proxy ?? NO_PROXY,
		"localhost,127.0.0.1,::1"
	].filter(Boolean).join(",");
	return env;
}
// src/host/auth/codex-config.ts
function expandHome(path, home) {
	if (path === "~") return home;
	if (path.startsWith("~/") || path.startsWith("~\\")) return join(home, path.slice(2));
	return path;
}
/**
* Resolve the Codex user config path, mirroring the CLI's `CODEX_HOME`
* override and falling back to `~/.codex/config.toml`.
*/
function codexConfigPath(options = {}) {
	const env = options.env ?? process.env;
	const home = options.home ?? homedir();
	const overridden = env.CODEX_HOME?.trim();
	if (overridden) {
		const expanded = expandHome(overridden, home);
		return join(isAbsolute(expanded) ? expanded : resolve(expanded), "config.toml");
	}
	return join(home, ".codex", "config.toml");
}
const ROOT_FORCED_LOGIN_RE = /^\uFEFF?[ \t]*(?:forced_login_method|"forced_login_method"|'forced_login_method')[ \t]*=/;
const TABLE_HEADER_RE = /^[ \t]*\[/;
/**
* Comment out top-level `forced_login_method` assignments while preserving
* comments, newlines, BOM and unrelated tables byte-for-byte.
*/
function commentOutForcedLoginMethod(content) {
	const lines = content.split(/(?<=\n)/);
	let inTable = false;
	let changed = false;
	return {
		content: lines.map((line) => {
			const body = line.replace(/\r?\n$/, "");
			if (TABLE_HEADER_RE.test(body)) {
				inTable = true;
				return line;
			}
			if (inTable || !ROOT_FORCED_LOGIN_RE.test(body)) return line;
			changed = true;
			const bom = body.startsWith("﻿") ? "﻿" : "";
			const rest = body.slice(bom.length);
			const indent = /^[ \t]*/.exec(rest)?.[0] ?? "";
			return `${bom}${indent}# ${rest.slice(indent.length)}${line.slice(body.length)}`;
		}).join(""),
		changed
	};
}
/**
* Remove the local ChatGPT login restriction by commenting out the top-level
* `forced_login_method` key in the user's Codex `config.toml`.
*/
function allowCodexChatGptLogin(options = {}) {
	const path = options.path ?? codexConfigPath(options);
	if (!existsSync(path)) return {
		path,
		changed: false
	};
	const { content, changed } = commentOutForcedLoginMethod(readFileSync(path, "utf8"));
	if (!changed) return {
		path,
		changed: false
	};
	writeFileSync(path, content, "utf8");
	return {
		path,
		changed: true
	};
}
// src/host/auth/index.ts
function loginFailure(output) {
	const message = stripVTControlCharacters(output);
	if (/ChatGPT login is disabled/i.test(message)) return "auth-chatgpt-disabled";
	if (/certificate|invalid peer|tls handshake/i.test(message)) return "auth-tls";
	if (/device code request failed with status 403\b/i.test(message)) return "auth-device-blocked";
	if (/\b(?:403|forbidden|unauthorized|401)\b|device.*disabled/i.test(message)) return "auth-denied";
	if (/\b429\b|too many requests/i.test(message)) return "auth-limit";
	if (/timed? out|dns|connect|proxy|network|sending request|fetch failed|ECONN|ENOTFOUND/i.test(message)) return "auth-network";
	if (/config\.toml|configuration|invalid config/i.test(message)) return "auth-config";
	return "auth-failed";
}
const LOGIN_TIMEOUT_MS = 9e5;
const CODEX_DEVICE_URL = "https://auth.openai.com/codex/device";
const SIGN_IN_HOSTS = {
	claude: [
		"claude.ai",
		"claude.com",
		"console.anthropic.com",
		"platform.claude.com"
	],
	agy: ["accounts.google.com", "antigravity.google"]
};
function parseCodexDeviceChallenge(output) {
	const text = stripVTControlCharacters(output);
	const urlMatch = /Open this link in your browser[^\n]*\n[ \t]+(\S+)[ \t]*\r?\n/.exec(text) ?? /(https:\/\/auth\.openai\.com\/codex\/device)\b/.exec(text);
	const codeMatch = /Enter this one-time code[^\n]*\n[ \t]+(\S+)[ \t]*\r?\n/.exec(text) ?? /\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/.exec(text);
	if (!urlMatch?.[1] || !codeMatch?.[1]) return void 0;
	const url = urlMatch[1].trim();
	const code = codeMatch[1].trim();
	if (url !== CODEX_DEVICE_URL || !/^[A-Z0-9-]{4,128}$/i.test(code)) return null;
	return {
		url,
		code
	};
}
function makeLinkChallengeParser(allowedHosts) {
	return (output) => {
		const text = stripVTControlCharacters(output);
		const match = /(https?:\/\/[^\s"'<>]+)[ \t]*\r?\n/.exec(text);
		if (!match?.[1]) return void 0;
		const rawUrl = match[1].trim();
		if (!rawUrl.startsWith("https://")) return null;
		try {
			const parsed = new URL(rawUrl);
			if (parsed.username || parsed.password) return null;
			if (!allowedHosts.includes(parsed.hostname.toLowerCase())) return null;
			return { url: rawUrl };
		} catch {
			return null;
		}
	};
}
const FLOWS = {
	codex: {
		method: "device-code",
		args: ["login", "--device-auth"],
		stdinMode: "ignore",
		parseChallenge: parseCodexDeviceChallenge,
		autoOpenBrowser: true
	},
	claude: {
		method: "paste-code",
		args: ["auth", "login"],
		stdinMode: "pipe",
		parseChallenge: makeLinkChallengeParser(SIGN_IN_HOSTS.claude)
	},
	agy: {
		method: "paste-code",
		args: ["login", "--no-browser"],
		stdinMode: "pipe",
		parseChallenge: makeLinkChallengeParser(SIGN_IN_HOSTS.agy),
		autoOpenBrowser: true
	}
};
const CODEX_KEY_FLOW = {
	method: "api-key",
	args: ["login", "--with-api-key"],
	stdinMode: "pipe",
	parseChallenge: () => void 0
};
function isUnfinished(job) {
	return job?.state === "starting" || job?.state === "waiting" || job?.state === "submitting";
}
function toView(job) {
	return {
		kernelId: job.kernelId,
		loginId: job.id,
		method: job.method,
		state: job.state,
		...job.challenge?.url ? { url: job.challenge.url } : {},
		...job.challenge?.code ? { code: job.challenge.code } : {},
		...job.state === "waiting" ? { acceptsCode: job.method !== "device-code" } : {},
		...job.error ? { error: job.error } : {}
	};
}
function validateSubmittedCode(raw) {
	const code = typeof raw === "string" ? raw.trim() : "";
	if (code.length === 0 || code.length >= 4096 || !/^[\x20-\x7E]+$/.test(code)) throw new Error("Authorization code must be a single printable ASCII line under 4 KB.");
	return code;
}
var KernelAuthManager = class {
	options;
	jobs = /* @__PURE__ */ new Map();
	starting = /* @__PURE__ */ new Map();
	lifetime = new AbortController();
	disposed = false;
	constructor(options) {
		this.options = options;
	}
	status(kernelId) {
		const job = this.jobs.get(kernelId);
		if (job) return toView(job);
		return {
			kernelId,
			method: FLOWS[kernelId].method,
			state: "idle"
		};
	}
	async start(kernelId, opts = {}) {
		if (this.disposed) throw new Error("Auth manager is disposed.");
		const pending = this.starting.get(kernelId);
		if (pending) return pending;
		const start = this.begin(kernelId, opts).finally(() => this.starting.delete(kernelId));
		this.starting.set(kernelId, start);
		return start;
	}
	/**
	* Remove the local Codex ChatGPT login restriction and start a fresh
	* device-code sign-in flow.
	*/
	async allowChatGptLogin(kernelId) {
		if (kernelId !== "codex") throw new Error("Only Codex supports enabling ChatGPT login.");
		if (this.disposed) throw new Error("Auth manager is disposed.");
		const current = this.jobs.get(kernelId);
		if (isUnfinished(current)) return toView(current);
		allowCodexChatGptLogin({ path: this.options.codexConfigPath?.() ?? codexConfigPath() });
		return await this.start("codex");
	}
	async begin(kernelId, opts) {
		const current = this.jobs.get(kernelId);
		if (isUnfinished(current)) return toView(current);
		const signal = this.lifetime.signal;
		const [detected, proxy] = await Promise.all([this.options.discovery.detectOne(kernelId, { signal }), proxyEnv(signal)]);
		signal.throwIfAborted();
		if (!detected.installed || !detected.executable) throw new Error(`${kernelId} CLI is not installed on this host.`);
		if (kernelId === "codex" && detected.auth === "ok") {
			if (!opts.force) throw new Error("Codex is already signed in. Pass force=true to re-authenticate.");
			if ((await runBoundedCommand(detected.executable.file, [...detected.executable.prefixArgs, "logout"], {
				timeoutMs: 1e4,
				maxBytes: 16384,
				signal
			})).code !== 0) throw new Error("Failed to sign out existing Codex session.");
		}
		const flow = kernelId === "codex" && opts.method === "api-key" ? CODEX_KEY_FLOW : FLOWS[kernelId];
		let resolvePrompted;
		const prompted = new Promise((resolve) => {
			resolvePrompted = resolve;
		});
		const job = {
			id: randomUUID(),
			kernelId,
			method: flow.method,
			state: "starting",
			cancelled: false,
			timedOut: false,
			submitted: false,
			prompted,
			resolvePrompted,
			done: Promise.resolve()
		};
		signal.throwIfAborted();
		this.spawnLogin(job, detected.executable, flow, proxy);
		this.jobs.set(kernelId, job);
		await Promise.race([
			job.prompted,
			job.done,
			new Promise((resolve) => setTimeout(resolve, 1500).unref())
		]);
		return toView(job);
	}
	async submit(kernelId, loginId, rawCode) {
		const job = this.jobs.get(kernelId);
		if (!job || job.id !== loginId) throw new Error("Login flow not found or expired.");
		if (job.method === "device-code") throw new Error(`${kernelId} login does not accept a pasted code.`);
		const code = validateSubmittedCode(rawCode);
		if (job.state !== "waiting") return toView(job);
		if (!job.submitted) {
			job.submitted = true;
			job.state = "submitting";
			job.challenge = void 0;
			job.child?.stdin?.end(`${code}\n`);
		}
		await job.done;
		return toView(job);
	}
	async cancel(kernelId, loginId) {
		const job = this.jobs.get(kernelId);
		if (!job || loginId && job.id !== loginId) return this.status(kernelId);
		if (isUnfinished(job)) {
			job.cancelled = true;
			if (job.child) await terminateChild(job.child);
			await job.done;
		}
		return toView(job);
	}
	async logout(kernelId) {
		const active = this.jobs.get(kernelId);
		if (isUnfinished(active)) await this.cancel(kernelId, active.id);
		const executable = await this.options.discovery.resolveExecutable(kernelId);
		if (!executable) return;
		const args = kernelId === "codex" ? ["logout"] : kernelId === "claude" ? ["auth", "logout"] : ["logout"];
		await runBoundedCommand(executable.file, [...executable.prefixArgs, ...args], {
			timeoutMs: 1e4,
			maxBytes: 16384
		});
		this.jobs.delete(kernelId);
		this.options.discovery.invalidate(kernelId);
		await this.options.onAuthChanged?.(kernelId);
	}
	async dispose() {
		this.disposed = true;
		this.lifetime.abort();
		const active = [...this.jobs.values()];
		for (const job of active) {
			job.cancelled = true;
			if (job.timer) clearTimeout(job.timer);
			if (job.child) terminateChild(job.child);
		}
		await Promise.all(active.map((job) => job.done.catch(() => void 0)));
		await Promise.allSettled(this.starting.values());
		this.jobs.clear();
	}
	spawnLogin(job, executable, flow, proxy) {
		const child = spawn(executable.file, [...executable.prefixArgs, ...flow.args], {
			env: withLoopbackNoProxy(envForExecutable(executable.file, proxy)),
			detached: process.platform !== "win32",
			stdio: [
				flow.stdinMode,
				"pipe",
				"pipe"
			],
			windowsHide: true
		});
		job.child = child;
		child.stdin?.on("error", () => {});
		if (flow.method === "api-key") {
			job.state = "waiting";
			job.resolvePrompted();
		}
		const timeoutMs = this.options.loginTimeoutMs ?? LOGIN_TIMEOUT_MS;
		job.timer = setTimeout(() => {
			job.timedOut = true;
			terminateChild(child);
		}, timeoutMs);
		job.timer.unref?.();
		let output = "";
		const onData = (chunk) => {
			output = (output + chunk).slice(-65536);
			if (job.state !== "starting") return;
			const parsed = flow.parseChallenge(output);
			if (parsed === null) {
				job.error = "auth-output-unsupported";
				job.state = "failed";
				terminateChild(child);
				job.resolvePrompted();
			} else if (parsed) {
				job.challenge = parsed;
				job.state = "waiting";
				if (flow.autoOpenBrowser) this.openChallengeUrl(parsed.url);
				job.resolvePrompted();
			}
		};
		child.stdout?.setEncoding("utf8").on("data", onData);
		child.stderr?.setEncoding("utf8").on("data", onData);
		job.done = new Promise((resolve) => {
			child.once("error", () => {
				job.error = "auth-launch";
			});
			child.once("close", async (exitCode) => {
				if (job.timer) {
					clearTimeout(job.timer);
					job.timer = void 0;
				}
				job.child = void 0;
				job.challenge = void 0;
				if (job.cancelled) job.state = "cancelled";
				else if (job.timedOut) job.state = "timed-out";
				else if (exitCode !== 0 || job.error) {
					job.state = "failed";
					job.error ??= job.method === "api-key" ? "auth-key-failed" : loginFailure(output);
				} else {
					job.state = "submitting";
					try {
						this.options.discovery.invalidate(job.kernelId);
						await this.options.onAuthChanged?.(job.kernelId);
						job.state = job.cancelled ? "cancelled" : "completed";
					} catch {
						job.state = "failed";
						job.error = "auth-refresh";
					}
				}
				job.resolvePrompted();
				resolve();
			});
		});
	}
	openChallengeUrl(url) {
		try {
			Promise.resolve((this.options.openBrowser ?? openUrlInBrowser)(url)).catch(() => {});
		} catch {}
	}
};
// src/host/discovery/index.ts
function windowsNativeEntries(kernelId) {
	const arch = process.arch;
	const supported = arch === "arm64" || arch === "x64";
	if (kernelId === "claude") {
		const native = `@anthropic-ai/claude-code-win32-${arch}/claude.exe`;
		return ["@anthropic-ai/claude-code/bin/claude.exe", ...supported ? [`@anthropic-ai/claude-code/node_modules/${native}`, native] : []];
	}
	if (kernelId !== "codex") return [];
	const entries = [];
	if (supported) {
		const triple = `${arch === "arm64" ? "aarch64" : "x86_64"}-pc-windows-msvc`;
		const native = `@openai/codex-win32-${arch}`;
		for (const pkg of [
			`@openai/codex/node_modules/${native}`,
			native,
			"@openai/codex"
		]) entries.push(`${pkg}/vendor/${triple}/bin/codex.exe`, `${pkg}/vendor/${triple}/codex/codex.exe`);
	}
	return entries;
}
const SEARCH_DIR_TTL_MS = 6e4;
const DETECT_TTL_MS = 3e4;
function managedNpmPrefixDir() {
	const base = process.platform === "win32" ? process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local") : homedir();
	return process.platform === "win32" ? join(base, "dsh-third-kernel", "npm") : join(base, ".dsh-third-kernel", "npm");
}
function managedAgyBinDir() {
	if (process.platform === "win32") {
		const localAppData = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
		return join(localAppData, "agy", "bin");
	}
	return join(homedir(), ".local", "bin");
}
function agyPlatformKey(platform = process.platform, arch = process.arch) {
	const mappedArch = {
		x64: "amd64",
		arm64: "arm64"
	}[arch];
	if (!mappedArch) return void 0;
	if (platform === "win32") return mappedArch === "amd64" ? "windows_amd64" : void 0;
	if (platform === "darwin") return `darwin_${mappedArch}`;
	if (platform === "linux") return `linux_${mappedArch}${[
		"libc.musl-x86_64.so.1",
		"libc.musl-aarch64.so.1",
		"ld-musl-x86_64.so.1",
		"ld-musl-aarch64.so.1"
	].some((name) => existsSync(`/lib/${name}`)) ? "_musl" : ""}`;
}
function installSpecFor(id) {
	if (id === "codex") return {
		supported: true,
		kind: "npm",
		label: "npm install @openai/codex"
	};
	if (id === "claude") return {
		supported: true,
		kind: "npm",
		label: "npm install @anthropic-ai/claude-code"
	};
	const key = agyPlatformKey();
	if (!key) return {
		supported: false,
		kind: "agy-release",
		label: "Antigravity CLI",
		reason: `Unsupported platform (${process.platform}/${process.arch})`
	};
	return {
		supported: true,
		kind: "agy-release",
		label: `Antigravity CLI (${key})`
	};
}
function vendorEntry(file, entry) {
	return file.replace(/\\/g, "/").toLowerCase().endsWith(`/node_modules/${entry}`);
}
function npmModules(dir) {
	return basename(dir).toLowerCase() === ".bin" && basename(dirname(dir)).toLowerCase() === "node_modules" ? dirname(dir) : join(dir, "node_modules");
}
function windowsNativeExecutable(dir, kernelId) {
	const modules = npmModules(dir);
	for (const entry of windowsNativeEntries(kernelId)) {
		const candidate = join(modules, entry);
		if (!existsSync(candidate)) continue;
		const real = realpathSync(candidate);
		if (vendorEntry(real, entry) && isExecutableFile(real)) return {
			file: real,
			prefixArgs: [],
			displayPath: real
		};
	}
}
/** Legacy npm shims may only select the official JavaScript entry, never a batch command. */
function resolveWindowsCmdShim(cmdPath, kernelId) {
	if (kernelId === "agy" || basename(cmdPath).toLowerCase() !== `${kernelId}.cmd`) return void 0;
	const entry = kernelId === "codex" ? "@openai/codex/bin/codex.js" : "@anthropic-ai/claude-code/cli.js";
	const dir = dirname(cmdPath);
	const candidates = [join(npmModules(dir), entry)];
	try {
		for (const match of readFileSync(cmdPath, "utf8").matchAll(/"%(?:dp0%|~dp0)[\\/]([^"\r\n]+\.js)"/gi)) {
			const target = resolve(dir, match[1].replace(/\\/g, "/"));
			if (vendorEntry(target, entry)) candidates.push(target);
		}
	} catch {}
	for (const candidate of candidates) {
		if (!existsSync(candidate)) continue;
		const real = realpathSync(candidate);
		if (vendorEntry(real, entry) && isExecutableFile(real)) return {
			file: process.execPath,
			prefixArgs: [real],
			displayPath: cmdPath
		};
	}
}
function isExecutableFile(filePath) {
	try {
		if (!statSync(filePath).isFile()) return false;
		accessSync(filePath, process.platform === "win32" ? constants.F_OK : constants.X_OK);
		return true;
	} catch {
		return false;
	}
}
function resolveCandidateFile(filePath, kernelId) {
	if (!isExecutableFile(filePath)) return void 0;
	if (process.platform === "win32" && filePath.toLowerCase().endsWith(".cmd")) return resolveWindowsCmdShim(filePath, kernelId);
	try {
		const real = realpathSync(filePath);
		if (/\.[cm]?js$/i.test(real)) return {
			file: process.execPath,
			prefixArgs: [real],
			displayPath: filePath
		};
	} catch {}
	return {
		file: filePath,
		prefixArgs: [],
		displayPath: filePath
	};
}
function findWindowsBundledExecutable(kernelId) {
	if (process.platform !== "win32") return void 0;
	const localAppData = process.env.LOCALAPPDATA;
	if (!localAppData) return void 0;
	if (kernelId === "claude") {
		const root = join(localAppData, "Claude-Data");
		if (!existsSync(root)) return void 0;
		try {
			for (const account of readdirSync(root)) {
				const ccDir = join(root, account, "claude-code");
				if (!existsSync(ccDir)) continue;
				const versions = readdirSync(ccDir).sort().reverse();
				for (const ver of versions) {
					const verDir = join(ccDir, ver);
					try {
						for (const sub of readdirSync(verDir)) {
							const exe = join(verDir, sub, "claude.exe");
							if (isExecutableFile(exe)) return {
								file: exe,
								prefixArgs: [],
								displayPath: exe
							};
						}
					} catch {}
				}
			}
		} catch {}
	}
}
function parseVersion(text) {
	return /\d+\.\d+(?:\.\d+)?(?:-[0-9A-Z.-]+)?/i.exec(text)?.[0];
}
const AUTH_STATUS_ARGS = {
	codex: ["login", "status"],
	claude: ["auth", "status"],
	agy: ["login", "--status"]
};
var KernelDiscovery = class {
	options;
	searchDirCache;
	detectCache = /* @__PURE__ */ new Map();
	constructor(options = {}) {
		this.options = options;
	}
	invalidate(kernelId) {
		this.searchDirCache = void 0;
		if (kernelId) this.detectCache.delete(kernelId);
		else this.detectCache.clear();
	}
	async getSearchDirs(forceRefresh = false) {
		if (this.options.searchDirs) return await this.options.searchDirs();
		const cached = this.searchDirCache;
		if (cached && (cached.expiresAt === void 0 || !forceRefresh && Date.now() < cached.expiresAt)) return cached.dirs;
		const dirs = this.collectSearchDirs();
		this.searchDirCache = { dirs };
		try {
			return await dirs;
		} finally {
			if (this.searchDirCache?.dirs === dirs) this.searchDirCache.expiresAt = Date.now() + SEARCH_DIR_TTL_MS;
		}
	}
	async collectSearchDirs() {
		const dirs = [];
		const seen = /* @__PURE__ */ new Set();
		const add = (dir) => {
			if (!dir) return;
			const normalized = process.platform === "win32" ? dir.toLowerCase() : dir;
			if (seen.has(normalized)) return;
			seen.add(normalized);
			dirs.push(dir);
		};
		for (const part of (process.env.PATH ?? "").split(delimiter)) add(part.trim());
		add(managedAgyBinDir());
		const managedNpm = managedNpmPrefixDir();
		add(process.platform === "win32" ? managedNpm : join(managedNpm, "bin"));
		add(join(managedNpm, "node_modules", ".bin"));
		if (this.options.npmPrefix) try {
			const prefix = await this.options.npmPrefix();
			if (prefix && isAbsolute(prefix)) add(process.platform === "win32" ? prefix : join(prefix, "bin"));
		} catch {}
		const home = homedir();
		if (process.platform === "win32") {
			add(dirname(process.execPath));
			if (process.env.APPDATA) add(join(process.env.APPDATA, "npm"));
			if (process.env.LOCALAPPDATA) {
				add(join(process.env.LOCALAPPDATA, "pnpm"));
				add(join(process.env.LOCALAPPDATA, "agy", "bin"));
				add(join(process.env.LOCALAPPDATA, "Programs", "agy"));
			}
			add(join(home, "scoop", "shims"));
			add(join(home, ".local", "bin"));
			add(join(home, ".bun", "bin"));
			add(join(home, ".cargo", "bin"));
		} else {
			add(join(home, ".local", "bin"));
			add(join(home, ".npm-global", "bin"));
			add(join(home, ".bun", "bin"));
			add(join(home, ".cargo", "bin"));
			add("/opt/homebrew/bin");
			add("/usr/local/bin");
			const shell = process.env.SHELL;
			if (shell && existsSync(shell)) {
				const res = await runBoundedCommand(shell, [
					"-l",
					"-c",
					"printf %s \"$PATH\""
				], {
					timeoutMs: 3e3,
					maxBytes: 32768
				});
				if (res.code === 0 && res.stdout) for (const part of res.stdout.split(delimiter)) add(part.trim());
			}
		}
		return dirs;
	}
	async resolveExecutable(kernelId, forceRefresh = false) {
		if (this.options.resolveExecutable) return await this.options.resolveExecutable(kernelId);
		const dirs = await this.getSearchDirs(forceRefresh);
		const cmd = KERNEL_META[kernelId].command;
		for (const dir of dirs) {
			const resolved = process.platform === "win32" ? resolveCandidateFile(join(dir, `${cmd}.exe`), kernelId) ?? windowsNativeExecutable(dir, kernelId) ?? (kernelId === "agy" ? void 0 : resolveCandidateFile(join(dir, `${cmd}.cmd`), kernelId)) : resolveCandidateFile(join(dir, cmd), kernelId);
			if (resolved) return resolved;
		}
		return findWindowsBundledExecutable(kernelId);
	}
	async detectOne(kernelId, options = {}) {
		options.signal?.throwIfAborted();
		if (!options.refresh) {
			const cached = this.detectCache.get(kernelId);
			if (cached && Date.now() < cached.expiresAt) return cached.result;
		}
		const executable = await this.resolveExecutable(kernelId, options.refresh);
		options.signal?.throwIfAborted();
		const timeoutMs = this.options.probeTimeoutMs ?? 8e3;
		const version = executable && await this.probeVersion(executable, timeoutMs, options.signal);
		options.signal?.throwIfAborted();
		if (!executable || !version) {
			const missing = {
				id: kernelId,
				installed: false,
				auth: "missing",
				hint: executable ? `${KERNEL_META[kernelId].name} CLI failed its --version check.` : `${KERNEL_META[kernelId].name} CLI (${KERNEL_META[kernelId].command}) was not found.`
			};
			this.detectCache.set(kernelId, {
				result: missing,
				expiresAt: Date.now() + DETECT_TTL_MS
			});
			return missing;
		}
		const result = {
			id: kernelId,
			installed: true,
			executable,
			version,
			...await this.probeAuth(kernelId, executable, options.signal)
		};
		this.detectCache.set(kernelId, {
			result,
			expiresAt: Date.now() + DETECT_TTL_MS
		});
		return result;
	}
	/** Reuse only the installation metadata; CLI login/logout can occur outside DSH. */
	async recheckAuth(kernelId, signal) {
		signal?.throwIfAborted();
		const cached = this.detectCache.get(kernelId);
		const executable = cached?.result.executable;
		const entry = executable?.prefixArgs[0];
		if (!cached || !executable || !existsSync(executable.file) || entry && isAbsolute(entry) && !existsSync(entry)) return this.detectOne(kernelId, {
			refresh: true,
			signal
		});
		if (Date.now() >= cached.expiresAt) return this.detectOne(kernelId, { signal });
		const auth = await this.probeAuth(kernelId, executable, signal);
		const result = {
			...cached.result,
			...auth
		};
		if (this.detectCache.get(kernelId) === cached) this.detectCache.set(kernelId, {
			result,
			expiresAt: cached.expiresAt
		});
		return result;
	}
	async detect(kernelIds = KERNEL_IDS, options = {}) {
		return await Promise.all(kernelIds.map((id) => this.detectOne(id, options)));
	}
	async probeVersion(executable, timeoutMs, signal) {
		const res = await runBoundedCommand(executable.file, [...executable.prefixArgs, "--version"], {
			timeoutMs,
			maxBytes: 16384,
			signal
		});
		if (res.code === 0 && !res.spawnError && !res.aborted && !res.timedOut) return parseVersion(`${res.stdout}\n${res.stderr}`);
	}
	async probeAuth(kernelId, executable, signal) {
		const res = await runBoundedCommand(executable.file, [...executable.prefixArgs, ...AUTH_STATUS_ARGS[kernelId]], {
			timeoutMs: this.options.probeTimeoutMs ?? 8e3,
			maxBytes: 16384,
			signal
		});
		signal?.throwIfAborted();
		if (res.spawnError || res.timedOut || res.aborted || res.code === null) return {
			auth: "unknown",
			authDetail: "Could not verify sign-in"
		};
		const output = `${res.stdout}\n${res.stderr}`;
		if (res.code === 1 || /\bnot (?:logged|signed) in\b|\bsigned out\b|"loggedIn"\s*:\s*false/i.test(output)) return {
			auth: "missing",
			authDetail: "Not signed in"
		};
		if (res.code === 0) return {
			auth: "ok",
			authDetail: "Signed in"
		};
		return {
			auth: "unknown",
			authDetail: "Could not verify sign-in"
		};
	}
};
// src/host/installer/source.ts
const NPM_PACKAGES = {
	codex: "@openai/codex",
	claude: "@anthropic-ai/claude-code"
};
function agySource(displayPath, binDir, platform) {
	const path = join(binDir, platform.startsWith("windows") ? "agy.exe" : "agy");
	if (isAbsolute(displayPath) && relative(path, displayPath) === "" && lstatSync(path, { throwIfNoEntry: false })?.isFile()) return {
		kind: "agy",
		path
	};
}
function npmSource(id, displayPath, prefix, global) {
	if (!isAbsolute(prefix) || !isAbsolute(displayPath)) return void 0;
	const modules = join(prefix, global && process.platform !== "win32" ? "lib" : "", "node_modules");
	const bin = global ? join(prefix, process.platform === "win32" ? "" : "bin") : join(modules, ".bin");
	const pkg = join(modules, NPM_PACKAGES[id]);
	try {
		if (relative(realpathSync(prefix), realpathSync(pkg)) !== relative(prefix, pkg) || JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")).name !== NPM_PACKAGES[id]) return;
		const target = realpathSync(displayPath);
		const native = windowsNativeExecutable(bin, id);
		if (native && relative(native.file, target) === "") return {
			kind: "npm",
			prefix,
			global
		};
		if (relative(bin, displayPath) === `${id}.cmd` && lstatSync(displayPath).isFile()) return {
			kind: "npm",
			prefix,
			global
		};
		if (relative(bin, displayPath) === id && target.startsWith(realpathSync(pkg) + sep)) return {
			kind: "npm",
			prefix,
			global
		};
	} catch {}
}
function releaseVersion(value) {
	if (typeof value !== "string") return void 0;
	return /^v?(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\+[\w.-]+)?$/.exec(value.trim())?.[1];
}
function isNewerVersion(latest, current) {
	const candidate = releaseVersion(latest);
	const installed = releaseVersion(current);
	if (!candidate || !installed) return false;
	const [a, preA] = candidate.split(/-(.*)/);
	const [b, preB] = installed.split(/-(.*)/);
	const parts = b.split(".");
	for (const [i, value] of a.split(".").entries()) if (+value !== +parts[i]) return +value > +parts[i];
	if (!preA || !preB) return !preA && Boolean(preB);
	const left = preA.split(".");
	const right = preB.split(".");
	for (const [i, value] of left.entries()) {
		const other = right[i];
		if (other === void 0) return true;
		if (value === other) continue;
		if (/^\d+$/.test(value)) return /^\d+$/.test(other) && +value > +other;
		return /^\d+$/.test(other) || value > other;
	}
	return false;
}
// src/host/installer/index.ts
const DEFAULT_AGY_MANIFEST_BASE = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const NPM_MIRROR_REGISTRY = "https://registry.npmmirror.com/";
const MB = 1 << 20;
const DOWNLOAD_ERROR_PATTERNS = [
	/ETIMEDOUT/i,
	/ECONNRESET/i,
	/ECONNREFUSED/i,
	/ENOTFOUND/i,
	/EAI_AGAIN/i,
	/E502|E503|E504/,
	/network timeout/i,
	/fetch failed/i,
	/socket hang up/i
];
const LIFECYCLE_ERROR_PATTERNS = [
	/command failed/i,
	/lifecycle/i,
	/preinstall|postinstall|install script/i,
	/node-gyp/i
];
const PERMISSION_ERROR_PATTERNS = [
	/EACCES/i,
	/EPERM/i,
	/permission denied/i
];
const NPM_FAILURE_SUMMARY_MAX_CHARS = 1200;
const NPM_FAILURE_NOISE_PATTERNS = [
	/^(?:npm\s+)?(?:error|ERR!)[:\s]+A complete log of this run/i,
	/^(?:npm\s+)?(?:error|ERR!)[:\s]+Please include the following file/i,
	/^(?:npm\s+)?(?:error|ERR!)\s+at\s+/i,
	/^at\s+/i,
	/^npm (?:warn|notice)\b/i
];
const NPM_FAILURE_DETAIL_PATTERN = /^(?:npm\s+)?(?:error|ERR!)\b|\b(?:EACCES|EPERM|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENOENT|EBADPLATFORM|E404|E502|E503|E504|ERR_[A-Z0-9_]+)\b/;
function summarizeNpmFailure(output) {
	const lines = redactDiagnostic(output).split(/\r?\n/).map((line) => line.trim().replace(/\s+/g, " ")).filter((line) => line.length > 0 && !NPM_FAILURE_NOISE_PATTERNS.some((pattern) => pattern.test(line)));
	const details = lines.filter((line) => NPM_FAILURE_DETAIL_PATTERN.test(line));
	const summary = [...new Set((details.length > 0 ? details : lines).slice(-8))].join("\n");
	if (summary.length <= NPM_FAILURE_SUMMARY_MAX_CHARS) return summary;
	return `${summary.slice(0, 1199).trimEnd()}…`;
}
function describeNpmFailure(attempt) {
	const code = attempt.code ?? "null";
	const headline = attempt.timedOut ? `npm install timed out (exit code ${code})` : `npm exited with code ${code}`;
	const summary = summarizeNpmFailure([attempt.spawnError ?? "", attempt.output].filter((part) => part.length > 0).join("\n"));
	return summary ? `${headline}:\n${summary}` : headline;
}
function locateNpmCliJs(extraSearchDirs = []) {
	const nodeDir = dirname(process.execPath);
	const directCandidates = [
		join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
		join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
		join(nodeDir, "..", "node_modules", "npm", "bin", "npm-cli.js")
	];
	for (const candidate of directCandidates) if (existsSync(candidate)) return candidate;
	const searchDirs = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean), ...extraSearchDirs];
	for (const dir of searchDirs) {
		const candidates = [join(dir, "node_modules", "npm", "bin", "npm-cli.js"), join(dir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")];
		for (const candidate of candidates) if (existsSync(candidate)) return candidate;
	}
}
async function globalNpmPrefix(signal) {
	const cli = locateNpmCliJs();
	if (!cli) return void 0;
	const result = await runBoundedCommand(process.execPath, [
		cli,
		"prefix",
		"-g"
	], {
		timeoutMs: 4e3,
		signal
	});
	return result.code === 0 ? result.stdout.trim() : void 0;
}
async function download(url, agent, signal) {
	if (!agent) return fetch(url, {
		signal,
		redirect: "error"
	});
	return new Promise((resolve, reject) => {
		get(url, {
			agent,
			signal
		}, (response) => {
			const status = response.statusCode ?? 500;
			if (status !== 200) {
				response.destroy();
				reject(/* @__PURE__ */ new Error(`HTTP ${status}`));
				return;
			}
			const headers = new Headers();
			if (response.headers["content-length"]) headers.set("content-length", response.headers["content-length"]);
			resolve(new Response(Readable.toWeb(response), { headers }));
		}).once("error", reject);
	});
}
async function releaseFile(url, agent, signal, manifest) {
	const host = new URL(url).hostname;
	for (let attempt = 0;; attempt++) {
		signal.throwIfAborted();
		try {
			const res = await download(url, agent, AbortSignal.any([signal, AbortSignal.timeout(manifest ? 2e4 : 6e5)]));
			if (res.status === 200 && res.body) return res;
			await res.body?.cancel();
			throw new Error(`HTTP ${res.status}`);
		} catch (error) {
			signal.throwIfAborted();
			const cause = error instanceof Error ? error.cause ?? error : error;
			const code = cause instanceof Error && "code" in cause ? String(cause.code) : "";
			const detail = (error instanceof Error && /^HTTP \d{3}$/.test(error.message) ? error.message : "") || (error instanceof Error && error.name === "TimeoutError" ? "ETIMEDOUT" : /^[A-Z][A-Z_0-9]+$/.test(code) ? code : "NETWORK");
			if (!attempt && /^(?:HTTP 50[234]|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT)$/.test(detail)) continue;
			throw new Error(`${manifest ? "Manifest" : "Download"}: ${host} (${detail})`);
		}
	}
}
function isRetryableDownloadFailure(output) {
	if (LIFECYCLE_ERROR_PATTERNS.some((pattern) => pattern.test(output))) return false;
	return DOWNLOAD_ERROR_PATTERNS.some((pattern) => pattern.test(output));
}
function isPermissionFailure(output) {
	return PERMISSION_ERROR_PATTERNS.some((pattern) => pattern.test(output));
}
var KernelInstaller = class {
	options;
	jobs = /* @__PURE__ */ new Map();
	lastViews = /* @__PURE__ */ new Map();
	disposed = false;
	constructor(options) {
		this.options = options;
	}
	status(kernelId) {
		const active = this.jobs.get(kernelId);
		if (active) return {
			...active.view,
			tail: [...active.view.tail]
		};
		const last = this.lastViews.get(kernelId);
		if (last) return {
			...last,
			tail: [...last.tail]
		};
		return {
			kernelId,
			stage: "idle",
			tail: []
		};
	}
	async sourceFor(item, signal) {
		const path = item.executable?.displayPath;
		if (!item.installed || !path) return void 0;
		if (item.id === "agy") {
			const platform = this.options.agyPlatform ?? agyPlatformKey();
			return platform ? agySource(path, this.options.agyBinDir ?? managedAgyBinDir(), platform) : void 0;
		}
		const local = npmSource(item.id, path, this.options.npmPrefixDir ?? managedNpmPrefixDir(), false);
		if (local) return local;
		if (process.platform === "win32") for (const runtime of [process.execPath, process.env.DSH_NODE_EXECUTABLE]) {
			const desktop = runtime && npmSource(item.id, path, dirname(runtime), true);
			if (desktop) return desktop;
		}
		const prefix = await this.runNpmCommand(["prefix", "-g"], AbortSignal.any([signal, AbortSignal.timeout(4e3)]), () => {});
		return prefix.code === 0 ? npmSource(item.id, path, prefix.output.trim(), true) : void 0;
	}
	manifestUrl(platform) {
		return `${(this.options.agyManifestBaseUrl ?? DEFAULT_AGY_MANIFEST_BASE).replace(/\/$/, "")}/${platform}.json`;
	}
	async latestVersion(kernelId, signal) {
		const scoped = AbortSignal.any([signal, AbortSignal.timeout(6e3)]);
		if (kernelId !== "agy") {
			const result = await this.runNpmCommand([
				"view",
				`${NPM_PACKAGES[kernelId]}@latest`,
				"version",
				"--fetch-retries=0",
				"--loglevel=error"
			], scoped, () => {});
			return result.code === 0 ? releaseVersion(result.output) : void 0;
		}
		const platform = this.options.agyPlatform ?? agyPlatformKey();
		if (!platform) return void 0;
		const env = this.options.agyManifestBaseUrl ? {} : await proxyEnv(scoped);
		const agent = env.HTTPS_PROXY ? new Agent({
			proxyEnv: env,
			keepAlive: false
		}) : void 0;
		try {
			return releaseVersion((await (await releaseFile(this.manifestUrl(platform), agent, scoped, true)).json()).version);
		} finally {
			agent?.destroy();
		}
	}
	async checkUpdate(kernelId, signal) {
		signal.throwIfAborted();
		const item = await this.options.discovery.detectOne(kernelId, { signal });
		signal.throwIfAborted();
		if (!item.installed) return {
			manageable: false,
			updateAvailable: false
		};
		const [source, latestVersion] = await Promise.all([this.sourceFor(item, signal).catch(() => void 0), this.latestVersion(kernelId, signal).catch(() => void 0)]);
		signal.throwIfAborted();
		return {
			latestVersion,
			updateAvailable: isNewerVersion(latestVersion, item.version),
			manageable: Boolean(source)
		};
	}
	start(kernelId, operation = "install", expectedPath) {
		if (this.disposed) return {
			kernelId,
			operation,
			stage: "failed",
			tail: ["Installer is disposed."],
			error: "Installer is disposed."
		};
		if (this.jobs.get(kernelId)) return this.status(kernelId);
		const spec = installSpecFor(kernelId);
		if (!spec.supported && !(kernelId === "agy" && this.options.agyPlatform)) {
			const unsupported = {
				kernelId,
				operation,
				stage: "failed",
				tail: [spec.reason ?? "Auto-install is not supported on this platform."],
				error: spec.reason ?? "Auto-install is not supported on this platform.",
				startedAt: Date.now(),
				finishedAt: Date.now()
			};
			this.lastViews.set(kernelId, unsupported);
			return unsupported;
		}
		const controller = new AbortController();
		const view = {
			kernelId,
			operation,
			stage: "starting",
			manager: kernelId === "agy" ? "agy-release" : "npm",
			progress: 8,
			tail: [],
			startedAt: Date.now()
		};
		const active = {
			controller,
			view,
			promise: Promise.resolve(view)
		};
		const pushLine = (line) => {
			const clean = redactDiagnostic(line).trim();
			if (!clean) return;
			const nextTail = [...active.view.tail, clean].slice(-25);
			active.view = {
				...active.view,
				tail: nextTail,
				progressText: clean
			};
			this.lastViews.set(kernelId, active.view);
		};
		const setStage = (stage, patch = {}) => {
			active.view = {
				...active.view,
				...patch,
				stage
			};
			this.lastViews.set(kernelId, active.view);
		};
		active.promise = (async () => {
			try {
				const { signal } = controller;
				const current = await this.options.discovery.detectOne(kernelId, {
					refresh: true,
					signal
				});
				signal.throwIfAborted();
				if (operation === "install" && current.installed) throw new Error("CLI is already installed. Use Upgrade to update it.");
				if (operation !== "install" && expectedPath && expectedPath !== current.executable?.displayPath) throw new Error("The installation path changed. Refresh and try again.");
				const source = operation === "install" ? void 0 : await this.sourceFor(current, signal);
				if (operation !== "install" && !source) throw new Error("Unknown installation source. Use the original package manager to update or remove this CLI.");
				let latest;
				if (operation === "upgrade") {
					latest = await this.latestVersion(kernelId, signal);
					if (!isNewerVersion(latest, current.version)) throw new Error("No newer release could be verified.");
				}
				signal.throwIfAborted();
				if (source && (operation === "uninstall" || source.kind === "npm")) await this.options.onBeforeChange?.(kernelId);
				signal.throwIfAborted();
				const result = operation === "uninstall" && source ? await this.uninstall(kernelId, source, signal, pushLine) : kernelId === "agy" ? await this.installAgy(signal, pushLine, setStage, latest) : await this.installNpm(kernelId, signal, pushLine, setStage, source?.kind === "npm" ? source : void 0, latest);
				if (controller.signal.aborted) {
					setStage("cancelled", {
						error: "Installation cancelled.",
						finishedAt: Date.now()
					});
					return active.view;
				}
				if (!result.ok) {
					const error = result.error ?? "Installation failed.";
					setStage("failed", {
						error,
						finishedAt: Date.now()
					});
					return active.view;
				}
				setStage("verifying", {
					progress: 92,
					progressText: "Verifying installation..."
				});
				this.options.discovery.invalidate(kernelId);
				const verified = await this.options.discovery.detectOne(kernelId, {
					refresh: true,
					signal: controller.signal
				});
				controller.signal.throwIfAborted();
				await this.options.onInstalled?.(kernelId);
				if (operation === "uninstall") {
					if (verified.installed && verified.executable?.displayPath === current.executable?.displayPath) throw new Error("The CLI is still installed at the original location.");
					pushLine(verified.installed ? `Removed ${kernelId}. Another installation was detected.` : `Removed ${kernelId}.`);
				} else if (!verified.installed) {
					const msg = verified.hint ?? "Installed CLI was not detected on this host.";
					pushLine(msg);
					setStage("failed", {
						error: msg,
						finishedAt: Date.now()
					});
					return active.view;
				} else if (operation === "upgrade" && !isNewerVersion(verified.version, current.version)) throw new Error("The installed CLI did not upgrade to a newer version.");
				else pushLine(`Installed ${kernelId}${verified.version ? ` (${verified.version})` : ""}.`);
				setStage("complete", {
					progress: 100,
					finishedAt: Date.now()
				});
				return active.view;
			} catch (error) {
				if (controller.signal.aborted) {
					setStage("cancelled", {
						error: "Installation cancelled.",
						finishedAt: Date.now()
					});
					return active.view;
				}
				const message = redactDiagnostic(error instanceof Error ? error.message : String(error));
				pushLine(message);
				setStage("failed", {
					error: message,
					finishedAt: Date.now()
				});
				return active.view;
			} finally {
				if (this.jobs.get(kernelId) === active) this.jobs.delete(kernelId);
			}
		})();
		this.jobs.set(kernelId, active);
		this.lastViews.set(kernelId, active.view);
		return this.status(kernelId);
	}
	async wait(kernelId) {
		const active = this.jobs.get(kernelId);
		if (active) return await active.promise;
		return this.status(kernelId);
	}
	async cancel(kernelId) {
		const active = this.jobs.get(kernelId);
		if (!active) return this.status(kernelId);
		active.controller.abort();
		await active.promise.catch(() => void 0);
		return this.status(kernelId);
	}
	async dispose() {
		this.disposed = true;
		const activeList = [...this.jobs.values()];
		for (const job of activeList) job.controller.abort();
		await Promise.all(activeList.map((job) => job.promise.catch(() => void 0)));
		this.jobs.clear();
	}
	async runNpmCommand(args, signal, onLine) {
		if (this.options.runNpm) return await this.options.runNpm(args, {
			signal,
			onLine
		});
		const npmCli = locateNpmCliJs(await this.options.discovery.getSearchDirs().catch(() => []));
		if (!npmCli) return {
			code: 1,
			output: "Could not locate npm-cli.js next to Node.js or in PATH."
		};
		const res = await runBoundedCommand(process.execPath, [npmCli, ...args], {
			env: envForExecutable(process.execPath),
			timeoutMs: 6e5,
			maxBytes: 524288,
			signal,
			onLine
		});
		return {
			code: res.code,
			output: res.code === 0 ? res.stdout.trim() : `${res.stdout}\n${res.stderr}`.trim(),
			timedOut: res.timedOut,
			...res.spawnError ? { spawnError: res.spawnError } : {}
		};
	}
	async canUseMirror(pkgSpec, signal) {
		const scopeMatch = /^(@[^/]+)\//.exec(pkgSpec);
		if (scopeMatch?.[1]) {
			const val = (await this.runNpmCommand([
				"config",
				"get",
				`${scopeMatch[1]}:registry`
			], signal, () => {})).output.trim();
			if (val && val !== "undefined" && !val.includes("registry.npmjs.org")) return false;
		}
		const registry = (await this.runNpmCommand([
			"config",
			"get",
			"registry"
		], signal, () => {})).output.trim();
		return registry === "" || registry.includes("registry.npmjs.org");
	}
	npmTarget(source) {
		return [
			...source.global ? ["--global"] : [],
			"--prefix",
			source.prefix
		];
	}
	async uninstall(id, source, signal, pushLine) {
		if (source.kind === "agy") {
			unlinkSync(source.path);
			return { ok: true };
		}
		if (id === "agy") throw new Error("Invalid installation source.");
		const args = [
			"uninstall",
			...this.npmTarget(source),
			"--no-audit",
			"--no-fund",
			"--ignore-scripts",
			NPM_PACKAGES[id]
		];
		const result = await this.runNpmCommand(args, signal, pushLine);
		return result.code === 0 ? { ok: true } : {
			ok: false,
			error: `npm uninstall exited with code ${result.code}`
		};
	}
	async installNpm(kernelId, signal, pushLine, setStage, source, version) {
		const pkg = `${NPM_PACKAGES[kernelId]}@${version ?? "latest"}`;
		const globalArgs = [
			"install",
			...source ? this.npmTarget(source) : ["--global"],
			"--no-audit",
			"--no-fund",
			"--include=optional",
			pkg
		];
		setStage("output", { progress: 35 });
		let attempt = await this.runNpmCommand(globalArgs, signal, pushLine);
		if (signal.aborted) return {
			ok: false,
			error: "Installation cancelled."
		};
		let activeArgs = globalArgs;
		if (!source && !attempt.timedOut && attempt.code !== 0 && isPermissionFailure(attempt.output)) {
			const prefix = this.options.npmPrefixDir ?? managedNpmPrefixDir();
			mkdirSync(prefix, { recursive: true });
			activeArgs = [
				"install",
				"--prefix",
				prefix,
				"--no-audit",
				"--no-fund",
				"--omit=dev",
				"--include=optional",
				pkg
			];
			setStage("retrying", { progress: 55 });
			attempt = await this.runNpmCommand(activeArgs, signal, pushLine);
			if (signal.aborted) return {
				ok: false,
				error: "Installation cancelled."
			};
		}
		if (!attempt.timedOut && attempt.code !== 0 && isRetryableDownloadFailure(attempt.output)) {
			if (await this.canUseMirror(pkg, signal) && !signal.aborted) {
				setStage("retrying", { progress: 65 });
				attempt = await this.runNpmCommand([
					...activeArgs,
					"--registry",
					NPM_MIRROR_REGISTRY
				], signal, pushLine);
			}
		}
		if (attempt.code === 0) return { ok: true };
		return {
			ok: false,
			error: describeNpmFailure(attempt)
		};
	}
	async installAgy(signal, pushLine, setStage, expectedVersion) {
		const platform = this.options.agyPlatform ?? agyPlatformKey();
		if (!platform) return {
			ok: false,
			error: `Unsupported platform for agy (${process.platform}/${process.arch})`
		};
		const manifestUrl = this.manifestUrl(platform);
		const targetDir = this.options.agyBinDir ?? managedAgyBinDir();
		const env = this.options.agyManifestBaseUrl ? {} : await proxyEnv(signal);
		const agent = env.HTTPS_PROXY ? new Agent({
			proxyEnv: env,
			keepAlive: false
		}) : void 0;
		const tempDir = mkdtempSync(join(tmpdir(), "dsh-third-kernel-agy-"));
		try {
			setStage("downloading", { progress: 15 });
			const manifest = await (await releaseFile(manifestUrl, agent, signal, true)).json();
			if (expectedVersion && releaseVersion(manifest.version) !== expectedVersion) return {
				ok: false,
				error: "Antigravity release changed. Check for updates again."
			};
			if (typeof manifest.url !== "string" || typeof manifest.sha512 !== "string" || !/^[0-9a-f]{128}$/i.test(manifest.sha512)) return {
				ok: false,
				error: "Release manifest is missing a valid download URL or SHA-512 checksum."
			};
			const version = manifest.version ?? "latest";
			if (!this.options.agyManifestBaseUrl && !manifest.url.startsWith("https://storage.googleapis.com/antigravity-public/antigravity-cli/")) throw new Error("Unexpected Antigravity download location.");
			const payloadRes = await releaseFile(manifest.url, agent, signal, false);
			const totalBytes = Number(payloadRes.headers.get("content-length")) || 0;
			const formatMb = (bytes) => `${(bytes / MB).toFixed(1)}${totalBytes > 0 ? `/${(totalBytes / MB).toFixed(1)}` : ""} MB`;
			setStage("downloading", {
				progress: 20,
				progressText: `${formatMb(0)}`
			});
			const payloadPath = join(tempDir, manifest.url.endsWith(".exe") ? "agy.exe" : "payload");
			const hash = createHash("sha512");
			let received = 0;
			let lastReported = 0;
			await pipeline(Readable.fromWeb(payloadRes.body), async function* (chunks) {
				for await (const chunk of chunks) {
					hash.update(chunk);
					received += chunk.length;
					if (received - lastReported >= 2 * MB) {
						lastReported = received;
						setStage("downloading", {
							progress: totalBytes > 0 ? Math.min(86, Math.round(20 + received / totalBytes * 66)) : 50,
							progressText: formatMb(received)
						});
					}
					yield chunk;
				}
			}, createWriteStream(payloadPath), { signal });
			if (hash.digest("hex").toLowerCase() !== manifest.sha512.toLowerCase()) {
				const msg = "SHA-512 checksum mismatch; installation aborted.";
				pushLine(msg);
				return {
					ok: false,
					error: msg
				};
			}
			let binaryPath = payloadPath;
			if (manifest.url.includes(".tar.gz")) {
				pushLine("Extracting Antigravity CLI archive...");
				const listRes = await runBoundedCommand("tar", ["-tzf", payloadPath], {
					cwd: tempDir,
					timeoutMs: 3e4,
					signal
				});
				if (listRes.code !== 0) return {
					ok: false,
					error: `Failed to inspect archive: ${listRes.stderr || listRes.stdout}`
				};
				const targetEntry = listRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).find((entry) => /^(?:\.\/)?(?:antigravity|agy)$/.test(entry));
				if (!targetEntry) return {
					ok: false,
					error: "Archive did not contain an executable."
				};
				const extractRes = await runBoundedCommand("tar", [
					"-xzf",
					payloadPath,
					targetEntry
				], {
					cwd: tempDir,
					timeoutMs: 6e4,
					signal
				});
				if (extractRes.code !== 0) return {
					ok: false,
					error: `Failed to extract archive: ${extractRes.stderr || extractRes.stdout}`
				};
				binaryPath = join(tempDir, targetEntry);
			}
			signal.throwIfAborted();
			mkdirSync(targetDir, { recursive: true });
			const isWin = platform.startsWith("windows");
			const finalName = isWin ? "agy.exe" : "agy";
			const stagedPath = join(targetDir, `.agy-${process.pid}-${Date.now()}${isWin ? ".exe" : ""}`);
			const finalPath = join(targetDir, finalName);
			try {
				copyFileSync(binaryPath, stagedPath);
				if (!isWin) chmodSync(stagedPath, 493);
				if (expectedVersion) {
					await this.options.onBeforeChange?.("agy");
					signal.throwIfAborted();
				}
				renameSync(stagedPath, finalPath);
			} finally {
				rmSync(stagedPath, { force: true });
			}
			pushLine(`Installed Antigravity CLI ${version} to ${finalPath}`);
			return { ok: true };
		} finally {
			agent?.destroy();
			rmSync(tempDir, {
				recursive: true,
				force: true
			});
		}
	}
};
// src/host/mcp/bridge.ts
const STDIO_BRIDGE_FILE = "mcp-stdio.js";
const extractedBridges = /* @__PURE__ */ new Map();
function moduleFilePath(moduleUrl) {
	return moduleUrl.startsWith("file:") ? fileURLToPath(moduleUrl) : moduleUrl;
}
function resolveStdioBridgePath(moduleUrl = import.meta.url) {
	const source = join(dirname(moduleFilePath(moduleUrl)), STDIO_BRIDGE_FILE);
	if (!/\.asar[\\/]/iu.test(source)) return source;
	const cached = extractedBridges.get(source);
	if (cached !== void 0 && existsSync(cached)) return cached;
	const dir = mkdtempSync(join(tmpdir(), "tk-mcp-"));
	try {
		try {
			chmodSync(dir, 448);
		} catch {}
		const target = join(dir, "mcp-stdio.mjs");
		writeFileSync(target, readFileSync(source), {
			flag: "wx",
			mode: 384
		});
		extractedBridges.set(source, target);
		process.once("exit", () => {
			try {
				rmSync(dir, {
					recursive: true,
					force: true
				});
			} catch {}
		});
		return target;
	} catch (error) {
		try {
			rmSync(dir, {
				recursive: true,
				force: true
			});
		} catch {}
		throw error;
	}
}
// src/host/mcp/tool-schema.ts
function scalarType(type) {
	return typeof type === "string";
}
function isSchemaObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
const SCHEMA_UNION_KEYS = [
	"oneOf",
	"anyOf",
	"allOf"
];
const SCHEMA_MAP_KEYS = [
	"properties",
	"patternProperties",
	"dependentSchemas"
];
const SCHEMA_CHILD_KEYS = [
	"items",
	"prefixItems",
	"additionalItems",
	"additionalProperties",
	"unevaluatedProperties",
	"unevaluatedItems",
	"propertyNames",
	"contentSchema",
	"contains",
	"not",
	"if",
	"then",
	"else"
];
const REF_DEF_KEYS = [
	"$ref",
	"$defs",
	"definitions",
	"$dynamicRef",
	"$recursiveRef",
	"$dynamicAnchor",
	"$recursiveAnchor"
];
const MAX_REF_DEPTH = 32;
const MAX_REF_EXPANSIONS = 5e3;
function matchesSchemaType(value, type) {
	switch (type) {
		case "string": return typeof value === "string";
		case "boolean": return typeof value === "boolean";
		case "integer": return typeof value === "number" && Number.isInteger(value);
		case "number": return typeof value === "number" && Number.isFinite(value);
		case "array": return Array.isArray(value);
		case "object": return value !== null && typeof value === "object" && !Array.isArray(value);
		case "null": return value === null;
		default: return false;
	}
}
function nullBranch(branch) {
	if (!isSchemaObject(branch)) return false;
	const type = branch.type;
	if (type === "null") return true;
	return Array.isArray(type) && !type.some((part) => typeof part === "string" && part !== "null");
}
function enumType(values) {
	const kept = values.filter((value) => value !== null);
	if (kept.length === 0) return void 0;
	if (kept.every((value) => typeof value === "string")) return "string";
	if (kept.every((value) => typeof value === "boolean")) return "boolean";
	if (kept.every((value) => typeof value === "number")) return kept.every((value) => typeof value === "number" && Number.isInteger(value)) ? "integer" : "number";
}
function typed(node, { negated = false, enumValues } = {}) {
	if (!isSchemaObject(node)) return node;
	const out = { ...node };
	for (const key of REF_DEF_KEYS) delete out[key];
	delete out.const;
	let narrowedType = false;
	for (const key of SCHEMA_UNION_KEYS) {
		const list = node[key];
		const branches = Array.isArray(list) ? list : void 0;
		const first = branches?.find((branch) => !nullBranch(branch)) ?? (negated && branches !== void 0 ? branches.find((branch) => isSchemaObject(branch) && (branch.type === "null" || Array.isArray(branch.type) && branch.type.includes("null"))) : void 0);
		delete out[key];
		if (first !== void 0) {
			const inheritedEnum = Array.isArray(out.enum) ? out.enum : enumValues;
			const firstSchema = isSchemaObject(first) ? first : void 0;
			if (Array.isArray(firstSchema?.type) && Array.isArray(inheritedEnum)) narrowedType = true;
			const merged = typed(first, {
				negated,
				enumValues: Array.isArray(firstSchema?.enum) ? void 0 : inheritedEnum
			});
			if (isSchemaObject(merged)) Object.assign(out, merged);
		}
	}
	const activeEnum = Array.isArray(out.enum) ? out.enum : enumValues;
	if (Array.isArray(out.type)) {
		const hasNull = out.type.includes("null");
		const named = out.type.filter((part) => typeof part === "string" && part !== "null");
		if (named.length > 0) {
			const matched = Array.isArray(activeEnum) ? named.find((candidate) => activeEnum.some((value) => value !== null && matchesSchemaType(value, candidate))) : void 0;
			out.type = matched ?? named[0];
			if (matched !== void 0) narrowedType = true;
		} else if (negated && hasNull) out.type = "null";
		else delete out.type;
	}
	for (const key of SCHEMA_MAP_KEYS) if (isSchemaObject(out[key])) out[key] = Object.fromEntries(Object.entries(out[key]).map(([name, schema]) => [name, typed(schema, { negated })]));
	if (isSchemaObject(out.dependencies)) out.dependencies = Object.fromEntries(Object.entries(out.dependencies).map(([name, value]) => [name, isSchemaObject(value) ? typed(value, { negated }) : value]));
	for (const key of SCHEMA_CHILD_KEYS) {
		const value = out[key];
		if (value !== void 0) {
			const childOptions = { negated: key === "not" ? !negated : negated };
			out[key] = Array.isArray(value) ? value.map((item) => typed(item, childOptions)) : typed(value, childOptions);
		}
	}
	if (out.type === void 0) {
		if (out.properties !== void 0) out.type = "object";
		else if (out.items !== void 0) out.type = "array";
		else if (Array.isArray(out.enum)) out.type = enumType(out.enum);
	}
	if (Array.isArray(out.enum) && scalarType(out.type) && out.type !== "null") {
		const typeName = out.type;
		const matched = narrowedType ? out.enum.filter((value) => value !== null && matchesSchemaType(value, typeName)) : [];
		out.enum = matched.length > 0 ? matched : out.enum.filter((value) => value !== null);
	}
	return out;
}
function hasSchemaRefsOrDefs(node, seen = /* @__PURE__ */ new WeakSet()) {
	if (!isSchemaObject(node) || seen.has(node)) return false;
	seen.add(node);
	for (const key of REF_DEF_KEYS) if (Object.hasOwn(node, key)) return true;
	for (const key of SCHEMA_UNION_KEYS) {
		const list = node[key];
		if (Array.isArray(list) && list.some((branch) => hasSchemaRefsOrDefs(branch, seen))) return true;
	}
	for (const key of SCHEMA_MAP_KEYS) {
		const map = node[key];
		if (isSchemaObject(map) && Object.values(map).some((schema) => hasSchemaRefsOrDefs(schema, seen))) return true;
	}
	if (isSchemaObject(node.dependencies)) {
		for (const value of Object.values(node.dependencies)) if (isSchemaObject(value) && hasSchemaRefsOrDefs(value, seen)) return true;
	}
	for (const key of SCHEMA_CHILD_KEYS) {
		const value = node[key];
		if (Array.isArray(value)) {
			if (value.some((item) => hasSchemaRefsOrDefs(item, seen))) return true;
		} else if (isSchemaObject(value) && hasSchemaRefsOrDefs(value, seen)) return true;
	}
	return false;
}
function resolveLocalPointer(root, ref) {
	if (typeof ref !== "string" || !ref.startsWith("#/")) return void 0;
	let current = root;
	for (const segment of ref.slice(2).split("/")) {
		let decoded = segment;
		try {
			decoded = decodeURIComponent(segment);
		} catch {}
		const token = decoded.replace(/~1/g, "/").replace(/~0/g, "~");
		if (current === null || typeof current !== "object") return void 0;
		if (Array.isArray(current)) {
			if (!/^(?:0|[1-9]\d*)$/.test(token) || !Object.hasOwn(current, token)) return void 0;
			current = current[Number(token)];
		} else {
			if (!Object.hasOwn(current, token)) return void 0;
			current = current[token];
		}
	}
	return isSchemaObject(current) ? current : void 0;
}
function inlineChildren(out, depth, context) {
	for (const key of SCHEMA_UNION_KEYS) {
		const list = out[key];
		if (Array.isArray(list)) out[key] = list.map((branch) => inlineRefs(branch, depth, context));
	}
	for (const key of SCHEMA_MAP_KEYS) {
		const map = out[key];
		if (isSchemaObject(map)) out[key] = Object.fromEntries(Object.entries(map).map(([name, schema]) => [name, inlineRefs(schema, depth, context)]));
	}
	if (isSchemaObject(out.dependencies)) out.dependencies = Object.fromEntries(Object.entries(out.dependencies).map(([name, value]) => [name, isSchemaObject(value) ? inlineRefs(value, depth, context) : value]));
	for (const key of SCHEMA_CHILD_KEYS) {
		const value = out[key];
		if (Array.isArray(value)) out[key] = value.map((item) => inlineRefs(item, depth, context));
		else if (isSchemaObject(value)) out[key] = inlineRefs(value, depth, context);
	}
	return out;
}
function inlineRefs(node, depth, context) {
	if (!isSchemaObject(node)) return node;
	if (context.ancestors.has(node)) return {};
	context.ancestors.add(node);
	try {
		const ref = Object.hasOwn(node, "$ref") && typeof node.$ref === "string" ? node.$ref : void 0;
		const siblings = { ...node };
		for (const key of REF_DEF_KEYS) delete siblings[key];
		inlineChildren(siblings, depth, context);
		if (ref === void 0) return siblings;
		if (ref === "#" || context.resolving.has(ref) || depth >= MAX_REF_DEPTH || context.budget.remaining <= 0) return siblings;
		const target = resolveLocalPointer(context.root, ref);
		if (target === void 0 || context.ancestors.has(target)) return siblings;
		context.budget.remaining -= 1;
		context.resolving.add(ref);
		let expanded;
		try {
			expanded = inlineRefs(target, depth + 1, context);
		} finally {
			context.resolving.delete(ref);
		}
		const expandedSchema = isSchemaObject(expanded) ? expanded : {};
		if (Object.keys(siblings).length === 0) return expandedSchema;
		const merged = {
			...expandedSchema,
			...siblings
		};
		if (isSchemaObject(expandedSchema.properties) && isSchemaObject(siblings.properties)) merged.properties = {
			...expandedSchema.properties,
			...siblings.properties
		};
		if (Array.isArray(expandedSchema.required) && Array.isArray(siblings.required)) merged.required = [.../* @__PURE__ */ new Set([...expandedSchema.required, ...siblings.required])];
		return merged;
	} finally {
		context.ancestors.delete(node);
	}
}
function inlineToolSchemaRefs(parameters) {
	if (!isSchemaObject(parameters)) return {};
	if (!hasSchemaRefsOrDefs(parameters)) return parameters;
	const inlined = inlineRefs(parameters, 0, {
		root: parameters,
		resolving: /* @__PURE__ */ new Set(["#"]),
		ancestors: /* @__PURE__ */ new WeakSet(),
		budget: { remaining: MAX_REF_EXPANSIONS }
	});
	return isSchemaObject(inlined) ? inlined : parameters;
}
function plainToolSchema(parameters) {
	const flattened = typed(isSchemaObject(parameters) ? parameters : {});
	return isSchemaObject(flattened) ? flattened : {};
}
function flattenToolSchema(parameters) {
	return plainToolSchema(inlineToolSchemaRefs(parameters));
}
// src/host/permissions.ts
const warnedFallbacks = /* @__PURE__ */ new WeakMap();
function warnFallback(ctx, key, message, error) {
	const logger = ctx.logger;
	if (typeof logger?.warn !== "function") return;
	let seen = warnedFallbacks.get(ctx);
	if (!seen) {
		seen = /* @__PURE__ */ new Set();
		warnedFallbacks.set(ctx, seen);
	}
	if (seen.has(key)) return;
	seen.add(key);
	try {
		logger.warn(`[${PLUGIN_ID}] ${message}`, error);
	} catch {}
}
function sessionFor(ctx, sessionId) {
	if (!sessionId) return void 0;
	return ctx.get("agents")?.get?.(sessionId)?.session;
}
function lastEventData(ctx, session, eventType) {
	const reader = session;
	let events;
	if (typeof reader.snapshotEvents !== "function") {
		warnFallback(ctx, `events-unavailable:${eventType}`, `Session permission fallback: snapshotEvents() is unavailable while reading ${eventType}.`);
		return;
	}
	try {
		events = reader.snapshotEvents() ?? [];
	} catch (error) {
		warnFallback(ctx, `events-failed:${eventType}`, `Session permission fallback: snapshotEvents() failed while reading ${eventType}.`, error);
		return;
	}
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i];
		if (!event || typeof event !== "object") continue;
		const record = event;
		if (record.type === eventType) return record.data;
	}
}
function permissionModeFrom(raw) {
	if (raw === "danger-full-access") return "full-access";
	if (raw === "workspace-write") return "workspace-write";
	if (raw === "read-only") return "read-only";
}
function permissionModeFromEvent(data) {
	if (typeof data === "string") return permissionModeFrom(data);
	if (data && typeof data === "object") return permissionModeFrom(data.mode);
}
function approvalPolicyFrom(raw) {
	if (raw === "ask" || raw === "never") return raw;
}
function approvalPolicyFromEvent(data) {
	if (typeof data === "string") return approvalPolicyFrom(data);
	if (data && typeof data === "object") return approvalPolicyFrom(data.policy);
}
/**
* Resolve the DSH permission mode that applies to one live session.
*
* Order: public sandbox policy resolution, its session override, the last
* durable `sandbox/mode` event, then the balanced fallback. Full access must
* never be assumed without evidence, while the historical fallback keeps
* sessions usable on hosts that expose no sandbox information at all.
*/
function resolveSessionPermissionMode(ctx, sessionId, fallback = "workspace-write") {
	const session = sessionFor(ctx, sessionId);
	if (!session) {
		warnFallback(ctx, "permission-no-session", `Session permission mode unavailable (no live session for ${sessionId ?? "ephemeral request"}); using ${fallback}.`);
		return fallback;
	}
	const sandboxPolicy = ctx.get("sandboxPolicy");
	if (sandboxPolicy && typeof sandboxPolicy === "object") {
		if (typeof sandboxPolicy.resolve === "function") try {
			const resolved = sandboxPolicy.resolve({ session });
			const rawMode = resolved && typeof resolved === "object" ? resolved.mode : void 0;
			const mode = permissionModeFrom(rawMode);
			if (mode) return mode;
			warnFallback(ctx, "sandboxPolicy-resolve-invalid", `sandboxPolicy.resolve returned unsupported mode ${String(rawMode)}; falling back to session events.`);
		} catch (error) {
			warnFallback(ctx, "sandboxPolicy-resolve-failed", "sandboxPolicy.resolve failed; falling back to session events.", error);
		}
		if (typeof sandboxPolicy.overrideOf === "function") try {
			const rawMode = sandboxPolicy.overrideOf(session);
			const mode = permissionModeFrom(rawMode);
			if (mode) return mode;
			if (rawMode !== void 0) warnFallback(ctx, "sandboxPolicy-override-invalid", `sandboxPolicy.overrideOf returned unsupported mode ${String(rawMode)}; falling back to session events.`);
		} catch (error) {
			warnFallback(ctx, "sandboxPolicy-override-failed", "sandboxPolicy.overrideOf failed; falling back to session events.", error);
		}
	}
	const eventMode = permissionModeFromEvent(lastEventData(ctx, session, "sandbox/mode"));
	if (eventMode) return eventMode;
	warnFallback(ctx, `permission-default:${fallback}`, `Permission mode fallback: no sandboxPolicy resolution or sandbox/mode event; using ${fallback}.`);
	return fallback;
}
/**
* Resolve the DSH approval policy for one session. Approval is an independent
* axis from the sandbox mode: `never` rejects every ask without prompting.
*/
function resolveSessionApprovalPolicy(ctx, sessionId, fallback = "ask") {
	const session = sessionFor(ctx, sessionId);
	const approval = ctx.get("approval");
	if (session && approval && typeof approval.overrideOf === "function") try {
		const rawPolicy = approval.overrideOf(session);
		const policy = approvalPolicyFrom(rawPolicy);
		if (policy) return policy;
		if (rawPolicy !== void 0) warnFallback(ctx, "approval-override-invalid", `approval.overrideOf returned unsupported policy ${String(rawPolicy)}; falling back to session events and config.`);
	} catch (error) {
		warnFallback(ctx, "approval-override-failed", "approval.overrideOf failed; falling back to session events and config.", error);
	}
	if (session) {
		const eventPolicy = approvalPolicyFromEvent(lastEventData(ctx, session, "approval/policy"));
		if (eventPolicy) return eventPolicy;
	}
	const rawConfigured = approval?.config?.policy;
	const configured = approvalPolicyFrom(rawConfigured);
	if (configured) return configured;
	if (rawConfigured !== void 0) warnFallback(ctx, "approval-config-invalid", `approval.config.policy has unsupported value ${String(rawConfigured)}; using ${fallback}.`);
	warnFallback(ctx, `approval-default:${fallback}`, `Approval policy fallback: no approval override, event, or config policy; using ${fallback}.`);
	return fallback;
}
// src/host/session-store.ts
function defaultSessionStorePath() {
	const home = process.env.DSH_HOME?.trim() || join(homedir(), ".dsh");
	return join(home, "storages", PLUGIN_ID, "sessions.json");
}
function recordKey(sessionId, kernelId) {
	return `${sessionId}\0${kernelId}`;
}
function isRecord(value) {
	if (!value || typeof value !== "object") return false;
	const obj = value;
	return obj.route === "codex" || obj.route === "claude" || obj.route === "agy";
}
/**
* Durable CLI session bindings owned by this plugin. The records are stored in
* a small JSON file under the DSH home instead of DSH Session metadata because
* third-party plugins have no supported way to add custom fields to a Session.
*/
var KernelSessionStore = class {
	filePath;
	disabled;
	onError;
	records = /* @__PURE__ */ new Map();
	constructor(options = {}) {
		this.filePath = options.filePath ?? defaultSessionStorePath();
		this.disabled = options.disabled === true;
		this.onError = options.onError;
		if (!this.disabled) this.load();
	}
	get(sessionId, kernelId) {
		return this.records.get(recordKey(sessionId, kernelId));
	}
	entriesForSession(sessionId) {
		const prefix = `${sessionId}\0`;
		const out = [];
		for (const [key, record] of this.records) {
			if (!key.startsWith(prefix)) continue;
			const kernelId = key.slice(prefix.length);
			if (kernelId === "codex" || kernelId === "claude" || kernelId === "agy") out.push({
				kernelId,
				record
			});
		}
		return out;
	}
	patch(sessionId, kernelId, patch) {
		const key = recordKey(sessionId, kernelId);
		const next = {
			...this.records.get(key) ?? { route: kernelId },
			...patch,
			route: kernelId,
			updatedAt: Date.now()
		};
		this.records.set(key, next);
		this.persist();
		return next;
	}
	delete(sessionId, kernelId) {
		if (this.records.delete(recordKey(sessionId, kernelId))) this.persist();
	}
	all() {
		return [...this.records.values()];
	}
	flush() {
		this.persist();
	}
	load() {
		if (!existsSync(this.filePath)) return;
		try {
			const parsed = JSON.parse(readFileSync(this.filePath, "utf8"));
			if (!parsed || parsed.version !== 1 || !parsed.sessions || typeof parsed.sessions !== "object") return;
			for (const [key, value] of Object.entries(parsed.sessions)) if (isRecord(value)) this.records.set(key, value);
		} catch (error) {
			this.onError?.(error);
		}
	}
	persist() {
		if (this.disabled) return;
		try {
			mkdirSync(dirname(this.filePath), { recursive: true });
			const temp = `${this.filePath}.${process.pid}.tmp`;
			const data = {
				version: 1,
				sessions: Object.fromEntries(this.records)
			};
			writeFileSync(temp, `${JSON.stringify(data, void 0, 2)}\n`, { mode: 384 });
			renameSync(temp, this.filePath);
		} catch (error) {
			this.onError?.(error);
		}
	}
};
// src/host/utils/terminal.ts
const ADD_USER_PATH = String.raw`
$ErrorActionPreference = 'Stop'
$dir = $env:TK_TERMINAL_DIR
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
  $raw = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
  $kind = if ($null -eq $raw) { 'ExpandString' } else { $key.GetValueKind('Path') }
  if ([string]$kind -notin @('String', 'ExpandString')) { throw 'Unsupported PATH value type' }
  foreach ($entry in ($key.GetValue('Path', '') -split ';')) {
    if ($entry.Trim().Trim('"').TrimEnd('\') -eq $dir) { exit 0 }
  }
  $next = [string]$raw
  if ($next -and !$next.EndsWith(';')) { $next += ';' }
  $next += $dir
  if ($next.Length -ge 32767) { throw 'User PATH is too long' }
  $key.SetValue('Path', $next, $kind)
} finally { $key.Dispose() }
try {
  Add-Type -Namespace ThirdKernel -Name Native -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hwnd, uint msg, System.IntPtr wp, string lp, uint flags, uint timeout, out System.IntPtr result);'
  $result = [IntPtr]::Zero
  [void][ThirdKernel.Native]::SendMessageTimeout(65535, 26, 0, 'Environment', 2, 1000, [ref]$result)
} catch { }
`;
function terminalPaths(id) {
	const local = process.env.LOCALAPPDATA;
	if (process.platform !== "win32" || !isKernelId(id) || !local || !isAbsolute(local) || /[;%"\r\n]|^\\\\/.test(local)) return void 0;
	const root = join(local, "dsh-third-kernel");
	const bin = join(root, "bin");
	if ([root, bin].some((path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())) return void 0;
	return {
		bin,
		launcher: join(bin, `${id}.cmd`),
		target: join(root, `${id}-native`)
	};
}
function launcherText(id) {
	return `@rem dsh-third-kernel\r\n@setlocal DisableDelayedExpansion\r\n@"%~dp0..\\${id}-native\\${id}.exe" %*\r\n`;
}
function ownedLauncher(file, id) {
	const stat = lstatSync(file, { throwIfNoEntry: false });
	const text = launcherText(id);
	return Boolean(stat?.isFile() && stat.size === text.length && readFileSync(file, "utf8") === text);
}
function canEnableTerminal(id, executable) {
	try {
		if (!terminalPaths(id) || executable.prefixArgs.length || !isAbsolute(executable.file)) return false;
		const file = realpathSync(executable.file);
		if (!statSync(file).isFile() || file.toLowerCase() !== executable.file.toLowerCase()) return false;
		if (id === "agy") return file.toLowerCase() === join(managedAgyBinDir(), "agy.exe").toLowerCase();
		const roots = [managedNpmPrefixDir(), dirname(process.execPath)];
		if (process.env.APPDATA) roots.push(join(process.env.APPDATA, "npm"));
		if (process.env.DSH_NODE_EXECUTABLE) roots.push(dirname(process.env.DSH_NODE_EXECUTABLE));
		return roots.some((root) => file.toLowerCase().startsWith(`${root}${sep}`.toLowerCase()) && windowsNativeExecutable(root, id)?.file === file);
	} catch {
		return false;
	}
}
/** Check only our entry: the desktop process PATH is not the user's shell PATH. */
function terminalAvailable(id, executable) {
	if (process.platform !== "win32") return true;
	try {
		const paths = terminalPaths(id);
		return Boolean(paths && ownedLauncher(paths.launcher, id) && realpathSync(join(paths.target, `${id}.exe`)) === realpathSync(executable.file));
	} catch {
		return false;
	}
}
async function enableTerminal(id, executable, signal) {
	signal.throwIfAborted();
	const paths = terminalPaths(id);
	const system = process.env.SystemRoot;
	if (!paths || !system || !isAbsolute(system) || !canEnableTerminal(id, executable)) throw new Error("Unsupported terminal installation.");
	const { bin, launcher, target } = paths;
	mkdirSync(bin, { recursive: true });
	for (const file of readdirSync(bin)) if (!KERNEL_IDS.some((key) => file === `${key}.cmd` && ownedLauncher(join(bin, file), key))) throw new Error("The terminal directory contains an unmanaged file.");
	if (terminalAvailable(id, executable)) return;
	disableTerminal(id);
	symlinkSync(dirname(executable.file), target, "junction");
	try {
		const powershell = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
		const result = await runBoundedCommand(powershell, [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			ADD_USER_PATH
		], {
			env: envForExecutable(powershell, { TK_TERMINAL_DIR: bin }),
			signal,
			timeoutMs: 15e3
		});
		signal.throwIfAborted();
		if (result.code !== 0) throw new Error("Could not update the user PATH.");
		writeFileSync(launcher, launcherText(id), { flag: "wx" });
	} catch (error) {
		unlinkSync(target);
		throw error;
	}
}
function disableTerminal(id) {
	const paths = terminalPaths(id);
	if (!paths || !ownedLauncher(paths.launcher, id)) return;
	unlinkSync(paths.launcher);
	if (lstatSync(paths.target, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(paths.target);
}
// src/host/service.ts
var KernelHostService = class {
	ctx;
	discovery;
	installer;
	auth;
	adapter;
	sessionStore;
	previousModels = /* @__PURE__ */ new WeakMap();
	mcpToolAllowlist;
	detected = /* @__PURE__ */ new Map();
	modelCache = /* @__PURE__ */ new Map();
	modelsLoaded = /* @__PURE__ */ new Set();
	inflightProbes = /* @__PURE__ */ new Map();
	adapterHandle;
	registeredRoutes = [];
	lifetime = new AbortController();
	terminalWork = Promise.resolve();
	disposed = false;
	constructor(ctx, config = {}) {
		this.ctx = ctx;
		this.mcpToolAllowlist = [...config.mcpToolAllowlist ?? ["ask_user_question"]];
		this.sessionStore = new KernelSessionStore({
			...config.sessionStorePath ? { filePath: config.sessionStorePath } : {},
			disabled: config.disableSessionPersistence === true,
			onError: (error) => this.ctx.logger?.warn?.(`[${PLUGIN_ID}] CLI session state could not be saved`, error)
		});
		this.discovery = new KernelDiscovery({
			npmPrefix: () => globalNpmPrefix(this.lifetime.signal),
			...config.discovery
		});
		this.installer = new KernelInstaller({
			discovery: this.discovery,
			onBeforeChange: async (kernelId) => {
				await this.adapter.closeKernel(kernelId);
				await this.inflightProbes.get(kernelId)?.catch(() => {});
			},
			onInstalled: async (kernelId) => {
				this.modelCache.delete(kernelId);
				this.modelsLoaded.delete(kernelId);
				await this.detectAll({ kernelIds: [kernelId] });
				await this.syncTerminal(kernelId, this.installer.status(kernelId).operation === "uninstall");
			}
		});
		this.auth = new KernelAuthManager({
			discovery: this.discovery,
			...config.openBrowser ? { openBrowser: config.openBrowser } : {},
			onAuthChanged: async (kernelId) => {
				await this.adapter.closeKernel(kernelId);
				this.modelCache.delete(kernelId);
				this.modelsLoaded.delete(kernelId);
				await this.detectAll({
					kernelIds: [kernelId],
					refresh: true
				});
			}
		});
		this.adapter = new LocalKernelAdapter({
			discovery: this.discovery,
			getModels: (kernelId) => this.modelCache.get(kernelId) ?? [],
			probeModels: (kernelId, signal) => this.probeModels(kernelId, signal),
			onModelsDiscovered: (kernelId, models) => {
				this.setModels(kernelId, models);
			},
			resolveCwd: (sessionId) => {
				if (sessionId) {
					const agent = this.ctx.get("agents")?.get(sessionId);
					if (agent?.session.header.cwd) return agent.session.header.cwd;
				}
				return defaultCwd();
			},
			resolvePermissionMode: (sessionId) => resolveSessionPermissionMode(this.ctx, sessionId),
			resolveApprovalPolicy: (sessionId) => resolveSessionApprovalPolicy(this.ctx, sessionId),
			readImage: async (ref, signal) => {
				const attachments = this.ctx.get("attachments");
				if (typeof attachments?.readImage !== "function") throw new Error("DSH attachment service is unavailable.");
				const stored = await attachments.readImage(ref, signal);
				return {
					mediaType: stored.ref?.mediaType ?? ref.mediaType,
					data: stored.data
				};
			},
			resolveImagePath: (ref) => {
				try {
					const hostPath = this.ctx.get("attachments")?.imageHostPath?.(ref);
					if (hostPath === void 0) return void 0;
					const fs = this.ctx.get("fs");
					return typeof fs?.processPathFromHostPath === "function" ? fs.processPathFromHostPath(hostPath) : hostPath;
				} catch {
					return;
				}
			},
			requestApproval: async ({ sessionId, title, detail, signal }) => {
				const approval = this.ctx.get("approval");
				const agent = this.ctx.get("agents")?.get(sessionId);
				if (!approval || typeof approval.request !== "function" || !agent) return void 0;
				try {
					return await approval.request({
						agent,
						toolName: title,
						reason: detail,
						signal
					});
				} catch (error) {
					this.ctx.logger?.warn?.(`[${PLUGIN_ID}] DSH approval request failed for "${title}"`, error);
					return "unavailable";
				}
			},
			...config.disableSessionPersistence === true ? {} : { sessionStore: this.sessionStore },
			resolveMcpTools: (sessionId, options) => this.resolveMcpTools(sessionId, options),
			mcpToolAllowlist: this.mcpToolAllowlist,
			resolveMcpBridgePath: () => resolveStdioBridgePath(),
			disableMcpBridge: config.disableMcpBridge === true,
			resolveParentSessionId: (sessionId) => {
				const parent = ((this.ctx.get("agents")?.get(sessionId))?.session.header)?.parentSession;
				return typeof parent === "string" && parent ? parent : void 0;
			}
		});
	}
	resolveMcpTools(sessionId, options) {
		const allow = new Set(this.mcpToolAllowlist);
		if (allow.size === 0) return [];
		const project = (raw) => {
			if (!raw || typeof raw !== "object") return void 0;
			const entry = raw;
			if (typeof entry.name !== "string" || !allow.has(entry.name)) return void 0;
			return {
				name: entry.name,
				description: typeof entry.description === "string" ? entry.description : "",
				inputSchema: flattenToolSchema(entry.parameters ?? {
					type: "object",
					properties: {}
				})
			};
		};
		const found = /* @__PURE__ */ new Map();
		const agent = sessionId ? this.ctx.get("agents")?.get(sessionId) : void 0;
		const tools = this.ctx.get("tools");
		if (tools) {
			try {
				const enumerated = typeof tools.getAll === "function" ? tools.getAll(agent) : void 0;
				const onlyRunCode = Array.isArray(enumerated) && enumerated.length === 1 && enumerated[0] !== null && typeof enumerated[0] === "object" && enumerated[0].name === "run_code";
				if (Array.isArray(enumerated) && !(onlyRunCode && !allow.has("run_code"))) for (const entry of enumerated) {
					const projected = project(entry);
					if (projected) found.set(projected.name, projected);
				}
			} catch {}
			for (const name of allow) {
				if (found.has(name)) continue;
				try {
					const projected = project(typeof tools.registered === "function" ? tools.registered(name, agent) : tools.get?.(name, agent));
					if (projected) found.set(projected.name, projected);
				} catch {}
			}
		}
		for (const tool of options.tools ?? []) {
			if (found.has(tool.name) || !allow.has(tool.name)) continue;
			const projected = project(tool);
			if (projected) found.set(projected.name, projected);
		}
		return [...found.values()];
	}
	hostApi() {
		return {
			context: (sessionId) => this.sessionStore.entriesForSession(sessionId).map(({ kernelId, record }) => ({
				kernelId,
				...record.cliSessionId ? { cliSessionId: record.cliSessionId } : {},
				...record.cwd ? { cwd: record.cwd } : {},
				...record.context ? { context: record.context } : {},
				...record.compactions !== void 0 ? { compactions: record.compactions } : {},
				...record.updatedAt !== void 0 ? { updatedAt: record.updatedAt } : {}
			})),
			ask: (request) => this.askKernel(request),
			note: (request) => this.noteKernel(request),
			compact: (request) => this.compactKernel(request)
		};
	}
	resolveKernelId(sessionId, explicit) {
		if (explicit) return explicit;
		if (sessionId) {
			const current = (this.ctx.get("agents")?.get(sessionId))?.model.current?.();
			const fromModel = kernelIdFromProvider(current?.provider);
			if (fromModel) return fromModel;
			const stored = this.sessionStore.entriesForSession(sessionId);
			if (stored[0]) return stored[0].kernelId;
		}
		throw new Error("A kernelId is required when no local kernel is selected for this session.");
	}
	sessionCwd(sessionId) {
		if (!sessionId) return void 0;
		return (this.ctx.get("agents")?.get(sessionId))?.session.header.cwd ?? void 0;
	}
	async resolveExecutable(kernelId, signal) {
		const detected = await this.discovery.recheckAuth(kernelId, signal);
		if (!detected.installed || !detected.executable) throw new Error(`${KERNEL_META[kernelId].name} CLI is not installed.`);
		if (detected.auth === "missing") throw new Error(`${KERNEL_META[kernelId].name} is not signed in.`);
		if (detected.auth !== "ok") throw new Error(`Could not verify the ${KERNEL_META[kernelId].name} sign-in state.`);
		return detected.executable;
	}
	async runOneShot(kernelId, request) {
		const signal = request.signal ?? new AbortController().signal;
		const executable = await this.resolveExecutable(kernelId, signal);
		const permissionMode = request.permissionMode ?? "read-only";
		const approvalPolicy = request.approvalPolicy ?? "never";
		const session = await driverFor(kernelId).openSession(executable, {
			cwd: request.cwd,
			...request.resumeId ? { resumeId: request.resumeId } : {},
			permissionMode,
			approvalPolicy,
			signal,
			...request.systemPrompt ? { systemPrompt: request.systemPrompt } : {}
		});
		let text = "";
		let errorMessage;
		try {
			await session.runTurn({
				blocks: [{
					type: "text",
					text: request.prompt
				}],
				...request.systemPrompt ? { systemPrompt: request.systemPrompt } : {},
				cwd: request.cwd,
				permissionMode,
				approvalPolicy,
				signal
			}, (event) => {
				if (event.type === "text") text += event.text;
				else if (event.type === "error") errorMessage = event.message;
				else if (event.type === "permission") {
					const reject = event.options.find((option) => option.kind === "reject_once" || option.kind === "reject_always");
					event.reply(reject?.optionId ?? null);
				}
			});
		} finally {
			await session.close().catch(() => {});
		}
		if (errorMessage) throw new Error(errorMessage);
		return text;
	}
	async askKernel(request) {
		const signal = request.signal ?? new AbortController().signal;
		const kernelId = this.resolveKernelId(request.sessionId, request.kernelId);
		const cwd = request.cwd ?? this.sessionCwd(request.sessionId) ?? process.cwd();
		return await this.runOneShot(kernelId, {
			prompt: request.prompt,
			cwd,
			...request.systemPrompt ? { systemPrompt: request.systemPrompt } : {},
			signal
		});
	}
	async noteKernel(request) {
		const signal = request.signal ?? new AbortController().signal;
		const kernelId = this.resolveKernelId(request.sessionId, request.kernelId);
		const record = this.sessionStore.get(request.sessionId, kernelId);
		const cwd = record?.cwd ?? this.sessionCwd(request.sessionId) ?? process.cwd();
		const permissionMode = resolveSessionPermissionMode(this.ctx, request.sessionId);
		const approvalPolicy = resolveSessionApprovalPolicy(this.ctx, request.sessionId);
		await this.adapter.closeSession(request.sessionId);
		return await this.runOneShot(kernelId, {
			prompt: request.prompt,
			cwd,
			...record?.cliSessionId ? { resumeId: record.cliSessionId } : {},
			...request.systemPrompt ? { systemPrompt: request.systemPrompt } : {},
			permissionMode,
			approvalPolicy,
			signal
		});
	}
	async compactKernel(request) {
		const signal = request.signal ?? new AbortController().signal;
		const kernelId = this.resolveKernelId(request.sessionId, request.kernelId);
		const record = this.sessionStore.get(request.sessionId, kernelId);
		const cwd = record?.cwd ?? this.sessionCwd(request.sessionId) ?? process.cwd();
		await this.adapter.closeSession(request.sessionId);
		const executable = await this.resolveExecutable(kernelId, signal);
		const session = await driverFor(kernelId).openSession(executable, {
			cwd,
			...record?.cliSessionId ? { resumeId: record.cliSessionId } : {},
			permissionMode: "read-only",
			approvalPolicy: "never",
			signal
		});
		try {
			return typeof session.compact === "function" ? await session.compact(signal) : false;
		} finally {
			await session.close().catch(() => {});
		}
	}
	async startup() {
		await this.detectAll({ refresh: true });
		for (const id of KERNEL_IDS) await this.syncTerminal(id);
	}
	syncTerminal(id, removed = false) {
		const signal = this.lifetime.signal;
		this.terminalWork = this.terminalWork.then(async () => {
			if (signal.aborted) return;
			if (removed) disableTerminal(id);
			const executable = this.detected.get(id)?.executable;
			if (executable && canEnableTerminal(id, executable) && !terminalAvailable(id, executable)) await enableTerminal(id, executable, signal);
		}).catch((error) => {
			if (!signal.aborted) this.ctx.logger?.warn?.(`[${PLUGIN_ID}] Could not configure the ${id} terminal command`, error);
		});
		return this.terminalWork;
	}
	async detectAll(opts = {}) {
		const ids = opts.kernelIds && opts.kernelIds.length > 0 ? opts.kernelIds : KERNEL_IDS;
		const signal = this.lifetime.signal;
		const results = opts.authOnly ? await Promise.all(ids.map((id) => this.discovery.recheckAuth(id, signal))) : await this.discovery.detect(ids, {
			refresh: opts.refresh,
			signal
		});
		signal.throwIfAborted();
		for (const item of results) {
			const previous = this.detected.get(item.id);
			this.detected.set(item.id, item);
			if (previous?.installed && (!item.installed || previous.auth !== "missing" && item.auth === "missing")) {
				this.modelCache.delete(item.id);
				this.modelsLoaded.delete(item.id);
				await this.adapter.closeKernel(item.id);
				if (this.registeredRoutes.includes(providerFromKernelId(item.id))) this.ctx.emit("llm/models-updated", providerFromKernelId(item.id));
			}
		}
		this.syncAdapterRoutes();
		for (const item of results) if (item.installed && item.auth !== "missing" && !this.modelsLoaded.has(item.id)) this.probeModels(item.id).catch(() => {});
		return this.snapshotAll();
	}
	async refreshKernel(kernelId, opts = {}) {
		const item = await this.discovery.detectOne(kernelId, {
			refresh: true,
			signal: this.lifetime.signal
		});
		this.detected.set(kernelId, item);
		this.syncAdapterRoutes();
		if (opts.probeModels && item.installed && item.auth !== "missing") await this.probeModels(kernelId).catch(() => {});
		return this.snapshotOne(kernelId);
	}
	async probeModels(kernelId, signal) {
		const existing = this.inflightProbes.get(kernelId);
		if (existing) return await existing;
		const run = (async () => {
			const item = this.detected.get(kernelId) ?? await this.discovery.detectOne(kernelId, { signal });
			this.detected.set(kernelId, item);
			if (!item.installed || !item.executable) {
				this.setModels(kernelId, []);
				return [];
			}
			const scoped = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
			const models = await driverFor(kernelId).listModels(item.executable, {
				cwd: process.cwd(),
				signal: scoped
			});
			if (this.detected.get(kernelId)?.auth === "missing") return [];
			this.setModels(kernelId, models);
			return models;
		})().finally(() => {
			this.inflightProbes.delete(kernelId);
		});
		this.inflightProbes.set(kernelId, run);
		return await run;
	}
	snapshotOne(kernelId) {
		const meta = KERNEL_META[kernelId];
		const info = this.detected.get(kernelId);
		const installJob = this.installer.status(kernelId);
		const loginJob = this.auth.status(kernelId);
		return {
			id: kernelId,
			name: meta.name,
			provider: meta.provider,
			command: meta.command,
			installed: info?.installed ?? false,
			...info?.executable?.displayPath ? { executablePath: info.executable.displayPath } : {},
			...info?.version ? { version: info.version } : {},
			auth: info?.auth ?? "unknown",
			...info?.authDetail ? { authDetail: info.authDetail } : {},
			models: this.modelCache.get(kernelId) ?? [],
			modelsLoaded: this.modelsLoaded.has(kernelId),
			install: installSpecFor(kernelId),
			...installJob.stage !== "idle" ? { installJob } : {},
			...info?.installed && loginJob.state !== "idle" && !(loginJob.state === "completed" && info.auth !== "ok") ? { loginJob } : {},
			...info?.hint ? { hint: info.hint } : {}
		};
	}
	snapshotAll() {
		return KERNEL_IDS.map((id) => this.snapshotOne(id));
	}
	async handleInstall(req) {
		const { action, kernelId } = req;
		const signal = this.lifetime.signal;
		if (action === "check") {
			const update = await this.installer.checkUpdate(kernelId, signal);
			return {
				job: this.installer.status(kernelId),
				kernel: this.snapshotOne(kernelId),
				update
			};
		}
		let job;
		if (action === "start" || action === "upgrade" || action === "uninstall") {
			const login = this.auth.status(kernelId);
			if (login.state === "starting" || login.state === "waiting" || login.state === "submitting") throw new Error("Finish or cancel sign-in first.");
			job = this.installer.start(kernelId, action === "start" ? "install" : action, req.expectedPath);
		} else if (req.action === "cancel") job = await this.installer.cancel(req.kernelId);
		else job = this.installer.status(req.kernelId);
		return {
			job,
			kernel: this.snapshotOne(req.kernelId)
		};
	}
	async handleAuth(req) {
		let job;
		if (req.action === "login") job = await this.auth.start(req.kernelId, {
			force: req.force,
			method: req.method
		});
		else if (req.action === "allow-chatgpt-login") {
			if (req.kernelId !== "codex") throw new Error("Only Codex supports enabling ChatGPT login.");
			job = await this.auth.allowChatGptLogin(req.kernelId);
		} else if (req.action === "submit") {
			if (!req.loginId || !req.code) throw new Error("loginId and code are required to submit an authorization code.");
			job = await this.auth.submit(req.kernelId, req.loginId, req.code);
		} else if (req.action === "cancel") job = await this.auth.cancel(req.kernelId, req.loginId);
		else if (req.action === "logout") {
			await this.auth.logout(req.kernelId);
			job = this.auth.status(req.kernelId);
		} else {
			job = this.auth.status(req.kernelId);
			if (job.state === "idle") await this.refreshKernel(req.kernelId);
		}
		return {
			job,
			kernel: this.snapshotOne(req.kernelId)
		};
	}
	async selectKernelOnSession(req) {
		const agents = this.ctx.get("agents");
		const sessions = this.ctx.get("sessions");
		const controller = this.ctx.get("sessionController");
		const defaultModel = this.ctx.get("agentDefaultModel");
		let agent = agents?.get(req.sessionId);
		if (!agent && controller && typeof controller.resolveAgent === "function") {
			const resolved = await controller.resolveAgent(req.sessionId).catch(() => void 0);
			if (resolved && typeof resolved === "object" && "agent" in resolved) agent = resolved.agent;
			else if (resolved && typeof resolved === "object" && "model" in resolved) agent = resolved;
		}
		const current = agent?.model.current?.();
		const native = current && !kernelIdFromProvider(current.provider) ? current : void 0;
		let selection;
		if (req.kernelId === null) {
			const previous = native ?? (agent && this.previousModels.get(agent));
			const header = agent?.session.requestHeader?.()?.config;
			const fallback = previous ?? (header && !kernelIdFromProvider(header.provider) ? header : defaultModel?.currentSelection());
			if (!fallback || kernelIdFromProvider(fallback.provider)) throw new Error("没有可恢复的 DSH 模型，请在输入框下方选择原生模型。");
			selection = {
				provider: fallback.provider,
				model: fallback.model,
				...fallback.reasoningEffort ? { reasoningEffort: fallback.reasoningEffort } : {}
			};
		} else {
			const provider = providerFromKernelId(req.kernelId);
			await this.detectAll({
				kernelIds: [req.kernelId],
				authOnly: true
			});
			const detected = this.snapshotOne(req.kernelId);
			if (!detected.installed) throw new Error(`${KERNEL_META[req.kernelId].name} CLI is not installed yet.`);
			if (detected.auth === "missing") throw new Error(`${KERNEL_META[req.kernelId].name} 未登录，请先在插件设置中登录。`);
			const reasoningEffort = req.reasoningEffort?.trim();
			selection = {
				provider,
				model: req.model?.trim() || "default",
				...reasoningEffort ? { reasoningEffort } : {}
			};
		}
		if (agent && typeof agent.model?.select === "function") {
			agent.model.select(selection);
			if (req.kernelId === null) this.previousModels.delete(agent);
			else if (native) this.previousModels.set(agent, native);
			if (sessions && typeof sessions.flush === "function") await sessions.flush(agent.session);
			return {
				ok: true,
				...selection
			};
		}
		if (controller && typeof controller.selectModel === "function") {
			const savedDefault = defaultModel?.currentSelection();
			try {
				await controller.selectModel({
					sessionId: req.sessionId,
					...selection
				});
			} finally {
				if (savedDefault && defaultModel && typeof defaultModel.saveSelection === "function") await Promise.resolve(defaultModel.saveSelection(savedDefault)).catch(() => {});
			}
			return {
				ok: true,
				...selection
			};
		}
		throw new Error(`Session "${req.sessionId}" is not available for model selection.`);
	}
	syncAdapterRoutes() {
		if (this.disposed) return;
		const nextRoutes = KERNEL_IDS.filter((id) => this.detected.get(id)?.installed === true).map((id) => providerFromKernelId(id));
		if (nextRoutes.length === this.registeredRoutes.length && nextRoutes.every((route, idx) => route === this.registeredRoutes[idx])) return;
		if (!this.adapterHandle) {
			if (nextRoutes.length === 0) return;
			this.adapterHandle = this.ctx.llm.registerAdapter(nextRoutes, this.adapter);
			this.registeredRoutes = nextRoutes;
			return;
		}
		this.adapterHandle.replace(nextRoutes);
		this.registeredRoutes = nextRoutes;
	}
	async dispose() {
		if (this.disposed) return;
		this.disposed = true;
		this.lifetime.abort();
		if (this.adapterHandle) {
			try {
				this.adapterHandle();
			} catch {}
			this.adapterHandle = void 0;
			this.registeredRoutes = [];
		}
		await Promise.all([
			this.terminalWork,
			this.installer.dispose(),
			this.auth.dispose(),
			this.adapter.dispose()
		]);
	}
	setModels(kernelId, models) {
		this.modelCache.set(kernelId, models);
		this.modelsLoaded.add(kernelId);
		const provider = providerFromKernelId(kernelId);
		if (this.registeredRoutes.includes(provider)) try {
			this.ctx.emit("llm/models-updated", provider);
		} catch {}
	}
};
// src/host/apply.ts
function apply(ctx, config = {}) {
	ctx.effect(() => {
		const service = new KernelHostService(ctx, config);
		const disposeRoutes = registerServerRoutes(ctx, service);
		const disposeHostApi = typeof ctx.provide === "function" ? ctx.provide("thirdKernel", service.hostApi()) : () => {};
		const disposeAgentListener = ctx.on("agent/disposed", ({ agent }) => {
			service.adapter.closeSession(String(agent.id)).catch(() => {});
		}, { global: true });
		if (!config.disableStartupProbe) service.startup().catch((error) => {
			ctx.logger?.warn?.(`[${PLUGIN_ID}] startup kernel detection failed`, error);
		});
		return async () => {
			disposeAgentListener();
			disposeHostApi();
			disposeRoutes();
			await service.dispose();
		};
	}, `${PLUGIN_ID}: local CLI kernel host`);
}
// src/index.ts
const name = PLUGIN_ID;
const inject = ["connection", "llm"];
export { API_PREFIX, KERNEL_IDS, KERNEL_META, KERNEL_ROUTE_MAP, PLUGIN_ID, ROUTE_PREFIX, apply, inject, kernelIdFromProvider, name, providerFromKernelId };
