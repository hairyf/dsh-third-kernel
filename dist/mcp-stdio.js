import process from "node:process";
import { createInterface } from "node:readline";
// src/host/mcp/stdio.ts
const STDIN_CLOSE_GRACE_MS = 2e3;
const args = process.argv.slice(2);
const noNotificationStream = args.includes("--no-notification-stream");
const positional = args.filter((arg) => arg !== "--no-notification-stream");
const url = process.env.THIRD_KERNEL_MCP_URL || positional[0] || "";
const token = process.env.THIRD_KERNEL_MCP_TOKEN || positional[1] || "";
if (url === "" || token === "") {
	process.stderr.write("MCP stdio bridge requires THIRD_KERNEL_MCP_URL and THIRD_KERNEL_MCP_TOKEN.\n");
	process.exit(1);
}
function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
let sessionId;
const inFlight = /* @__PURE__ */ new Set();
const sseKeepaliveControllers = /* @__PURE__ */ new Set();
const shutdown = new AbortController();
let stdinClosed = false;
let exiting = false;
let graceTimer;
let notificationStreamStarted = false;
function send(message) {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}
function sendError(id, code, message) {
	if (id !== void 0) send({
		jsonrpc: "2.0",
		id,
		error: {
			code,
			message
		}
	});
}
function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}
async function cancelBody(response) {
	try {
		await response.body?.cancel();
	} catch {}
}
function startNotificationStream() {
	if (notificationStreamStarted || noNotificationStream || shutdown.signal.aborted) return;
	notificationStreamStarted = true;
	const headers = {
		Authorization: `Bearer ${token}`,
		Accept: "text/event-stream"
	};
	if (sessionId !== void 0) headers["mcp-session-id"] = sessionId;
	fetch(url, {
		method: "GET",
		headers,
		signal: shutdown.signal
	}).then(async (response) => {
		if (!response.ok) {
			await cancelBody(response);
			return;
		}
		if (response.body === null) return;
		if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
			await cancelBody(response);
			return;
		}
		await readSse(response.body, (message) => {
			if (!shutdown.signal.aborted && message !== null && typeof message === "object") send(message);
		});
	}).catch(() => {});
}
function maybeStartNotificationStream(message) {
	if (noNotificationStream || notificationStreamStarted || !isRecord(message)) return;
	const result = message.result;
	if (!isRecord(result)) return;
	const capabilities = result.capabilities;
	if (!isRecord(capabilities)) return;
	const tools = capabilities.tools;
	if (isRecord(tools) && tools.listChanged === true) startNotificationStream();
}
function parseSseEvent(block, onJson) {
	const dataLines = [];
	for (const line of block.split(/\r?\n/u)) if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /u, ""));
	const payload = dataLines.join("\n").trim();
	if (payload === "" || payload === "[DONE]") return;
	try {
		onJson(JSON.parse(payload));
	} catch {}
}
async function readSse(body, onJson) {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			let match = /\r?\n\r?\n/u.exec(buffer);
			while (match !== null) {
				parseSseEvent(buffer.slice(0, match.index), onJson);
				buffer = buffer.slice(match.index + match[0].length);
				match = /\r?\n\r?\n/u.exec(buffer);
			}
		}
		buffer += decoder.decode();
		if (buffer.trim() !== "") parseSseEvent(buffer, onJson);
	} finally {
		reader.releaseLock();
	}
}
async function forward(raw) {
	if (shutdown.signal.aborted) return;
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		send({
			jsonrpc: "2.0",
			id: null,
			error: {
				code: -32700,
				message: "Parse error"
			}
		});
		return;
	}
	const hasId = isRecord(parsed) && parsed.id !== void 0;
	const requestId = hasId ? parsed.id : void 0;
	const headers = {
		"Authorization": `Bearer ${token}`,
		"Content-Type": "application/json",
		"Accept": "application/json, text/event-stream"
	};
	if (sessionId !== void 0) headers["mcp-session-id"] = sessionId;
	const reqAbort = new AbortController();
	const signal = AbortSignal.any([shutdown.signal, reqAbort.signal]);
	let response;
	try {
		response = await fetch(url, {
			method: "POST",
			headers,
			body: raw,
			signal
		});
	} catch (error) {
		if (signal.aborted) return;
		sendError(requestId, -32603, errorMessage(error));
		return;
	}
	const nextSession = response.headers.get("mcp-session-id");
	if (nextSession !== null && nextSession !== "") sessionId = nextSession;
	if (response.status === 202 || response.status === 204) {
		await cancelBody(response);
		return;
	}
	if (!response.ok) {
		const detail = (await response.text().catch(() => "")).trim();
		if (signal.aborted) return;
		sendError(requestId, -32603, detail || `MCP HTTP ${response.status}`);
		return;
	}
	if ((response.headers.get("content-type") ?? "").includes("text/event-stream") && response.body !== null) {
		let responded = false;
		try {
			await readSse(response.body, (message) => {
				if (hasId && isRecord(message) && message.id === requestId) responded = true;
				if (isRecord(message) && message.method === "notifications/progress") {
					sseKeepaliveControllers.add(reqAbort);
					if (stdinClosed) reqAbort.abort();
				}
				send(message);
				maybeStartNotificationStream(message);
			});
		} catch (error) {
			if (signal.aborted) return;
			sendError(requestId, -32603, errorMessage(error));
			return;
		} finally {
			sseKeepaliveControllers.delete(reqAbort);
		}
		if (hasId && !responded && !signal.aborted) sendError(requestId, -32603, "MCP stream ended without a response");
		return;
	}
	let text;
	try {
		text = (await response.text()).trim();
	} catch (error) {
		if (signal.aborted) return;
		sendError(requestId, -32603, errorMessage(error));
		return;
	}
	if (text === "") {
		if (hasId) sendError(requestId, -32603, "Empty MCP HTTP response");
		return;
	}
	try {
		const data = JSON.parse(text);
		if (Array.isArray(data)) for (const item of data) {
			send(item);
			maybeStartNotificationStream(item);
		}
		else {
			send(data);
			maybeStartNotificationStream(data);
		}
	} catch {
		if (hasId) sendError(requestId, -32603, "Invalid MCP JSON response");
	}
}
function finishExit() {
	if (graceTimer !== void 0) clearTimeout(graceTimer);
	graceTimer = void 0;
	process.exit(0);
}
function abortAndExit() {
	if (exiting) return;
	exiting = true;
	if (graceTimer !== void 0) clearTimeout(graceTimer);
	graceTimer = void 0;
	shutdown.abort();
	Promise.allSettled(inFlight).finally(finishExit);
}
process.on("SIGTERM", abortAndExit);
process.on("SIGINT", abortAndExit);
const lines = createInterface({
	input: process.stdin,
	crlfDelay: Infinity
});
lines.on("line", (line) => {
	const trimmed = line.trim();
	if (trimmed === "") return;
	const task = forward(trimmed).catch(() => {});
	inFlight.add(task);
	task.finally(() => {
		inFlight.delete(task);
	});
});
lines.on("close", () => {
	stdinClosed = true;
	if (exiting) return;
	if (inFlight.size === 0) {
		abortAndExit();
		return;
	}
	for (const controller of sseKeepaliveControllers) controller.abort();
	graceTimer = setTimeout(abortAndExit, STDIN_CLOSE_GRACE_MS);
	graceTimer.unref?.();
	Promise.allSettled(inFlight).then(() => {
		if (!exiting) abortAndExit();
	});
});
export {};
