import { LlmAdapter, LlmError, resolveRetryPolicy, textOnlyImageText } from "@deepseek-ai/dsh-llm";
import { ServerResponse, createServer } from "node:http";
import { PassThrough, Readable } from "node:stream";
import { Agent, get } from "node:https";
import process$1 from "node:process";
import { Buffer as Buffer$1 } from "node:buffer";
import { spawn } from "node:child_process";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as setTimeout$1 } from "node:timers/promises";
import { accessSync, chmodSync, constants, copyFileSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isIP } from "node:net";
import { open } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
// src/shared/constants.ts
/** Execution is not proof of account sign-in. Only Codex can use this exception. */
function canUseKernel(kernel) {
	return kernel.auth === "ok" || kernel.id === "codex" && kernel.auth === "unknown" && kernel.authViaProvider === true;
}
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
// src/host/request-session.ts
function bindRequestSessions(ctx) {
	const owners = /* @__PURE__ */ new WeakMap();
	const latest = /* @__PURE__ */ new WeakMap();
	const dispose = ctx.on("agent/pre-step", ({ agent, signal, modelSelection }, next) => {
		latest.set(agent, signal);
		if (kernelIdFromProvider(modelSelection.provider)) owners.set(signal, {
			agent,
			provider: modelSelection.provider
		});
		else owners.delete(signal);
		return next();
	}, { global: true });
	function resolve({ signal, sessionId, provider }) {
		const owner = signal && owners.get(signal);
		if (owner) {
			const { agent } = owner;
			if (owner.provider !== provider || latest.get(agent) !== signal || signal?.aborted || agent.status !== "running" || ctx.get("agents")?.get(agent.id) !== agent) throw new LlmError("Local kernel request no longer belongs to an active DSH turn.", "INVALID_REQUEST");
			return agent.id;
		}
		if (sessionId?.startsWith("h:session:") && !ctx.get("agents")?.get(sessionId)) throw new LlmError("Local kernel could not identify the DSH session behind a provider cache key. Retry in the original session.", "INVALID_REQUEST");
		return sessionId || void 0;
	}
	return {
		resolve,
		dispose
	};
}
// node_modules/.pnpm/dsh-h3@0.5.0_@deepseek-ai+c_381622ffd2025d9cfbb6b30b212f04a7/node_modules/dsh-h3/dist/instance-DGH90Cz2.mjs
const hostInstanceKey = Symbol.for("dsh-h3.host-instance");
/** Bind a service instance to the H3 app so its events resolve to this activation. */
function bindHostInstance(app, instance) {
	app[hostInstanceKey] = instance;
}
/** Read the service instance bound to an H3 app. */
function hostInstanceOf(app) {
	return app === void 0 ? void 0 : app[hostInstanceKey];
}
// node_modules/.pnpm/srvx@1.0.10/node_modules/srvx/dist/_chunks/_url.mjs
function getNativeClass(key, current) {
	let C = globalThis[key] || current;
	let P = Object.getPrototypeOf(C);
	while (typeof P === "function" && P.prototype) {
		C = P;
		P = Object.getPrototypeOf(C);
	}
	return globalThis[key] = C;
}
function lazyInherit(target, source, sourceKey) {
	for (const key of [...Object.getOwnPropertyNames(source), ...Object.getOwnPropertySymbols(source)]) {
		if (key === "constructor") continue;
		const targetDesc = Object.getOwnPropertyDescriptor(target, key);
		const desc = Object.getOwnPropertyDescriptor(source, key);
		let modified = false;
		if (desc.get) {
			modified = true;
			desc.get = targetDesc?.get || function() {
				return this[sourceKey][key];
			};
		}
		if (desc.set) {
			modified = true;
			desc.set = targetDesc?.set || function(value) {
				this[sourceKey][key] = value;
			};
		}
		if (!targetDesc?.value && typeof desc.value === "function") {
			modified = true;
			desc.value = function(...args) {
				return this[sourceKey][key](...args);
			};
		}
		if (modified) Object.defineProperty(target, key, desc);
	}
}
const _needsNormRE = /(?:(?:^|\/)(?:\.|\.\.|%2e|%2e\.|\.%2e|%2e%2e)(?:\/|$))|[\\^#"<>{}`\x00-\x20\x7f-\uffff]/i;
const _searchNeedsNormRE = /[#"'<>\x00-\x20\x7f-\uffff]/;
const _originFormNeedsNormRE = /[\\^#"'<>{}`\x00-\x20\x7f-￿]|\/(?:\.|%2e)(?:\.|%2e)?(?:[/?]|$)/i;
const FastURL = /* @__PURE__ */ (() => {
	const NativeURL = globalThis.URL;
	const NativeSearchParams = globalThis.URLSearchParams;
	const FastURLSearchParams = class URLSearchParams {
		#owner;
		#params;
		constructor(owner) {
			this.#owner = owner;
		}
		static [Symbol.hasInstance](val) {
			return val instanceof NativeSearchParams;
		}
		_adopt(params) {
			this.#params = params;
		}
		get _params() {
			if (!this.#params) {
				const search = this.#owner.search;
				this.#params ??= new NativeSearchParams(search);
			}
			return this.#params;
		}
		#mutable() {
			this.#owner._url;
			return this.#params;
		}
		append(name, value) {
			this.#mutable().append(name, value);
		}
		set(name, value) {
			this.#mutable().set(name, value);
		}
		delete(name, value) {
			this.#mutable().delete(name, value);
		}
		sort() {
			this.#mutable().sort();
		}
	};
	lazyInherit(FastURLSearchParams.prototype, NativeSearchParams.prototype, "_params");
	Object.setPrototypeOf(FastURLSearchParams.prototype, NativeSearchParams.prototype);
	Object.setPrototypeOf(FastURLSearchParams, NativeSearchParams);
	const FastURL = class URL {
		#url;
		#href;
		#protocol;
		#host;
		#pathname;
		#search;
		#searchParams;
		#pos;
		constructor(url) {
			if (typeof url === "string") {
				const isOriginForm = url[0] === "/";
				if (isOriginForm && !_originFormNeedsNormRE.test(url)) this.#href = `http://localhost${url}`;
				else this.#url = new NativeURL(isOriginForm ? `http://localhost${url}` : url);
			} else if (_needsNormRE.test(url.pathname) || url.search && _searchNeedsNormRE.test(url.search)) this.#url = new NativeURL(`${url.protocol || "http:"}//${url.host || "localhost"}${url.pathname}${url.search || ""}`);
			else {
				this.#protocol = url.protocol;
				this.#host = url.host;
				this.#pathname = url.pathname;
				this.#search = url.search;
			}
		}
		static [Symbol.hasInstance](val) {
			return val instanceof NativeURL;
		}
		get _url() {
			if (this.#url) return this.#url;
			this.#url = new NativeURL(this.href);
			this.#href = void 0;
			this.#protocol = void 0;
			this.#host = void 0;
			this.#pathname = void 0;
			this.#search = void 0;
			this.#pos = void 0;
			this.#searchParams?._adopt(this.#url.searchParams);
			return this.#url;
		}
		get href() {
			if (this.#url) return this.#url.href;
			if (!this.#href) this.#href = `${this.#protocol || "http:"}//${this.#host || "localhost"}${this.#pathname || "/"}${this.#search || ""}`;
			return this.#href;
		}
		#getPos() {
			if (!this.#pos) {
				const url = this.href;
				const protoIndex = url.indexOf("://");
				const pathnameIndex = protoIndex === -1 ? -1 : url.indexOf("/", protoIndex + 4);
				const qIndex = pathnameIndex === -1 ? -1 : url.indexOf("?", pathnameIndex);
				this.#pos = [
					protoIndex,
					pathnameIndex,
					qIndex
				];
			}
			return this.#pos;
		}
		get pathname() {
			if (this.#url) return this.#url.pathname;
			if (this.#pathname === void 0) {
				const [, pathnameIndex, queryIndex] = this.#getPos();
				if (pathnameIndex === -1) return this._url.pathname;
				this.#pathname = this.href.slice(pathnameIndex, queryIndex === -1 ? void 0 : queryIndex);
			}
			return this.#pathname;
		}
		get search() {
			if (this.#url) return this.#url.search;
			if (this.#search === void 0) {
				const [, pathnameIndex, queryIndex] = this.#getPos();
				if (pathnameIndex === -1) return this._url.search;
				const url = this.href;
				this.#search = queryIndex === -1 || queryIndex === url.length - 1 ? "" : url.slice(queryIndex);
			}
			return this.#search;
		}
		get searchParams() {
			if (this.#searchParams) return this.#searchParams;
			if (this.#url) return this.#url.searchParams;
			return this.#searchParams = new FastURLSearchParams(this);
		}
		get protocol() {
			if (this.#url) return this.#url.protocol;
			if (this.#protocol === void 0) {
				const [protocolIndex] = this.#getPos();
				if (protocolIndex === -1) return this._url.protocol;
				const url = this.href;
				this.#protocol = url.slice(0, protocolIndex + 1);
			}
			return this.#protocol;
		}
		get hash() {
			if (this.#url) return this.#url.hash;
			return "";
		}
		toString() {
			return this.href;
		}
		toJSON() {
			return this.href;
		}
	};
	lazyInherit(FastURL.prototype, NativeURL.prototype, "_url");
	Object.setPrototypeOf(FastURL.prototype, NativeURL.prototype);
	Object.setPrototypeOf(FastURL, NativeURL);
	return FastURL;
})();
// node_modules/.pnpm/srvx@1.0.10/node_modules/srvx/dist/_chunks/_utils2.mjs
function isNullBodyStatus(status) {
	status = +status;
	return status < 200 || status === 204 || status === 205 || status === 304;
}
// node_modules/.pnpm/srvx@1.0.10/node_modules/srvx/dist/_chunks/_trust-proxy.mjs
function isTrustedProxy(trustProxy, remoteAddress) {
	if (trustProxy === void 0 || trustProxy === false) return false;
	if (trustProxy === true) return true;
	if (trustProxy === "loopback") return isLoopbackAddress(remoteAddress);
	if (remoteAddress === void 0) return false;
	if (trustProxy.includes(remoteAddress)) return true;
	const mapped = ipv4FromMapped(remoteAddress);
	return mapped !== void 0 && trustProxy.includes(mapped);
}
function ipv4FromMapped(address) {
	return address.startsWith("::ffff:") && address.includes(".") ? address.slice(7) : void 0;
}
function isLoopbackAddress(address) {
	return !!address && (address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127."));
}
const HOST_RE = /^(\[(?:[A-Fa-f0-9:.]+)\]|(?:[A-Za-z0-9_-]+\.)*[A-Za-z0-9_-]+|(?:\d{1,3}\.){3}\d{1,3})(:(?:\d{1,4}|[0-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5]))?$/;
let _lastValidHost;
function isValidHost(host) {
	if (host === _lastValidHost) return true;
	if (!HOST_RE.test(host) || !URL.canParse(`http://${host}`)) return false;
	_lastValidHost = host;
	return true;
}
function forwardedList(value) {
	if (!value) return [];
	const raw = Array.isArray(value) ? value.join(",") : value;
	const out = [];
	for (const part of raw.split(",")) {
		const entry = part.trim();
		if (entry) out.push(entry);
	}
	return out;
}
function resolveClientIP(trustProxy, peer, forwardedFor) {
	if (!isTrustedProxy(trustProxy, peer)) return peer;
	const list = forwardedList(forwardedFor);
	for (let i = list.length - 1; i >= 0; i--) if (!isTrustedProxy(trustProxy, list[i])) return list[i];
	return list.length > 0 ? list[0] : peer;
}
function trustedHops(trustProxy, peer, forwardedFor) {
	if (!isTrustedProxy(trustProxy, peer)) return 0;
	const list = forwardedList(forwardedFor);
	let hops = 1;
	for (let i = list.length - 1; i >= 0; i--) {
		if (!isTrustedProxy(trustProxy, list[i])) return hops;
		hops++;
	}
	return Number.POSITIVE_INFINITY;
}
function forwardedHopValue(value, hops) {
	if (hops <= 0) return;
	const list = forwardedList(value);
	if (list.length === 0) return;
	return list[Math.max(0, list.length - hops)];
}
// node_modules/.pnpm/srvx@1.0.10/node_modules/srvx/dist/body-limit.mjs
function limitBodyStream(stream, maxRequestBodySize, options) {
	const createError = options?.createError ?? createBodyTooLargeError;
	const reader = stream.getReader();
	let size = 0;
	return new ReadableStream({
		async pull(controller) {
			const { done, value } = await reader.read();
			if (done) {
				controller.close();
				return;
			}
			size += value.byteLength;
			if (size > maxRequestBodySize) {
				const error = createError(maxRequestBodySize);
				reader.cancel(error).catch(() => {});
				controller.error(error);
				return;
			}
			controller.enqueue(value);
		},
		cancel(reason) {
			return reader.cancel(reason);
		}
	});
}
var BodyTooLargeError = class extends Error {
	code = "ERR_BODY_TOO_LARGE";
	statusCode = 413;
	status = 413;
	statusText = "Content Too Large";
	get name() {
		return "HTTPError";
	}
	toJSON() {
		return {
			status: this.status,
			statusText: this.statusText,
			message: this.message
		};
	}
};
function createBodyTooLargeError(maxRequestBodySize) {
	return new BodyTooLargeError(`Request body exceeds the maximum allowed size of ${maxRequestBodySize} bytes.`);
}
// node_modules/.pnpm/srvx@1.0.10/node_modules/srvx/dist/adapters/node.mjs
const kNativeResponse = /* @__PURE__ */ Symbol.for("srvx.nativeResponse");
function isValidStatusText(statusText) {
	for (let i = 0; i < statusText.length; i++) {
		const c = statusText.charCodeAt(i);
		if (c > 255 || c === 127 || c < 32 && c !== 9) return false;
	}
	return true;
}
function withHeaders(init, headers) {
	return {
		status: init?.status,
		statusText: init?.statusText,
		headers
	};
}
function disposeBody(body) {
	if (body instanceof ReadableStream) body.cancel().catch(() => {});
	else if (typeof body?.pipe === "function") {
		if (typeof body.destroy === "function") {
			body.on?.("error", () => {});
			body.destroy();
		} else body.abort?.();
	}
}
const NodeResponse = /* @__PURE__ */ (() => {
	const NativeResponse = getNativeClass(kNativeResponse, globalThis.Response);
	class NodeResponse {
		#body;
		#init;
		#headers;
		#response;
		#contentLength;
		constructor(body, init) {
			if (init) validateInit(init);
			this.#body = body;
			this.#init = init;
		}
		static [Symbol.hasInstance](val) {
			if (this.prototype === NodeResponse.prototype) return val instanceof NativeResponse;
			return Object.prototype.isPrototypeOf.call(this.prototype, val);
		}
		static json(data, init) {
			const body = JSON.stringify(data);
			if (body === void 0) throw new TypeError("Value is not JSON serializable");
			let headers = init?.headers;
			if (!headers) headers = { "content-type": "application/json" };
			else {
				const merged = new Headers(headers);
				if (!merged.has("content-type")) merged.set("content-type", "application/json");
				headers = merged;
			}
			return new NodeResponse(body, init ? withHeaders(init, headers) : { headers });
		}
		get status() {
			return this.#response?.status || this.#init?.status || 200;
		}
		get statusText() {
			return this.#response?.statusText || this.#init?.statusText || "";
		}
		get headers() {
			if (this.#response) return this.#response.headers;
			if (this.#headers) return this.#headers;
			return this.#headers = new Headers(this.#init?.headers);
		}
		get ok() {
			if (this.#response) return this.#response.ok;
			const status = this.status;
			return status >= 200 && status < 300;
		}
		get _response() {
			if (this.#response) return this.#response;
			let body = this.#body;
			if (body != null && isNullBodyStatus(this.status)) {
				disposeBody(body);
				body = null;
			} else if (body && typeof body.pipe === "function" && !(body instanceof Readable)) {
				const stream = new PassThrough();
				body.pipe(stream);
				const abort = body.abort;
				if (abort) stream.once("close", () => abort());
				body = stream;
			}
			if (typeof body === "string") this.#contentLength = Buffer.byteLength(body);
			else if (body instanceof ArrayBuffer || body instanceof Uint8Array || body instanceof DataView) this.#contentLength = body.byteLength;
			else if (body instanceof Blob) this.#contentLength = body.size;
			this.#response = new NativeResponse(body, this.#headers ? withHeaders(this.#init, this.#headers) : this.#init);
			this.#init = void 0;
			this.#headers = void 0;
			this.#body = void 0;
			return this.#response;
		}
		_withHeaders(headers, nullBody) {
			const body = this.#response ? this.#response.body : this.#body;
			if (nullBody) disposeBody(body);
			return new NodeResponse(nullBody ? null : body, {
				status: this.status,
				statusText: this.statusText,
				headers
			});
		}
		_toNodeResponse() {
			const status = this.status;
			const statusText = this.statusText;
			let body;
			let contentType;
			let contentLength;
			if (this.#response) {
				body = this.#response.body;
				if (!this.#response.bodyUsed) contentLength = this.#contentLength;
			} else if (this.#body != null && isNullBodyStatus(status)) disposeBody(this.#body);
			else if (this.#body != null) {
				if (this.#body instanceof ReadableStream) body = this.#body;
				else if (typeof this.#body === "string") {
					body = this.#body;
					contentType = "text/plain; charset=UTF-8";
					contentLength = Buffer.byteLength(this.#body);
				} else if (this.#body instanceof ArrayBuffer) {
					body = Buffer.from(this.#body);
					contentLength = this.#body.byteLength;
				} else if (this.#body instanceof Uint8Array) {
					body = this.#body;
					contentLength = this.#body.byteLength;
				} else if (this.#body instanceof DataView) {
					body = Buffer.from(this.#body.buffer, this.#body.byteOffset, this.#body.byteLength);
					contentLength = this.#body.byteLength;
				} else if (this.#body instanceof Blob) {
					body = this.#body.stream();
					contentType = this.#body.type;
					contentLength = this.#body.size;
				} else if (typeof this.#body.pipe === "function") body = this.#body;
				else body = this._response.body;
			}
			const headers = [];
			const initHeaders = this.#init?.headers;
			const headerEntries = this.#response?.headers || this.#headers || (initHeaders ? Array.isArray(initHeaders) ? initHeaders : initHeaders?.entries ? initHeaders.entries() : Object.entries(initHeaders) : void 0);
			let hasContentTypeHeader;
			let hasContentLength;
			if (headerEntries) for (const [key, value] of headerEntries) {
				const lowerKey = typeof key === "string" ? key.toLowerCase() : String(key);
				if (Array.isArray(value)) for (const v of value) headers.push(lowerKey, v);
				else headers.push(lowerKey, value);
				if (lowerKey === "content-type") hasContentTypeHeader = true;
				else if (lowerKey === "content-length") hasContentLength = true;
			}
			if (contentType && !hasContentTypeHeader) headers.push("content-type", contentType);
			if (contentLength != null && !hasContentLength) headers.push("content-length", String(contentLength));
			this.#init = void 0;
			this.#headers = void 0;
			this.#response = void 0;
			this.#contentLength = void 0;
			this.#body = void 0;
			return {
				status,
				statusText,
				headers,
				body
			};
		}
	}
	function validateInit(init) {
		const status = init.status;
		if (status !== void 0 && !(status >= 100 && status <= 599)) new NativeResponse(null, { status });
		const statusText = init.statusText;
		if (statusText && !(typeof statusText === "string" && isValidStatusText(statusText))) new NativeResponse(null, { statusText });
	}
	lazyInherit(NodeResponse.prototype, NativeResponse.prototype, "_response");
	Object.setPrototypeOf(NodeResponse, NativeResponse);
	Object.setPrototypeOf(NodeResponse.prototype, NativeResponse.prototype);
	return NodeResponse;
})();
function sendNodeResponse(nodeRes, webRes) {
	try {
		return _sendNodeResponse(nodeRes, webRes, false) || Promise.resolve();
	} catch (error) {
		return Promise.reject(error);
	}
}
function handleSendError(nodeRes, error, silent) {
	if (!silent) console.error("[srvx] Failed to send response:", error);
	failResponse(nodeRes);
}
function failResponse(nodeRes) {
	if (nodeRes.writableEnded) return;
	if (nodeRes.headersSent) nodeRes.destroy();
	else {
		nodeRes.statusCode = 500;
		if (nodeRes.req?.httpVersion !== "2.0") nodeRes.statusMessage = "";
		nodeRes.end();
	}
}
function _sendNodeResponse(nodeRes, webRes, detached) {
	if (nodeRes.writableEnded) return handleAlreadyEndedResponse(nodeRes, webRes, detached);
	if (!webRes) {
		nodeRes.statusCode = 500;
		return endNodeResponse(nodeRes, detached);
	}
	if (webRes._toNodeResponse) {
		const res = webRes._toNodeResponse();
		if (res.body) {
			if (res.body instanceof ReadableStream) {
				writeHead(nodeRes, res.status, res.statusText, res.headers);
				return streamBody(res.body, nodeRes);
			} else if (typeof res.body?.pipe === "function") return pipeBody(res.body, nodeRes, res.status, res.statusText, res.headers);
			writeHead(nodeRes, res.status, res.statusText, res.headers);
			return endNodeResponse(nodeRes, detached, res.body);
		}
		writeHead(nodeRes, res.status, res.statusText, res.headers);
		return endNodeResponse(nodeRes, detached);
	}
	const rawHeaders = [];
	for (const [key, value] of webRes.headers) rawHeaders.push(key, value);
	writeHead(nodeRes, webRes.status, webRes.statusText, rawHeaders);
	return webRes.body ? streamBody(webRes.body, nodeRes) : endNodeResponse(nodeRes, detached);
}
function handleAlreadyEndedResponse(nodeRes, webRes, detached) {
	disposeBody(webRes?._toNodeResponse ? webRes._toNodeResponse().body : webRes?.body);
	if (detached || nodeRes.writableFinished || nodeRes.destroyed) return;
	return new Promise((resolve) => {
		nodeRes.once("finish", resolve);
		nodeRes.once("close", resolve);
	});
}
function writeHead(nodeRes, status, statusText, rawHeaders) {
	if (!nodeRes.headersSent) {
		if (nodeRes.req?.httpVersion === "2.0") nodeRes.writeHead(status, rawHeaders);
		else nodeRes.writeHead(status, safeStatusText(statusText), rawHeaders);
	}
}
const INVALID_REASON_PHRASE_RE = /[^\t\u0020-\u007E\u0080-\u00FF]/g;
function safeStatusText(statusText) {
	return typeof statusText === "string" && statusText ? statusText.replace(INVALID_REASON_PHRASE_RE, "") : statusText;
}
function endNodeResponse(nodeRes, detached, body) {
	const res = nodeRes;
	if (detached) {
		res.end(body);
		return;
	}
	return new Promise((resolve) => {
		if (nodeRes.destroyed) {
			res.end(body);
			return resolve();
		}
		nodeRes.on("close", resolve);
		res.end(body, resolve);
	});
}
function pipeBody(stream, nodeRes, status, statusText, headers) {
	if (nodeRes.destroyed) {
		stream.destroy?.();
		return;
	}
	if (nodeRes.req?.method === "HEAD") {
		disposeBody(stream);
		writeHead(nodeRes, status, statusText, headers);
		return endNodeResponse(nodeRes);
	}
	if (typeof stream.on !== "function" || typeof stream.destroy !== "function") {
		writeHead(nodeRes, status, statusText, headers);
		stream.pipe(nodeRes);
		return new Promise((resolve) => nodeRes.on("close", resolve));
	}
	if (stream.readableEnded && !stream.errored) {
		writeHead(nodeRes, status, statusText, headers);
		return endNodeResponse(nodeRes);
	}
	if (stream.destroyed) {
		writeHead(nodeRes, 500, "Internal Server Error", []);
		return endNodeResponse(nodeRes);
	}
	return new Promise((resolve) => {
		function cleanup() {
			stream.off("error", onEarlyError);
			stream.off("readable", onReadable);
			stream.off("end", onEnd);
			nodeRes.off("close", onResClose);
		}
		function onEarlyError() {
			cleanup();
			stream.destroy();
			writeHead(nodeRes, 500, "Internal Server Error", []);
			endNodeResponse(nodeRes).then(resolve);
		}
		function onReadable() {
			cleanup();
			if (nodeRes.destroyed) {
				stream.destroy();
				return resolve();
			}
			writeHead(nodeRes, status, statusText, headers);
			stream.on("error", onPipeDone);
			stream.on("close", onSourceClose);
			nodeRes.on("error", onPipeDone);
			nodeRes.on("finish", onPipeDone);
			nodeRes.on("close", onPipeDone);
			stream.pipe(nodeRes);
		}
		let pipeDone = false;
		function onPipeDone(error) {
			if (pipeDone) return;
			pipeDone = true;
			nodeRes.off("error", onPipeDone);
			nodeRes.off("finish", onPipeDone);
			nodeRes.off("close", onPipeDone);
			stream.unpipe(nodeRes);
			if (error) nodeRes.destroy(error);
			if (!stream.readableEnded) stream.destroy();
			resolve();
		}
		function onSourceClose() {
			stream.off("error", onPipeDone);
			stream.off("close", onSourceClose);
			if (!pipeDone && !stream.readableEnded && !nodeRes.writableEnded) onPipeDone(/* @__PURE__ */ new Error("Premature close"));
		}
		function onEnd() {
			cleanup();
			if (nodeRes.destroyed) return resolve();
			writeHead(nodeRes, status, statusText, headers);
			endNodeResponse(nodeRes).then(resolve);
		}
		function onResClose() {
			cleanup();
			stream.destroy();
			resolve();
		}
		stream.once("error", onEarlyError);
		stream.once("readable", onReadable);
		stream.once("end", onEnd);
		nodeRes.once("close", onResClose);
	});
}
function streamBody(stream, nodeRes) {
	if (nodeRes.destroyed) {
		stream.cancel().catch(() => {});
		return;
	}
	if (nodeRes.req?.method === "HEAD") {
		stream.cancel().catch(() => {});
		return endNodeResponse(nodeRes);
	}
	const reader = stream.getReader();
	function streamCancel(error) {
		reader.cancel(error).catch(() => {});
		if (error) nodeRes.destroy(error);
	}
	function streamHandle({ done, value }) {
		try {
			if (done) nodeRes.end();
			else if (nodeRes.write(value)) reader.read().then(streamHandle, streamCancel);
			else nodeRes.once("drain", () => reader.read().then(streamHandle, streamCancel));
		} catch (error) {
			streamCancel(error instanceof Error ? error : void 0);
		}
	}
	nodeRes.on("close", streamCancel);
	nodeRes.on("error", streamCancel);
	reader.read().then(streamHandle, streamCancel);
	return reader.closed.catch(streamCancel).finally(() => {
		nodeRes.off("close", streamCancel);
		nodeRes.off("error", streamCancel);
	});
}
var NodeRequestURL = class extends FastURL {
	constructor({ req, hops = 0 }) {
		const path = req.url || "/";
		const trusted = hops > 0;
		const forwardedHost = forwardedHopValue(req.headers["x-forwarded-host"], hops);
		let host = forwardedHost && isValidHost(forwardedHost) ? forwardedHost : void 0;
		if (!host) {
			host = req.headers.host || req.headers[":authority"];
			if (host && !isValidHost(host)) host = "_invalid_";
		}
		if (!host) {
			if (req.socket) host = `${req.socket.localFamily === "IPv6" ? "[" + req.socket.localAddress + "]" : req.socket.localAddress}:${req.socket?.localPort || "80"}`;
			else host = "localhost";
		}
		const forwardedProto = forwardedHopValue(req.headers["x-forwarded-proto"], hops);
		const protocol = req.socket?.encrypted || forwardedProto === "https" || trusted && req.headers[":scheme"] === "https" ? "https:" : "http:";
		if (path[0] === "/") {
			const qIndex = path.indexOf("?");
			super({
				protocol,
				host,
				pathname: qIndex === -1 ? path : path.slice(0, qIndex) || "/",
				search: qIndex === -1 ? "" : path.slice(qIndex) || ""
			});
		} else if (path === "*") super({
			protocol,
			host,
			pathname: "/*",
			search: ""
		});
		else {
			const target = URL.canParse(path) ? new URL(path) : void 0;
			if (target) {
				const targetHost = target.host;
				const targetPath = target.pathname;
				super({
					protocol,
					host: targetHost ? isValidHost(targetHost) ? targetHost : "_invalid_" : host,
					pathname: targetPath ? targetPath[0] === "/" ? targetPath : `/${targetPath}` : "/",
					search: target.search
				});
			} else super({
				protocol,
				host,
				pathname: "/",
				search: ""
			});
		}
	}
};
function hasAmbiguousPath(target) {
	const backslash = target.indexOf("\\");
	let dot = target.indexOf(".");
	let percent = target.indexOf("%");
	if (backslash === -1 && dot === -1 && percent === -1) return false;
	let first = backslash === -1 ? target.length : backslash;
	while (dot !== -1 && dot < first && !_isDotSegmentAt(target, dot)) dot = _nextAfterSlash(target, dot, ".");
	if (dot !== -1 && dot < first) first = dot;
	while (percent !== -1 && percent < first && !_isDotSegmentAt(target, percent)) percent = _nextAfterSlash(target, percent, "%");
	if (percent !== -1 && percent < first) first = percent;
	if (first === target.length) return false;
	const queryIndex = target.indexOf("?");
	return queryIndex === -1 || first < queryIndex;
}
function _nextAfterSlash(target, i, char) {
	const slash = target.indexOf("/", i + 1);
	return slash === -1 ? -1 : target.indexOf(char, slash + 1);
}
function _isDotSegmentAt(target, i) {
	if (target.charCodeAt(i - 1) !== 47) return false;
	let dots = 0;
	for (;;) {
		const c = target.charCodeAt(i);
		if (c === 46) i += 1;
		else if (c === 37 && target.charCodeAt(i + 1) === 50 && (target.charCodeAt(i + 2) | 32) === 101) i += 3;
		else break;
		if (++dots > 2) return false;
	}
	if (dots === 0) return false;
	if (i >= target.length) return true;
	const c = target.charCodeAt(i);
	return c === 47 || c === 63 || c === 35;
}
const _H1 = 1;
const _H2 = 2;
const _nonJoinedHeaders = /* @__PURE__ */ new Map([
	["age", _H1],
	["authorization", _H1],
	["content-length", _H1],
	["content-type", _H1],
	["etag", _H1],
	["expires", _H1],
	["from", _H1],
	["host", _H1],
	["if-modified-since", _H1],
	["if-unmodified-since", _H1],
	["last-modified", _H1],
	["location", _H1],
	["max-forwards", _H1],
	["proxy-authorization", _H1],
	["referer", _H1],
	["retry-after", _H1],
	["server", _H1],
	["user-agent", _H1],
	["access-control-allow-credentials", _H2],
	["access-control-max-age", _H2],
	["access-control-request-method", _H2],
	["content-encoding", _H2],
	["content-language", _H2],
	["content-location", _H2],
	["content-md5", _H2],
	["content-range", _H2],
	["date", _H2],
	["dnt", _H2],
	["if-match", _H2],
	["if-none-match", _H2],
	["if-range", _H2],
	["range", _H2],
	["tk", _H2],
	["upgrade-insecure-requests", _H2],
	["x-content-type-options", _H2]
]);
const _validHeaderNameRE = /^[!#$%&'*+\-.^_`|~\dA-Za-z]+$/;
function _isRepeated(rawHeaders, lowerName) {
	let seen = false;
	for (let i = 0; i < rawHeaders.length; i += 2) {
		const key = rawHeaders[i];
		if (key.length === lowerName.length && key.toLowerCase() === lowerName) {
			if (seen) return true;
			seen = true;
		}
	}
	return false;
}
const NodeRequestHeaders = /* @__PURE__ */ (() => {
	const NativeHeaders = globalThis.Headers;
	class Headers {
		#req;
		#headers;
		constructor(req) {
			this.#req = req;
		}
		static [Symbol.hasInstance](val) {
			return val instanceof NativeHeaders;
		}
		_adopt(headers) {
			this.#headers = headers;
		}
		get _headers() {
			if (!this.#headers) {
				const headers = new NativeHeaders();
				const rawHeaders = this.#req.rawHeaders;
				const len = rawHeaders.length;
				let cookie;
				for (let i = 0; i < len; i += 2) {
					const key = rawHeaders[i];
					if (key.charCodeAt(0) === 58) continue;
					const value = rawHeaders[i + 1];
					if (key.length === 6 && key.toLowerCase() === "cookie") {
						cookie = cookie === void 0 ? value : `${cookie}; ${value}`;
						continue;
					}
					headers.append(key, value);
				}
				if (cookie !== void 0) headers.append("cookie", cookie);
				this.#headers = headers;
			}
			return this.#headers;
		}
		get(name) {
			if (this.#headers) return this.#headers.get(name);
			const lower = name.toLowerCase();
			if (lower.charCodeAt(0) === 58) return this._headers.get(name);
			const value = this.#req.headers[lower];
			if (typeof value === "string") {
				const kind = _nonJoinedHeaders.get(lower);
				return kind !== void 0 && (kind === _H1 || this.#req.httpVersionMajor === 2) && _isRepeated(this.#req.rawHeaders, lower) ? this._headers.get(name) : value;
			}
			if (Array.isArray(value)) return value.join(", ");
			return lower !== "__proto__" && _validHeaderNameRE.test(name) ? null : this._headers.get(name);
		}
		has(name) {
			if (this.#headers) return this.#headers.has(name);
			const lower = name.toLowerCase();
			if (lower.charCodeAt(0) === 58) return this._headers.has(name);
			if (Object.hasOwn(this.#req.headers, lower)) return true;
			return lower !== "__proto__" && _validHeaderNameRE.test(name) ? false : this._headers.has(name);
		}
		getSetCookie() {
			if (this.#headers) return this.#headers.getSetCookie();
			const value = this.#req.headers["set-cookie"];
			return Array.isArray(value) ? value.slice() : value ? [value] : [];
		}
		entries() {
			return this._headers.entries();
		}
		[Symbol.iterator]() {
			return this.entries();
		}
	}
	lazyInherit(Headers.prototype, NativeHeaders.prototype, "_headers");
	Object.setPrototypeOf(Headers, NativeHeaders);
	Object.setPrototypeOf(Headers.prototype, NativeHeaders.prototype);
	return Headers;
})();
const kNativeRequest = /* @__PURE__ */ Symbol.for("srvx.nativeRequest");
function concatBuffers(chunks) {
	return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
}
function copyBytes(chunks) {
	let size = 0;
	for (const chunk of chunks) size += chunk.byteLength;
	const bytes = size >= 65536 ? new Uint8Array(Buffer.allocUnsafeSlow(size).buffer, 0, size) : new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}
function bodyUnusable() {
	return /* @__PURE__ */ new TypeError("Body is unusable: Body has already been read");
}
function abortError() {
	return new DOMException("The request was aborted.", "AbortError");
}
function erroredStream(error) {
	return new ReadableStream({ start(controller) {
		controller.error(error);
	} });
}
function isClientGone(req) {
	return req.aborted || !!req.errored || req.destroyed && !req.complete;
}
function isBodySourceFinished(req) {
	return isClientGone(req) || req.destroyed || req.readableEnded;
}
function lazyStream(create) {
	let reader;
	return new ReadableStream({
		async pull(controller) {
			reader ??= create().getReader();
			const { done, value } = await reader.read();
			if (done) controller.close();
			else controller.enqueue(value);
		},
		cancel(reason) {
			return (reader ??= create().getReader()).cancel(reason);
		}
	}, { highWaterMark: 0 });
}
const NodeRequest = /* @__PURE__ */ (() => {
	const NativeRequest = getNativeClass(kNativeRequest, globalThis.Request);
	const NativeResponse = getNativeClass(kNativeResponse, globalThis.Response);
	let lastContentType;
	let lastBlobType = "";
	class Request {
		runtime;
		waitUntil;
		#req;
		#url;
		#bodyStream;
		#bodyUsed = false;
		#request;
		#headers;
		#abortController;
		#maxRequestBodySize;
		#trustProxy;
		#ip;
		#ipResolved = false;
		#remoteAddress;
		#remoteResolved = false;
		#hops;
		constructor(ctx) {
			this.#req = ctx.req;
			this.#maxRequestBodySize = ctx.maxRequestBodySize;
			this.#trustProxy = ctx.trustProxy;
			this.runtime = {
				name: "node",
				node: ctx
			};
		}
		static [Symbol.hasInstance](val) {
			return val instanceof NativeRequest;
		}
		#remoteAddr() {
			if (!this.#remoteResolved) {
				this.#remoteResolved = true;
				this.#remoteAddress = this.#req.socket?.remoteAddress;
			}
			return this.#remoteAddress;
		}
		#resolveHops() {
			if (this.#hops === void 0) this.#hops = trustedHops(this.#trustProxy, this.#remoteAddr(), this.#req.headers["x-forwarded-for"]);
			return this.#hops;
		}
		get ip() {
			if (this.#ipResolved) return this.#ip;
			this.#ipResolved = true;
			return this.#ip = resolveClientIP(this.#trustProxy, this.#remoteAddr(), this.#req.headers["x-forwarded-for"]);
		}
		get method() {
			if (this.#request) return this.#request.method;
			return this.#req.method || "GET";
		}
		get _url() {
			return this.#url ||= new NodeRequestURL({
				req: this.#req,
				hops: this.#resolveHops()
			});
		}
		set _url(url) {
			this.#url = url;
		}
		get url() {
			if (this.#request) return this.#request.url;
			return this._url.href;
		}
		get headers() {
			return this.#headers ||= new NodeRequestHeaders(this.#req);
		}
		get _abortController() {
			if (!this.#abortController) {
				this.#abortController = new AbortController();
				const { req, res } = this.runtime.node;
				const abortController = this.#abortController;
				const abort = (err) => abortController.abort?.(err);
				if (res) {
					const onClose = () => {
						const reqError = req.errored;
						if (reqError) abort(reqError);
						else if (!res.writableEnded) abort();
					};
					res.once("close", onClose);
					if (res.destroyed || isClientGone(req)) onClose();
				} else {
					const onClose = () => {
						if (!req.complete || req.aborted) abort();
					};
					req.once("close", onClose);
					if (isClientGone(req)) onClose();
				}
			}
			return this.#abortController;
		}
		get signal() {
			return this.#request ? this.#request.signal : this._abortController.signal;
		}
		#hasBody() {
			const method = this.method;
			return method !== "GET" && method !== "HEAD";
		}
		get body() {
			if (this.#request) return this.#request.body;
			if (this.#bodyStream === void 0) {
				let stream = null;
				if (this.#hasBody() && !this.#bodyUsed) {
					if ("rawBody" in this.#req && Buffer.isBuffer(this.#req.rawBody)) stream = Readable.toWeb(Readable.from([this.#req.rawBody]));
					else if (isBodySourceFinished(this.#req)) stream = erroredStream(this.#bodyError());
					else {
						const maxRequestBodySize = this.#maxRequestBodySize;
						this.#bodyStream = lazyStream(() => {
							if (isBodySourceFinished(this.#req)) return erroredStream(this.#bodyError());
							const source = Readable.toWeb(this.#req);
							return maxRequestBodySize === void 0 ? source : limitBodyStream(source, maxRequestBodySize);
						});
						return this.#bodyStream;
					}
				}
				if (stream && this.#maxRequestBodySize !== void 0) stream = limitBodyStream(stream, this.#maxRequestBodySize);
				this.#bodyStream = stream;
			}
			return this.#bodyStream;
		}
		get bodyUsed() {
			if (this.#isBodyUsed()) return true;
			return this.#request ? this.#request.bodyUsed : false;
		}
		#isBodyUsed() {
			if (!this.#bodyUsed && this.#bodyStream && Readable.isDisturbed(this.#bodyStream)) this.#bodyUsed = true;
			return this.#bodyUsed;
		}
		#bodyError() {
			const signal = this._abortController.signal;
			if (signal.aborted) return signal.reason;
			return this.#req.errored || (isClientGone(this.#req) ? abortError() : bodyUnusable());
		}
		#readBuffered() {
			if ("rawBody" in this.#req && Buffer.isBuffer(this.#req.rawBody)) return readBody$2(this.#req, this.#maxRequestBodySize);
			if (isBodySourceFinished(this.#req)) return Promise.reject(this.#bodyError());
			return readBody$2(this.#req, this.#maxRequestBodySize);
		}
		text() {
			if (this.#isBodyUsed()) return Promise.reject(bodyUnusable());
			if (this.#request) return this.#request.text();
			if (!this.#hasBody()) return Promise.resolve("");
			this.#bodyUsed = true;
			if (this.#bodyStream !== void 0) try {
				return new Response(this.#bodyStream).text();
			} catch (error) {
				return Promise.reject(error);
			}
			return this.#readBuffered().then((chunks) => concatBuffers(chunks).toString());
		}
		json() {
			if (this.#isBodyUsed()) return Promise.reject(bodyUnusable());
			if (this.#request) return this.#request.json();
			if (!this.#hasBody()) return Promise.resolve().then(() => JSON.parse(""));
			this.#bodyUsed = true;
			if (this.#bodyStream !== void 0) try {
				return new Response(this.#bodyStream).json();
			} catch (error) {
				return Promise.reject(error);
			}
			return this.#readBuffered().then((chunks) => JSON.parse(concatBuffers(chunks).toString()));
		}
		arrayBuffer() {
			return this.#readDirect("arrayBuffer", (chunks) => copyBytes(chunks).buffer);
		}
		bytes() {
			return this.#readDirect("bytes", copyBytes);
		}
		blob() {
			return this.#readDirect("blob", (chunks) => {
				const parts = chunks;
				const contentType = this.headers.get("content-type");
				if (contentType === null) return new Blob(parts);
				if (contentType === lastContentType) return new Blob(parts, { type: lastBlobType });
				return new NativeResponse(null, { headers: { "content-type": contentType } }).blob().then(({ type }) => {
					lastContentType = contentType;
					lastBlobType = type;
					return new Blob(parts, { type });
				});
			});
		}
		formData() {
			return this.#consumeNative("formData");
		}
		#readDirect(method, convert) {
			if (this.#request || this.#bodyStream !== void 0 || !this.#hasBody()) return this.#consumeNative(method);
			if (this.#bodyUsed) return Promise.reject(bodyUnusable());
			this.#bodyUsed = true;
			return this.#readBuffered().then(convert);
		}
		#consumeNative(method) {
			if (this.#isBodyUsed()) return Promise.reject(bodyUnusable());
			try {
				return this._request[method]();
			} catch (error) {
				return Promise.reject(error);
			}
		}
		get _request() {
			if (!this.#request) {
				const body = this.#isBodyUsed() ? null : this.body;
				this.#request = new NativeRequest(this.url, {
					method: this.method,
					headers: this.headers,
					signal: this._abortController.signal,
					body,
					duplex: body ? "half" : void 0
				});
				this.#headers._adopt(this.#request.headers);
				this.#bodyStream = void 0;
			}
			return this.#request;
		}
	}
	lazyInherit(Request.prototype, NativeRequest.prototype, "_request");
	Object.setPrototypeOf(Request.prototype, NativeRequest.prototype);
	return Request;
})();
function readBody$2(req, maxRequestBodySize) {
	if ("rawBody" in req && Buffer.isBuffer(req.rawBody)) {
		if (maxRequestBodySize !== void 0 && req.rawBody.length > maxRequestBodySize) return Promise.reject(createBodyTooLargeError(maxRequestBodySize));
		return Promise.resolve([req.rawBody]);
	}
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		const cleanup = () => {
			req.off("data", onData);
			req.off("end", onEnd);
			req.off("error", onError);
			req.off("close", onClose);
		};
		const onData = (chunk) => {
			if (maxRequestBodySize !== void 0) {
				size += chunk.length;
				if (size > maxRequestBodySize) {
					cleanup();
					req.pause?.();
					reject(createBodyTooLargeError(maxRequestBodySize));
					return;
				}
			}
			chunks.push(chunk);
		};
		const onError = (err) => {
			cleanup();
			reject(err);
		};
		const onEnd = () => {
			cleanup();
			if (isClientGone(req)) {
				reject(req.errored || abortError());
				return;
			}
			resolve(chunks);
		};
		const onClose = () => {
			cleanup();
			reject(req.errored || abortError());
		};
		req.on("data", onData).once("end", onEnd).once("error", onError).once("close", onClose);
	});
}
function toNodeHandler$1(handler, options) {
	if (handler.__nodeHandler) return handler.__nodeHandler;
	function convertedNodeHandler(nodeReq, nodeRes) {
		if (nodeReq.url && hasAmbiguousPath(nodeReq.url)) {
			nodeRes.statusCode = 400;
			nodeRes.end();
			return;
		}
		const res = handler(new NodeRequest({
			req: nodeReq,
			res: nodeRes,
			maxRequestBodySize: options?.maxRequestBodySize,
			trustProxy: options?.trustProxy
		}));
		return typeof res?.then === "function" ? res.then((resolvedRes) => send(nodeRes, resolvedRes)) : send(nodeRes, res);
	}
	convertedNodeHandler.__fetchHandler = handler;
	assignFnName(convertedNodeHandler, handler, " (converted to Node handler)");
	return convertedNodeHandler;
}
function send(nodeRes, webRes) {
	return sendNodeResponse(nodeRes, webRes).catch((error) => handleSendError(nodeRes, error));
}
function assignFnName(target, source, suffix) {
	if (source.name) try {
		Object.defineProperty(target, "name", { value: `${source.name}${suffix}` });
	} catch {}
}
// node_modules/.pnpm/rou3@1.0.0/node_modules/rou3/dist/index.mjs
const NullProtoObj = /* @__PURE__ */ (() => {
	const e = function() {};
	return e.prototype = Object.create(null), Object.freeze(e.prototype), e;
})();
function createRouter() {
	return {
		root: { key: "" },
		static: new NullProtoObj()
	};
}
const UNNAMED_GROUP_PREFIX = "__rou3_unnamed_";
const ESCAPED_GROUP_PREFIX = "__rou3_esc_";
function toUnnamedGroupKey(key) {
	return typeof key === "string" ? toGroupName(key) : `${UNNAMED_GROUP_PREFIX}${key}`;
}
function toGroupName(name) {
	return /^(?!__rou3_|_\d)[A-Za-z_]\w*$/.test(name) ? name : ESCAPED_GROUP_PREFIX + name.replace(/[_-]/g, (c) => c === "_" ? "__" : "_h");
}
function fromGroupName(key) {
	if (key.charCodeAt(0) !== 95) return key;
	if (key.startsWith("__rou3_esc_")) return key.slice(11).replace(/__|_h/g, (c) => c === "__" ? "_" : "-");
	return key.startsWith("__rou3_unnamed_") ? key.slice(15) : key;
}
function emptyParam(m, segments) {
	const pMap = m.paramsMap;
	const params = pMap && getMatchParams(segments, pMap, m.suffix);
	return !!pMap?.some(([, name, , empty]) => !empty && name > ":" && /(^|\/)(\/|$)/.test(params[name]));
}
function matchesZero(m) {
	const last = m.paramsMap[m.paramsMap.length - 1];
	return last[2] || !!last[3] && !last[5];
}
function normalizePath(path) {
	if (!path.includes("/.")) return path;
	const r = [];
	let s = "";
	for (s of path.split("/")) if (s === ".") continue;
	else if (s === "..") {
		if (r.length > 1) r.pop();
	} else r.push(s);
	if (s === "." || s === "..") r.push("");
	return r.join("/") || "/";
}
function splitPath(path) {
	const s = path.split("/");
	s.shift();
	return s;
}
function methodEntries(methods, method, reverse) {
	let own = methods[method];
	let any = method ? methods[""] : void 0;
	if (reverse) {
		own &&= own.slice().reverse();
		any &&= any.slice().reverse();
	}
	return own && any ? any.concat(own) : own || any;
}
function reverseVariants(entries) {
	let out;
	for (let i = 0, j; i < entries.length; i = j) {
		const token = entries[i].variants;
		for (j = i + 1; token && entries[j]?.variants === token; j++);
		if (j - i > 1) (out ??= entries.slice()).splice(i, j - i, ...entries.slice(i, j).reverse());
	}
	return out || entries;
}
function setParam(params, key, value, join) {
	params[key] = join && params[key] !== void 0 ? params[key] + "/" + value : value;
}
function getMatchParams(segments, paramsMap, suffix, slash) {
	const params = new NullProtoObj();
	const end = suffix ? segments.length - suffix[1] : segments.length;
	for (const [index, name, optional, , , join] of paramsMap) {
		if (~index >= end && (optional || !slash)) continue;
		const segment = index < 0 ? segments.slice(~index, end).join("/") : segments[suffix && index > suffix[0] ? index - suffix[0] - 1 + end : index];
		if (typeof name === "string") {
			setParam(params, name, segment, join);
			if (index < 0 && optional && !join) params._ = segment;
		} else {
			const match = segment.match(name);
			if (match) {
				for (const key in match.groups) if (match.groups[key] !== void 0) setParam(params, fromGroupName(key), match.groups[key], join);
			}
		}
	}
	return params;
}
function encodeEscapes(path) {
	if (!path.includes("\\")) return path;
	return path.replace(/\\([:(){}\\])/g, (_, c) => "�" + ESCAPABLE.indexOf(c));
}
function decodeEscapes(segment, prefix) {
	return segment.replace(/\uFFFD([0-5])/g, (_, i) => prefix + ESCAPABLE[i]);
}
const ESCAPABLE = ":(){}\\";
function segmentKey(segment) {
	if (segment === "*" || segment.startsWith("**")) return 2;
	if (segment.includes(":") || segment.includes("(") || segmentWildcards(segment).length > 0) return 1;
	if (segment.includes("\\")) segment = segment.replace(/\\([\s\S])/g, "$1");
	if (segment.includes("�")) segment = decodeEscapes(segment, "");
	return encodeLiteral(segment);
}
function encodeLiteral(text) {
	return /[\0- "#<>?^`{}\x7F-\uFFFC]/.test(text) ? text.replace(/[\0- "#<>?^`{}\x7F-\uFFFC]+/g, (run) => encodeURIComponent(run.replace(/[\uD800-\uDFFF]/gu, "�"))) : text;
}
function checkConstraints(route) {
	if (!/[\t\n\r\\({}\uFFFD-\uFFFF]/.test(route)) return;
	if (/[\t\n\r\uFFFD-\uFFFF]/.test(route)) invalidSyntax("a tab, LF, CR (use %09, %0A, %0D) or U+FFFD-U+FFFF char", route);
	let s = route.replace(/\\([^/])/g, (_, c) => c > "0" && c <= "9" ? "\0" : "_");
	while (s !== (s = s.replace(/\([^()/]*\)/g, (group) => {
		if (/[$^]|^\(\?<?[=!]/.test(group.replace(/\[[^\]]*\]/g, "")) || group.includes("\0")) invalidSyntax("an anchor, look-around, backreference or capturing group in a constraint", route);
		if (classSetOp(group)) invalidSyntax("a `--` / `&&` in a class of a constraint", route);
		return group[1] === "?" && group[2] !== "<" ? "" : "\0";
	})));
	if (s.includes("(")) throw new Error(`rou3: a \`(\` must close in its own segment, escape a literal one as \`\\(\` (${route})`);
	if (s.includes("\\")) invalidSyntax("a `\\` must escape a char of its segment", route);
	if (/[{}]/.test(s.replace(/\{[^{}]*\}/g, ""))) invalidSyntax("unbalanced or nested `{}`", route);
}
function classSetOp(s) {
	let found = false;
	while (!found && /--|&&/.test(s) && s !== (s = s.replace(/\[[^[\]]*\]/g, (k) => {
		found ||= /--|&&/.test(k);
		return "_";
	})));
	return found;
}
function starGroups(path) {
	if (!path.includes("(.*)")) return [path];
	let count = 0;
	let unnamed;
	return [path.replace(/\\[\s\S]|(:[A-Za-z_]\w*)?\((?!\?)(\.\*\)(?!\*))?/g, (m, name, star, at) => {
		if (m[0] === "\\" || !star) {
			if (m[0] === "(") count++;
			return m;
		}
		if (name) {
			const k = count;
			unnamed = (index) => index === k ? name.slice(1) : index > k ? index - 1 : index;
		} else count++;
		return /(^|[^\\])(\\\\)*([)*}?]|:[A-Za-z_]\w*)\{?$/.test(path.slice(0, at)) ? "￿*" : "*";
	}), unnamed];
}
function absolutePattern(path) {
	return /^[/{]/.test(path) ? path : `/${path}`;
}
function dotSegments(path) {
	if (!DOT_SEGMENT.test(path)) return path;
	const s = path.split("/");
	const out = [s[0]];
	let dot = false;
	for (let i = 1; i < s.length; i++) {
		const m = /^(?:\.|%2e)(\.|%2e)?$/i.exec(s[i]);
		if (m) {
			if (m[1] && (out.length > 1 || out[0]) && !isText(out.pop())) invalidSyntax(DOT_SEGMENT_NEXT_TO, path);
			dot = true;
			continue;
		}
		if (dot && /^[:*(]/.test(s[i])) invalidSyntax(DOT_SEGMENT_NEXT_TO, path);
		out.push(s[i]);
		dot = false;
	}
	if (dot) out.push("");
	return out.join("/");
}
const isText = (segment) => typeof segmentKey(segment = encodeEscapes(segment)) === "string" && !/[{}]|(^|[^\\])\?/.test(segment);
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?=\/|$)/i;
const DOT_SEGMENT_NEXT_TO = "`.` / `..` segment next to a param, catch-all or group";
function invalidSyntax(what, route) {
	throw new Error(`rou3: ${what} (${route})`);
}
const MISPLACED_MODIFIER = "misplaced `?` / `+` / `*`: `?` follows `:name` or `:name(…)`, `+` / `*` a whole-segment `:name`, none a catch-all (`(.*)` too); escape a literal one with `\\`";
const PARAM_MODIFIER = /^(.*)(:[A-Za-z_]\w*(?:\([^)]*\))?)([?+*])$/;
function expandModifiers(segments, input) {
	for (let i = 0; i < segments.length; i++) {
		const last = segments[i].charCodeAt(segments[i].length - 1);
		if (last !== 63 && last !== 43 && last !== 42) continue;
		const m = segments[i].match(PARAM_MODIFIER);
		if (!m) continue;
		const pre = segments.slice(0, i);
		const suf = segments.slice(i + 1);
		const without = "/" + pre.concat(m[1] || [], suf).join("/");
		if (m[3] === "?" && m[1] !== "**") {
			if (typeof segmentKey(m[1]) !== "string") continue;
			return ["/" + pre.concat(m[1] + m[2], suf).join("/"), without];
		}
		if (m[1] || m[2].includes("(")) invalidSyntax(MISPLACED_MODIFIER, input);
		const wc = "/" + pre.concat("**" + m[2], suf).join("/");
		return m[3] === "+" ? [wc] : [wc, without];
	}
}
function splitStar(segments, input) {
	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i];
		const at = segment.startsWith("**") || segment === "*" ? [] : segmentWildcards(segment);
		if (at.length === 0) continue;
		for (let j = i + 1; j < segments.length && at.length === 1; j++) if (!segments[j].startsWith("**") && segments[j] !== "*") at.push(...segmentWildcards(segments[j]));
		if (at.length > 1) {
			if (at.some((x, k) => at[k + 1] === x + 1)) invalidSyntax(MISPLACED_MODIFIER, input);
			oneCatchAll(input);
		}
		const pre = segments.slice(0, i);
		const post = segments.slice(i + 1);
		const head = segment.slice(0, at[0]);
		const tail = segment.slice(at[0] + 1);
		if (!head) return [
			[pre.concat("**", segment, post)],
			i,
			false
		];
		if (!tail) return [
			[pre.concat(segment, "**", post), segments],
			i + 1,
			true
		];
		return [
			[pre.concat(head + "*", "**", "*" + tail, post), segments],
			i + 1,
			true
		];
	}
}
function oneCatchAll(input) {
	throw new Error(`rou3: a route can have only one \`*\`, \`**\`, \`:name+\` or \`:name*\` (${input})`);
}
function splitRoute(path) {
	const s = splitPath(path);
	while (s[s.length - 1] === "") s.pop();
	if (path.includes("**")) {
		for (let i = 0; i < s.length; i++) if (/^\*\*[^:{}]/.test(s[i])) s.splice(i, 1, ...s[i][2] === "*" ? ["**", s[i].slice(2)] : [s[i].slice(1)]);
	}
	return s;
}
function expandedRouteId(path) {
	if (path.charCodeAt(0) !== 47) return `{${expandedRouteId(`/${path}`)}`;
	return "/" + splitRoute(encodeEscapes(path)).map((segment) => {
		const key = segmentKey(segment);
		return typeof key === "string" ? key : segment;
	}).join("/");
}
function addName(names, name, input) {
	if (names.includes(name) || !/^[A-Za-z_]\w*$/.test(name)) invalidSyntax(`${names.includes(name) ? "duplicate" : "invalid"} param name "${decodeEscapes(name.replace(/\\(?=[\w$\x80-\ufffc])(?![^(]*\))/g, ""), "\\")}"`, input);
	names.push(name);
	return name;
}
function segmentWildcards(segment) {
	const at = [];
	let depth = 0;
	for (let i = 0; i < segment.length; i++) {
		const ch = segment.charCodeAt(i);
		if (ch === 92) i++;
		else if (ch === 40) depth++;
		else if (ch === 41 && depth > 0) depth--;
		else if (ch === 42 && depth === 0) at.push(i);
	}
	return at;
}
function scanFirstGroup(path) {
	let i = 0;
	let depth = 0;
	for (; i < path.length; i++) {
		const c = path.charCodeAt(i);
		if (c === 92) i++;
		else if (c === 40) depth++;
		else if (c === 41 && depth > 0) depth--;
		else if (c === 123 && depth === 0) break;
	}
	if (i >= path.length) return;
	let j = i + 1;
	depth = 0;
	for (; j < path.length; j++) {
		const c = path.charCodeAt(j);
		if (c === 92) j++;
		else if (c === 40) depth++;
		else if (c === 41 && depth > 0) depth--;
		else if (c === 125 && depth === 0) break;
	}
	if (j >= path.length) return;
	const mod = path[j + 1];
	const hasMod = mod === "?" || mod === "+" || mod === "*";
	return [
		path.slice(0, i),
		path.slice(i + 1, j).replace(NAME_CHAR, "\\$&"),
		path.slice(j + (hasMod ? 2 : 1)).replace(NAME_CHAR, "\\$&"),
		hasMod ? mod : void 0
	];
}
const NAME_CHAR = /^[\w$\x80-￼]/;
function expandGroupDelimiters(path, input = path) {
	if (!path.includes("{")) return;
	const group = scanFirstGroup(path);
	if (!group) return;
	const [pre, body, suf, mod] = group;
	if (mod === "+" || mod === "*") invalidSyntax(`unsupported \`{}${mod}\``, input);
	if (mod === "?" && /^(?!\*\*)./.test(pre.slice(pre.lastIndexOf("/") + 1)) && /^:[A-Za-z_]\w*(\([^)]*\))?$/.test(body) && (!suf || suf[0] === "/")) return [pre + body + "?" + suf];
	const full = joinGroup(joinGroup(pre, body, input), suf, input);
	const expanded = mod ? [full, joinGroup(pre, suf, input)] : [full];
	if (expanded.some((e) => DOT_SEGMENT.test(e))) invalidSyntax(DOT_SEGMENT_NEXT_TO, input);
	if (pre) return expanded;
	if (mod && body.charCodeAt(0) === 47 && suf && !/^\{?\//.test(suf)) invalidSyntax("text after a leading `{/...}?`", input);
	return expanded.map(absolutePattern);
}
function joinGroup(a, b, input) {
	const m = /(?<!\\)(\\\\)*((?<!\*\*):\w+|\([^/]*[^\\]\)|\*)([(?+*\uFFFF])$/.exec(a + b[0]);
	if (m) {
		if (m[3] === "￿") return a + b;
		if (m[3] > "(") invalidSyntax(MISPLACED_MODIFIER, input);
		if (m[2] > "*") a += "([^\\x2f]+?)";
	}
	return a + (b.charCodeAt(0) === 65535 ? b.slice(1) : b);
}
function getParamRegexp(segment, unnamedStart, names, input, groupKey = toUnnamedGroupKey) {
	let _i = unnamedStart;
	let _o;
	let _s = "", _d = 0, _e = -1, _g = 0, _r = 0;
	const _c = [];
	for (let j = 0; j < segment.length; j++) {
		const c = segment.charCodeAt(j);
		if (_d === 0) {
			if (c === 65535) {
				_s += "￿";
				continue;
			}
			if (c === 58) _e = j + 1 + addName(names, /^[\w$\x80-\ufffc]*/.exec(segment.slice(j + 1))[0], input).length;
			else if (c === 40 && /[?)]/.test(segment[j + 1])) invalidSyntax("empty or `(?` group", input);
			else if (c === 63 || c === 43 || c === 42 && j === _e) {
				if (c === 63 && j === segment.length - 1 && PARAM_MODIFIER.test(segment)) {
					_s += "?";
					_r--;
					continue;
				}
				invalidSyntax(MISPLACED_MODIFIER, input);
			} else if (c === 42) {
				_e = j + 1;
				_s += "([^/]*)";
				_r--;
				continue;
			}
		} else if (c === 58) {
			_s += "￾:";
			continue;
		}
		if (c === 40) {
			if (_d++ === 0) _g = j;
		} else if (c === 41 && _d > 0) {
			if (--_d === 0) {
				_e = j + 1;
				const p = segment.slice(_g + 1, j);
				if (p !== "[^\\x2f]+?") _c.push(p);
			}
		} else if (_d === 0 && c === 65533 && /[34]/.test(segment[j + 1])) {
			_s += encodeLiteral("{}"[+segment[++j] - 3]);
			_r += 768;
			continue;
		} else if (_d === 0 && /[\0- "#$).<>?[-^`{-}\x7F-\uFFFC]/.test(segment[j])) {
			const esc = c === 92 && j + 1 < segment.length ? 1 : 0;
			const ch = segment.slice(j + esc, j + esc + (segment.codePointAt(j + esc) > 65535 ? 2 : 1));
			const encoded = encodeLiteral(ch);
			j += esc + ch.length - 1;
			_s += encoded !== ch ? encoded : esc && ch !== "*" ? "￾" + ch : "\\" + ch;
			_r += encoded.length * 256;
			continue;
		}
		if (_d === 0 && j >= _e && segment.charCodeAt(j - 1) !== 65533) _r += 256;
		_s += segment[j];
	}
	const regex = decodeEscapes(_s.replace(/(?<!\uFFFE):([A-Za-z_]\w*)(?:\(([^)]*)\))?(\?$)?/g, (m, id, p, o, i, s) => {
		const group = `(?<${toGroupName(id)}>${p && (p != "[^\\x2f]+?" || !/[(\uFFFF]/.test(s[i + m.length])) ? p : "[^/]+?"})`;
		return o ? (_o = id, `(?:${group})?`) : group;
	}).replace(/\((?![?<])/g, () => `(?<${groupKey(_i++)}>`), "￾").replace(/\uFFFE([\s\S])|\uFFFF/g, (_, c = "") => /[.*+?^${}()|[\]\\]/.test(c) ? `\\${c}` : c);
	const regexp = new RegExp(`^${regex}$`);
	for (const p of _c) _r += new RegExp(`^(?:${decodeEscapes(p, "\\")})$`).test("") ? -1 : 1;
	return [
		regexp,
		_i,
		_o,
		_r
	];
}
function linearRegExp(regexp) {
	let source = regexp.source;
	if (!source.includes("[^/]+?)")) return regexp;
	let head = "";
	source = source.replace(/(\(\?<\w+>\[\^\/\]\*\))((?:\\[\s\S]|[^\\()]|(?:\(\?:)?\(\?<\w+>\[\^\/\]\+\?\)(?:\)\?)?)*)\$$/, (all, star, rest) => {
		if (!rest.includes("+?")) return all;
		head = `(?=[^/]*$(?<=(${rest.replace(/((?:\\[\s\S]|[^\\()])+)(?=\()|(\(\?:)?\(\?<\w+>\[\^\/\]\+\?\)(?:\)\?)?/g, (_, L, opt) => L ? L + upTo(L, true) : opt ? "" : "[^/]")})))`;
		return `${star}(?=\\1$)${rest}$`;
	});
	source = source.replace(/\[\^\/\]\+\?\)((?:\\[\s\S]|[^\\()])*)(?=(?:\(\?:)?\(\?<\w+>\[\^\/\](?:\+\?|\*)\))/g, (_, L) => `[^/]${L && upTo(L)})${L}`);
	return source === regexp.source ? regexp : new RegExp(`^${head}${source.slice(1)}`);
}
const upTo = (L, back) => L.replace(/^\\/, "").length < 2 ? `[^/${L}]*` : back ? `(?:[^/](?<!${L}))*` : `(?:(?!${L})[^/])*`;
function addRoute(ctx, method = "", path, data) {
	method = method.toUpperCase();
	path = absolutePattern(path);
	checkConstraints(path);
	const resolved = dotSegments(path);
	const [route, unnamed] = starGroups(resolved);
	variants = void 0;
	_add(ctx, method, route, data, unnamed && expandedRouteId(resolved), path, unnamed);
}
let variants;
function _add(ctx, method, path, data, route, input = path, unnamed = same) {
	const groupExpanded = expandGroupDelimiters(path, input);
	if (groupExpanded) {
		if (groupExpanded[1] !== void 0) {
			route ??= expandedRouteId(path);
			variants ??= {};
		}
		_add(ctx, method, groupExpanded[0], data, route, input, unnamed);
		if (groupExpanded[1] !== void 0) _add(ctx, method, groupExpanded[1], data, route, input, /[*(]/.test(path) ? skipGroup(path, input, unnamed) : unnamed);
		return 0;
	}
	path = encodeEscapes(path);
	const segments = splitRoute(path);
	const expanded = expandModifiers(segments, input);
	if (expanded) {
		route ??= expandedRouteId(path);
		variants ??= {};
		let count = 0;
		for (const p of expanded) count = _add(ctx, method, p, data, route, input, unnamed);
		return count;
	}
	const star = path.includes("*");
	const split = star ? splitStar(segments, input) : void 0;
	if (split) {
		const [routes, join, head] = split;
		if (routes.length > 1) {
			route ??= expandedRouteId(path);
			variants ??= {};
		}
		let count = 0;
		for (const r of routes) count = _insert(ctx, method, r, data, route, input, unnamed, star, r === segments ? -1 : join, head);
		return count;
	}
	return _insert(ctx, method, segments, data, route, input, unnamed, star);
}
function _insert(ctx, method, segments, data, route, input, unnamed, star, join = -1, head) {
	let node = ctx.root;
	let _unnamedParamIndex = 0;
	const paramsMap = [];
	const paramsRegexp = [];
	let rank = 0;
	const names = [];
	let named = false;
	const captureKey = (n) => {
		const k = unnamed(n);
		if (typeof k === "string" && !named) {
			named = true;
			addName(names, k, input);
		}
		return k;
	};
	let suffix;
	let wildcardIndex = -1;
	const trail = star ? [] : void 0;
	for (let i = 0; i < segments.length; i++) {
		let segment = segments[i];
		const key = segmentKey(segment);
		if (key === 2) {
			if (suffix) oneCatchAll(input);
			trail?.push(node);
			if (!node.wildcard) node.wildcard = { key: "**" };
			node = node.wildcard;
			const empty = segment.length === 1 || i === join;
			paramsMap.push([
				-(i + 1),
				i === join ? String(captureKey(head ? _unnamedParamIndex - 1 : _unnamedParamIndex++)) : segment.length === 2 ? (addName(names, "_", input), String(unnamed(_unnamedParamIndex++))) : empty ? String(captureKey(_unnamedParamIndex++)) : addName(names, segment.slice(3), input),
				segment.length === 2 && !(i === join && segments[i + 1]?.charCodeAt(0) !== 42),
				empty,
				void 0,
				i === join
			]);
			if (i === segments.length - 1) break;
			suffix = [];
			wildcardIndex = i;
			continue;
		}
		if (key === 1) {
			if (suffix) suffix.push(1);
			else {
				trail?.push(node);
				if (!node.param) node.param = { key: "*" };
				node = node.param;
			}
			if (!/^:[A-Za-z_]\w*$/.test(segment)) {
				const tail = i === join + 1 && segment.charCodeAt(0) === 42;
				const [source, nextIndex, inPlace, segmentRank] = getParamRegexp(segment, _unnamedParamIndex - (tail ? 1 : 0), names, input, (n) => toUnnamedGroupKey(captureKey(n)));
				_unnamedParamIndex = nextIndex;
				const regexp = paramsRegexp[i] = linearRegExp(source);
				rank += segmentRank;
				if (!suffix) node.hasRegexParam = true;
				paramsMap.push([
					i,
					regexp,
					false,
					/^(?!(?:[\s\S]*:\w+(?![\w?])){2})(?:\*|:[A-Za-z_]\w*)+\??$/.test(segment),
					inPlace,
					tail
				]);
			} else paramsMap.push([
				i,
				addName(names, segment.slice(1), input),
				false
			]);
			continue;
		}
		if (segment.includes("?") && /(^|[^\\])\?/.test(segment)) invalidSyntax(MISPLACED_MODIFIER, input);
		segment = segments[i] = key;
		if (suffix) {
			suffix.push(segment);
			continue;
		}
		trail?.push(node);
		const child = node.static?.[segment];
		if (child) node = child;
		else {
			const staticNode = { key: segment };
			if (!node.static) node.static = new NullProtoObj();
			node.static[segment] = staticNode;
			node = staticNode;
		}
	}
	if (suffix) {
		for (const n of trail) n.hasSuffix = true;
		node = node.suffix ??= { key: "" };
		for (let j = suffix.length - 1; j >= 0; j--) {
			const edge = suffix[j];
			if (edge === 1) node = node.param ??= { key: "*" };
			else node = (node.static ??= new NullProtoObj())[edge] ??= { key: edge };
		}
	}
	const hasParams = paramsMap.length > 0;
	const key = "/" + segments.join("/");
	const methods = node.methods ??= new NullProtoObj();
	(methods[method] ??= []).push({
		data: data ?? null,
		paramsRegexp,
		paramsMap: hasParams ? paramsMap : void 0,
		route: route ?? key,
		suffix: suffix && [wildcardIndex, suffix.length],
		variants,
		rank: rank / 2 ** 32
	});
	if (!hasParams) ctx.static[segments.length > 0 ? key : ""] = node;
	return _unnamedParamIndex;
}
const same = (index) => index;
function skipGroup(path, input, unnamed = same) {
	const [pre, body] = scanFirstGroup(path);
	if (!/[*(]/.test(body) && !pre.endsWith("*")) return unnamed;
	const count = (p) => _add(createRouter(), "", p, void 0, void 0, input);
	const before = count(pre);
	const skip = count(absolutePattern(joinGroup(pre, body, input))) - before;
	return skip ? (index) => unnamed(index < before ? index : index + skip) : unnamed;
}
function collectSuffix(node, method, segments, start, pos, matches, reverse) {
	const match = node.methods && methodEntries(node.methods, method, reverse);
	if (match) {
		const end = pos + 1;
		const weighted = [];
		for (const m of reverse ? match : reverseVariants(match)) {
			const w = m.suffix[0];
			let weight = 0;
			for (const [index, , optional, empty] of m.paramsMap) if (index < 0 && !optional) weight = end > start ? empty ? 2 : 4 : -1;
			const regexps = m.paramsRegexp;
			for (let i = 0; i < regexps.length && weight >= 0; i++) if (regexps[i]) weight = regexps[i].test(segments[i > w ? i - w - 1 + end : i]) ? weight + (m.paramsMap.find((e) => e[0] === i)[3] ? 1 : 4) : -1;
			if (weight >= 0) weighted.push([m, weight + m.rank]);
		}
		for (const [m] of weighted.sort((a, b) => a[1] - b[1])) matches.push(m);
	}
	if (pos >= start) {
		if (node.param) collectSuffix(node.param, method, segments, start, pos - 1, matches, reverse);
		const staticChild = node.static?.[segments[pos]];
		if (staticChild) collectSuffix(staticChild, method, segments, start, pos - 1, matches, reverse);
	}
}
function hasSuffixMatch(node, method, segments, index) {
	const trie = node.wildcard?.suffix;
	if (trie && (trie.param || trie.static?.[segments[segments.length - 1]])) {
		const matches = [];
		collectSuffix(trie, method, segments, index, segments.length - 1, matches);
		if (matches.length > 0) return true;
	}
	if (index < segments.length) {
		const staticChild = node.static?.[segments[index]];
		if (staticChild?.hasSuffix && hasSuffixMatch(staticChild, method, segments, index + 1)) return true;
		if (node.param?.hasSuffix && hasSuffixMatch(node.param, method, segments, index + 1)) return true;
	}
	return false;
}
function rankFromEnd(matches, segments) {
	const n = segments.length;
	return matches.sort((a, b) => {
		for (let p = n - 1; p >= 0; p--) {
			const x = kindAt(a, n, p);
			const y = kindAt(b, n, p);
			if (x < 0 && y < 0) p = ~Math.min(x, y);
			else if (Math.max(x, 0) !== Math.max(y, 0)) return Math.max(x, 0) - Math.max(y, 0);
		}
		return 0;
	});
}
function kindAt(m, n, p) {
	const suffix = m.suffix;
	const end = suffix ? n - suffix[1] : n;
	for (const [index, name, , plain] of m.paramsMap || []) if (index < 0) {
		if (p >= ~index && p < end) return index;
	} else if ((suffix && index > suffix[0] ? index - suffix[0] - 1 + end : index) === p) return typeof name === "string" || plain ? 0 : 2;
	return 3;
}
function _findRanked(ctx, method, segments, reverse) {
	let matches = _findAll(ctx.root, method, segments, 0, [], reverse);
	if (segments.includes("")) matches = matches.filter((m) => !emptyParam(m, segments));
	if (ctx.root.hasSuffix && matches.some((m) => m.suffix)) rankFromEnd(matches, segments);
	return matches;
}
function _findAll(node, method, segments, index, matches = [], reverse) {
	const segment = segments[index];
	if (node.wildcard) {
		const match = node.wildcard.methods && methodEntries(node.wildcard.methods, method, reverse);
		if (match) pushSorted(matches, index < segments.length ? match : match.filter((m) => matchesZero(m)), reverse);
		if (node.wildcard.suffix) collectSuffix(node.wildcard.suffix, method, segments, index, segments.length - 1, matches, reverse);
	}
	if (node.param && index < segments.length) {
		const start = matches.length;
		_findAll(node.param, method, segments, index + 1, matches, reverse);
		if (node.param.hasRegexParam) {
			for (let r = matches.length - 1; r >= start; r--) if (matches[r].paramsRegexp[index]?.test(segment) === false) matches.splice(r, 1);
		}
	}
	if (index < segments.length) {
		const staticChild = node.static?.[segment];
		if (staticChild) _findAll(staticChild, method, segments, index + 1, matches, reverse);
	}
	if (index === segments.length && node.methods) {
		const match = methodEntries(node.methods, method, reverse);
		if (match) pushSorted(matches, match, reverse);
	}
	return matches;
}
function pushSorted(matches, match, reverse) {
	if (match.length > 1) match = (reverse ? match : reverseVariants(match)).map((m) => {
		let w = m.rank;
		const { paramsRegexp: rx, paramsMap: pm } = m;
		for (let i = 0; i < rx.length; i++) if (rx[i]) w += 2;
		const last = pm?.[pm.length - 1];
		if (last && !last[2]) w += last[0] < 0 && last[3] ? 1 : 2;
		return [m, w];
	}).sort((a, b) => a[1] - b[1]).map((e) => e[0]);
	for (const m of match) matches.push(m);
}
function findRoute(ctx, method = "", path, opts) {
	if (opts?.normalize) path = normalizePath(path);
	const slash = path.charCodeAt(path.length - 1) === 47;
	if (slash) path = path.slice(0, -1);
	const staticNode = ctx.static[path];
	if (staticNode && staticNode.methods) {
		const staticMatch = staticNode.methods[method] || staticNode.methods[""];
		if (staticMatch !== void 0) return { data: staticMatch[0].data };
	}
	const segments = splitPath(path);
	let match;
	if (segments.includes("") || ctx.root.hasSuffix && hasSuffixMatch(ctx.root, method, segments, 0)) {
		const matches = _findRanked(ctx, method, segments, true);
		match = matches[matches.length - 1];
	} else match = _lookupTree(ctx.root, method, segments, 0);
	if (match === void 0) return;
	if (opts?.params === false) return { data: match.data };
	return {
		data: match.data,
		params: match.paramsMap ? getMatchParams(segments, match.paramsMap, match.suffix, slash) : void 0
	};
}
function _lookupTree(node, method, segments, index) {
	if (index === segments.length) {
		if (node.methods) {
			const match = _selectMatcher(node.methods, method, segments);
			if (match) return match;
		}
		return node.wildcard?.methods ? _selectMatcher(node.wildcard.methods, method, segments, true) : void 0;
	}
	const segment = segments[index];
	if (node.static) {
		const staticChild = node.static[segment];
		if (staticChild) {
			const match = _lookupTree(staticChild, method, segments, index + 1);
			if (match) return match;
		}
	}
	if (node.param) {
		const match = _lookupTree(node.param, method, segments, index + 1);
		if (match) return match;
	}
	if (node.wildcard && node.wildcard.methods) return _selectMatcher(node.wildcard.methods, method, segments);
}
function _selectMatcher(methods, method, segments, optionalOnly) {
	let any = methods[""];
	const match = methods[method] || any;
	if (!match) return;
	if (match === any) any = void 0;
	const first = match[0];
	if (!any && match.length === 1 && first.paramsRegexp.length === 0) return !optionalOnly || matchesZero(first) ? first : void 0;
	let best;
	let bestWeight = -1;
	let list = match;
	for (; list; list = list === any ? void 0 : any) for (const m of list) {
		const last = m.paramsMap?.[m.paramsMap.length - 1];
		if (optionalOnly && !matchesZero(m)) continue;
		let weight = m.rank + (last && !last[2] ? last[0] < 0 && last[3] ? 1 : 2 : 0);
		const regexps = m.paramsRegexp;
		for (let i = 0; i < regexps.length; i++) if (regexps[i]) {
			if (!regexps[i].test(segments[i])) {
				weight = -1;
				break;
			}
			weight += 2;
		}
		if (weight > bestWeight) {
			best = m;
			bestWeight = weight;
		}
	}
	return best;
}
// node_modules/.pnpm/h3@2.1.1/node_modules/h3/dist/response.mjs
function stripBase(pathname, base) {
	if (pathname === base || pathname.startsWith(base + "/") || pathname.startsWith(base + "?")) return "/" + pathname.slice(base.length).replace(/^\/+/, "");
	return pathname;
}
function hasEmptySegmentAfterBase(pathname, base) {
	return pathname.startsWith(base + "//");
}
const NEEDLESS_ESCAPE_SRC = String.raw`%(?:2[146-9A-E]|3[0-9ABD]|4[0-9A-F]|5[0-9ABDF]|6[1-9A-F]|7[0-9ACE])`;
const NEEDLESS_ESCAPE_RE = /* @__PURE__ */ new RegExp(NEEDLESS_ESCAPE_SRC, "i");
const NEEDLESS_ESCAPE_RE_G = /* @__PURE__ */ new RegExp(NEEDLESS_ESCAPE_SRC, "gi");
function isNonCanonicalPathname(pathname) {
	return NEEDLESS_ESCAPE_RE.test(pathname);
}
function canonicalPathname(pathname) {
	return pathname.replace(NEEDLESS_ESCAPE_RE_G, (m) => String.fromCharCode(Number.parseInt(m.slice(1), 16)));
}
const ABSOLUTE_URL_RE = /^[a-z][a-z\d+\-.]*:\/\//i;
const ROUTE_ENCODE_RE = /[\u0000-\u0020"#<>\u0060]|[^\u0000-\u007E]/gu;
function normalizeRoute(route) {
	if (ABSOLUTE_URL_RE.test(route)) throw new Error(`Route patterns are pathnames, received URL: ${route}`);
	if (route.charCodeAt(0) !== 47) route = `/${route}`;
	route = canonicalPathname(route.replace(ROUTE_ENCODE_RE, encodeURIComponent));
	return route.includes("/.") ? resolveDotSegments(route) : route;
}
function resolveDotSegments(pathname) {
	const out = [];
	let dot = false;
	for (const segment of pathname.split("/")) {
		dot = segment === "." || segment === "..";
		if (!dot) out.push(segment);
		else if (segment.length === 2 && out.length > 1) out.pop();
	}
	if (dot) out.push("");
	return out.join("/");
}
function decodePathname(pathname) {
	try {
		return decodeURI(pathname);
	} catch {
		return;
	}
}
const kEventNS = "h3.internal.event.";
const kEventRes = /* @__PURE__ */ Symbol.for(`${kEventNS}res`);
const kEventResHeaders = /* @__PURE__ */ Symbol.for(`${kEventNS}res.headers`);
const kEventResErrHeaders = /* @__PURE__ */ Symbol.for(`${kEventNS}res.err.headers`);
const kMalformedURL = /* @__PURE__ */ Symbol.for(`${kEventNS}malformed`);
const kEventDispose = /* @__PURE__ */ Symbol.for(`${kEventNS}dispose`);
var H3Event = class {
	app;
	req;
	url;
	context;
	static __is_event__ = true;
	constructor(req, context, app) {
		this.context = req.context = context || req.context || new NullProtoObj();
		this.req = req;
		this.app = app;
		const _url = req._url;
		let url = _url && _url instanceof URL ? _url : new FastURL(req.url);
		const pathname = url.pathname;
		if (pathname.includes("%")) {
			if (decodePathname(pathname) === void 0) this[kMalformedURL] = true;
			else if (isNonCanonicalPathname(pathname)) url = new FastURL(`${url.protocol}//${url.host}${canonicalPathname(pathname)}${url.search}`);
		}
		this.url = url;
	}
	get res() {
		return this[kEventRes] ||= new H3EventResponse();
	}
	get runtime() {
		return this.req.runtime;
	}
	waitUntil(promise) {
		this.req.waitUntil?.(promise);
	}
	toString() {
		return `[${this.req.method}] ${this.req.url}`;
	}
	toJSON() {
		return this.toString();
	}
	get node() {
		return this.req.runtime?.node;
	}
	get headers() {
		return this.req.headers;
	}
	get path() {
		return this.url.pathname + this.url.search;
	}
	get method() {
		return this.req.method;
	}
};
var H3EventResponse = class {
	status;
	statusText;
	get headers() {
		return this[kEventResHeaders] ||= new Headers();
	}
	get errHeaders() {
		return this[kEventResErrHeaders] ||= new Headers();
	}
};
const DISALLOWED_STATUS_CHARS = /[^\u0009\u0020-\u007E]/g;
function sanitizeStatusMessage(statusMessage = "") {
	return statusMessage.replace(DISALLOWED_STATUS_CHARS, "");
}
function sanitizeStatusCode(statusCode, defaultStatusCode = 200) {
	if (!statusCode) return defaultStatusCode;
	if (typeof statusCode === "string") statusCode = +statusCode;
	if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) return defaultStatusCode;
	return statusCode;
}
var HTTPError = class HTTPError extends Error {
	get name() {
		return "HTTPError";
	}
	status;
	statusText;
	headers;
	cause;
	data;
	body;
	unhandled;
	static isError(input) {
		return input instanceof Error && input?.name === "HTTPError" && input.status > 99;
	}
	static status(status, statusText, details) {
		return new HTTPError({
			...details,
			statusText,
			status
		});
	}
	constructor(arg1, arg2) {
		let messageInput;
		let details;
		if (typeof arg1 === "string") {
			messageInput = arg1;
			details = arg2;
		} else details = arg1;
		const status = sanitizeStatusCode(details?.status || details?.statusCode || (details?.cause)?.status || (details?.cause)?.statusCode, 500);
		const statusText = sanitizeStatusMessage(details?.statusText || details?.statusMessage || (details?.cause)?.statusText || (details?.cause)?.statusMessage);
		const message = messageInput || details?.message || (details?.cause)?.message || details?.statusText || details?.statusMessage || [
			"HTTPError",
			status,
			statusText
		].filter(Boolean).join(" ");
		super(message, { cause: details });
		this.cause = details;
		this.status = status;
		this.statusText = statusText || void 0;
		const rawHeaders = details?.headers || (details?.cause)?.headers;
		this.headers = rawHeaders ? new Headers(rawHeaders) : void 0;
		this.unhandled = details?.unhandled ?? (details?.cause)?.unhandled ?? void 0;
		this.data = details?.data;
		this.body = details?.body;
	}
	get statusCode() {
		return this.status;
	}
	get statusMessage() {
		return this.statusText;
	}
	toJSON() {
		const unhandled = this.unhandled;
		return {
			status: this.status,
			statusText: this.statusText,
			unhandled,
			message: unhandled ? "HTTPError" : this.message,
			data: unhandled ? void 0 : this.data,
			...unhandled ? void 0 : this.body
		};
	}
};
function hasProp(obj, prop) {
	try {
		return prop in obj;
	} catch {
		return false;
	}
}
function isJSONSerializable(value, _type) {
	if (value === null || value === void 0) return true;
	if (_type !== "object") return _type === "boolean" || _type === "number" || _type === "string";
	if (typeof value.toJSON === "function") return true;
	if (Array.isArray(value)) return true;
	if (typeof value.pipe === "function" || typeof value.pipeTo === "function") return false;
	if (value instanceof NullProtoObj) return true;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}
const kNotFound = /* @__PURE__ */ Symbol.for("h3.notFound");
const kHandled = /* @__PURE__ */ Symbol.for("h3.handled");
function toResponse(val, event, config = {}) {
	if (typeof val?.then === "function") return val.then((resolvedVal) => toResponse(resolvedVal, event, config), (r) => toResponse(toError(r), event, config));
	let response;
	try {
		response = prepareResponse(val, event, config);
	} catch (error) {
		return toResponse(toError(error), event, config);
	}
	if (typeof response?.then === "function") return toResponse(response, event, config);
	const { onResponse } = config;
	if (onResponse) {
		const logError = (error) => {
			if (!config.silent) console.error(error);
		};
		try {
			const hookRes = onResponse(response, event);
			if (typeof hookRes?.then === "function") return Promise.resolve(hookRes).catch(logError).then(() => observeDispose(event, response, val));
		} catch (error) {
			logError(error);
		}
	}
	return observeDispose(event, response, val);
}
function observeDispose(event, response, val) {
	return event[kEventDispose]?.observe(response, val) ?? response;
}
function toError(value) {
	if (value === kNotFound || value === kHandled || value instanceof Error) return value;
	if (typeof value === "number") return new HTTPError({ status: value });
	const error = new HTTPError({
		status: 500,
		unhandled: true
	});
	error.cause = value;
	return error;
}
const kHTTPResponse = /* @__PURE__ */ Symbol.for("h3.HTTPResponse");
var HTTPResponse = class {
	#headers;
	#init;
	body;
	constructor(body, init) {
		this.body = body;
		this.#init = init;
	}
	get status() {
		return this.#init?.status;
	}
	get statusText() {
		return this.#init?.statusText;
	}
	get headers() {
		return this.#headers ||= new Headers(this.#init?.headers);
	}
};
HTTPResponse.prototype[kHTTPResponse] = true;
function prepareResponse(val, event, config, nested) {
	if (val === kHandled) return new NodeResponse(null);
	if (val === kNotFound) {
		const body = {
			status: 404,
			message: `Cannot find any route matching [${event.req.method}] ${event.url}`
		};
		val = config.debug || config.onError ? new HTTPError(body) : new NodeResponse(JSON.stringify(body), {
			status: 404,
			headers: jsonHeaders
		});
	}
	if (val && val instanceof Error) {
		const isHTTPError = HTTPError.isError(val);
		const error = isHTTPError ? val : new HTTPError(val);
		if (!isHTTPError) {
			error.unhandled = true;
			if (val?.stack) error.stack = val.stack;
		}
		if (error.unhandled && !config.silent) console.error(error);
		const { onError } = config;
		const errHeaders = event[kEventRes]?.[kEventResErrHeaders];
		if (onError && !nested) return Promise.resolve().then(() => onError(error, event)).catch(toError).then((newVal) => prepareResponse(newVal ?? val, event, config, true));
		event[kEventRes] = void 0;
		val = errorResponse$1(error, config.debug, errHeaders);
	}
	const preparedRes = event[kEventRes];
	let preparedHeaders = preparedRes?.[kEventResHeaders];
	event[kEventRes] = void 0;
	if (!(val instanceof Response)) {
		const res = prepareResponseBody(val, event, config);
		const rawStatus = res.status || preparedRes?.status;
		const status = rawStatus ? sanitizeStatusCode(rawStatus) : void 0;
		const rawStatusText = res.statusText || preparedRes?.statusText;
		return new NodeResponse(nullBody(event.req.method, status) ? null : res.body, {
			status,
			statusText: rawStatusText === void 0 ? void 0 : sanitizeStatusMessage(rawStatusText),
			headers: res.headers && preparedHeaders ? mergeHeaders(res.headers, preparedHeaders) : res.headers || preparedHeaders
		});
	}
	if (val.status >= 400) preparedHeaders = preparedRes?.[kEventResErrHeaders];
	if (preparedHeaders && !nested && !preparedHeaders.keys().next().done && val.status !== 101) {
		const stripBody = !!nullBody(event.req.method, val.status);
		const headers = mergeHeaders(val.headers, preparedHeaders);
		return val._withHeaders?.(headers, stripBody) || new NodeResponse(stripBody ? null : val.body, {
			status: val.status,
			statusText: val.statusText,
			headers
		});
	}
	return event.req.method === "HEAD" && val.body !== null ? new NodeResponse(null, {
		status: val.status,
		statusText: val.statusText,
		headers: val.headers
	}) : val;
}
function mergeHeaders(base, overrides, target = new Headers(base)) {
	for (const [name, value] of overrides) if (name === "set-cookie" || name === "server-timing" || name === "vary") target.append(name, value);
	else target.set(name, value);
	return target;
}
const frozen = (name) => (...args) => {
	throw new Error(`Headers are frozen (${name} ${args.join(", ")})`);
};
var FrozenHeaders = class extends Headers {
	set = frozen("set");
	append = frozen("append");
	delete = frozen("delete");
};
const emptyHeaders = /* @__PURE__ */ new FrozenHeaders({ "content-length": "0" });
const jsonHeaders = /* @__PURE__ */ new FrozenHeaders({ "content-type": "application/json;charset=UTF-8" });
function prepareResponseBody(val, event, config) {
	if (val === null || val === void 0) return {
		body: "",
		headers: emptyHeaders
	};
	const valType = typeof val;
	if (valType === "string") return { body: val };
	if (val instanceof Uint8Array) return {
		body: val,
		headers: new Headers({ "content-length": val.byteLength.toString() })
	};
	if (val instanceof HTTPResponse || val[kHTTPResponse] === true) return val;
	if (isJSONSerializable(val, valType)) return {
		body: JSON.stringify(val, void 0, config.debug ? 2 : void 0),
		headers: jsonHeaders
	};
	if (valType === "bigint") return {
		body: val.toString(),
		headers: jsonHeaders
	};
	if (val instanceof Blob) {
		const headers = new Headers({
			"content-type": val.type,
			"content-length": val.size.toString()
		});
		let filename = val.name;
		if (filename) {
			filename = encodeURIComponent(filename);
			headers.set("content-disposition", `filename="${filename}"; filename*=UTF-8''${filename}`);
		}
		return {
			body: val.stream(),
			headers
		};
	}
	if (valType === "symbol") return { body: val.toString() };
	if (valType === "function") return { body: `${val.name}()` };
	return { body: val };
}
function nullBody(method, status) {
	return method === "HEAD" || status === 100 || status === 101 || status === 102 || status === 204 || status === 205 || status === 304;
}
function errorResponse$1(error, debug, errHeaders) {
	let headers = error.headers ? mergeHeaders(jsonHeaders, error.headers) : new Headers(jsonHeaders);
	if (errHeaders) headers = mergeHeaders(headers, errHeaders);
	return new NodeResponse(JSON.stringify({
		...error.toJSON(),
		stack: debug && error.stack ? error.stack.split("\n").map((l) => l.trim()) : void 0
	}, void 0, debug ? 2 : void 0), {
		status: error.status,
		statusText: error.statusText,
		headers
	});
}
// node_modules/.pnpm/h3@2.1.1/node_modules/h3/dist/middleware.mjs
const LITERAL_ROUTE_RE = /^(?:\/[^/:*(){}\\?^\0- "#<>`\x7F-\uFFFF]+)*\/?$/;
const LITERAL_PREFIX_ROUTE_RE = /^((?:\/[^/:*(){}\\?^\0- "#<>`\x7F-\uFFFF]+)*)\/\*\*\/?$/;
function createRouteMatcher(route) {
	if (route.charCodeAt(0) !== 47) route = `/${route}`;
	const prefixMatch = LITERAL_PREFIX_ROUTE_RE.exec(route);
	if (prefixMatch) {
		const base = prefixMatch[1];
		const prefix = `${base}/`;
		return (pathname) => {
			if (pathname === base || pathname === prefix) return;
			if (!pathname.startsWith(prefix)) return false;
			const rest = trimTrailingSlash(pathname.slice(prefix.length));
			return {
				0: rest,
				_: rest
			};
		};
	}
	if (LITERAL_ROUTE_RE.test(route)) {
		const base = route.endsWith("/") ? route.slice(0, -1) : route;
		return (pathname) => pathname === base || pathname === `${base}/` ? void 0 : false;
	}
	const router = createRouter();
	addRoute(router, "", route, true);
	return (pathname) => {
		const match = findRoute(router, "", pathname);
		return match ? match.params : false;
	};
}
function trimTrailingSlash(rest) {
	return rest.endsWith("/") ? rest.slice(0, -1) : rest;
}
function normalizeMiddleware(input, opts = {}) {
	const matcher = createMatcher(opts);
	if (!matcher && (input.length > 1 || input.constructor?.name === "AsyncFunction")) return input;
	return (event, next) => {
		if (matcher && !matcher(event)) return next();
		const res = input(event, next);
		return res === void 0 || res === kNotFound ? next() : res;
	};
}
function createMatcher(opts) {
	if (!opts.route && !opts.method && !opts.match) return;
	const routeMatcher = opts.route ? createRouteMatcher(normalizeRoute(opts.route)) : void 0;
	const method = opts.method?.toUpperCase();
	return function _middlewareMatcher(event) {
		if (method) {
			const reqMethod = event.req.method.toUpperCase();
			if (reqMethod !== method && !(method === "GET" && reqMethod === "HEAD")) return false;
		}
		if (opts.match && !opts.match(event)) return false;
		if (!routeMatcher) return true;
		const params = routeMatcher(event.url.pathname);
		if (params === false) return false;
		if (params) {
			const prev = event.context.middlewareParams;
			event.context.middlewareParams = prev ? {
				...prev,
				...params
			} : { ...params };
		}
		return true;
	};
}
function composeMiddleware(middleware) {
	let chain = (event, handler) => handler(event);
	for (let i = middleware.length - 1; i >= 0; i--) {
		const fn = middleware[i];
		const inner = chain;
		chain = (event, handler) => callLayer(fn, event, handler, inner);
	}
	return chain;
}
function composeHandler(middleware, handler) {
	const chain = composeMiddleware(middleware);
	return function _composedHandler(event) {
		return chain(event, handler);
	};
}
function callMiddleware(event, middleware, handler, index = 0) {
	return index === middleware.length ? handler(event) : callLayer(middleware[index], event, handler, (_event, _handler) => callMiddleware(_event, middleware, _handler, index + 1));
}
function callLayer(fn, event, handler, inner) {
	let nextCalled;
	let nextResult;
	const next = () => {
		if (nextCalled) return nextResult;
		nextCalled = true;
		nextResult = inner(event, handler);
		return nextResult;
	};
	const ret = fn(event, next);
	return isUnhandledResponse(ret) ? next() : typeof ret?.then === "function" ? ret.then((resolved) => isUnhandledResponse(resolved) ? next() : resolved) : ret;
}
function isUnhandledResponse(val) {
	return val === void 0 || val === kNotFound;
}
// node_modules/.pnpm/h3@2.1.1/node_modules/h3/dist/cache.mjs
const plusRegex = /\+/g;
function parseQuery(input) {
	const params = new NullProtoObj();
	if (!input || input === "?") return params;
	const inputLength = input.length;
	let key = "";
	let value = "";
	let startingIndex = -1;
	let equalityIndex = -1;
	let shouldDecodeKey = false;
	let shouldDecodeValue = false;
	let keyHasPlus = false;
	let valueHasPlus = false;
	let hasBothKeyValuePair = false;
	let c = 0;
	for (let i = 0; i < inputLength + 1; i++) {
		c = i === inputLength ? 38 : input.charCodeAt(i);
		switch (c) {
			case 38:
				hasBothKeyValuePair = equalityIndex > startingIndex;
				if (!hasBothKeyValuePair) equalityIndex = i;
				key = input.slice(startingIndex + 1, equalityIndex);
				if (hasBothKeyValuePair || key.length > 0) {
					if (keyHasPlus) key = key.replace(plusRegex, " ");
					if (shouldDecodeKey) try {
						key = decodeURIComponent(key);
					} catch {
						key = decodeLenient(key);
					}
					if (hasBothKeyValuePair) {
						value = input.slice(equalityIndex + 1, i);
						if (valueHasPlus) value = value.replace(plusRegex, " ");
						if (shouldDecodeValue) try {
							value = decodeURIComponent(value);
						} catch {
							value = decodeLenient(value);
						}
					}
					const currentValue = params[key];
					if (currentValue === void 0) params[key] = value;
					else if (Array.isArray(currentValue)) currentValue.push(value);
					else params[key] = [currentValue, value];
				}
				value = "";
				startingIndex = i;
				equalityIndex = i;
				shouldDecodeKey = false;
				shouldDecodeValue = false;
				keyHasPlus = false;
				valueHasPlus = false;
				break;
			case 61:
				if (equalityIndex <= startingIndex) equalityIndex = i;
				else shouldDecodeValue = true;
				break;
			case 43:
				if (equalityIndex > startingIndex) valueHasPlus = true;
				else keyHasPlus = true;
				break;
			case 37: if (equalityIndex > startingIndex) shouldDecodeValue = true;
			else shouldDecodeKey = true;
		}
	}
	return params;
}
function decodeLenient(str) {
	return new URLSearchParams("_=" + str).get("_");
}
function requestWithURL(req, url) {
	const cache = new NullProtoObj();
	cache.url = url;
	cache._url = void 0;
	return new Proxy(req, {
		get(target, prop) {
			if (prop in cache) return cache[prop];
			const value = Reflect.get(target, prop);
			if (prop === "bodyUsed") return value;
			if (prop === "clone" && typeof value === "function") return cache.clone = () => requestWithURL(value.call(target), url);
			let resolved = value;
			if (typeof value === "function" && prop !== "constructor") {
				const own = Object.getOwnPropertyDescriptor(target, prop);
				if (!own || own.configurable || own.writable !== false) resolved = value.bind(target);
			}
			cache[prop] = resolved;
			return resolved;
		},
		set(target, prop, value) {
			if (prop !== "url" && prop !== "_url") delete cache[prop];
			return Reflect.set(target, prop, value);
		}
	});
}
function requestWithBaseURL(req, base, options = {}) {
	const url = new URL(options.url || req.url);
	url.pathname = stripBase(url.pathname, base);
	return requestWithURL(req, url.href);
}
function toRequest(input, options) {
	if (typeof input === "string") {
		let url = input;
		if (url[0] === "/") url = `http://${safeHost((options?.headers ? new Headers(options.headers) : void 0)?.get("host"))}${url}`;
		return new Request(url, options);
	} else if (options || input instanceof URL) return new Request(input, options);
	return input;
}
function getQuery(event) {
	return parseQuery((event.url || new URL(event.req.url)).search.slice(1));
}
function safeHost(host) {
	return host && !/[/\\?#@\s]/.test(host) ? host : "localhost";
}
function defineHandler(input) {
	if (typeof input === "function") return handlerWithFetch(input);
	const handler = input.handler || (input.fetch ? function _fetchHandler(event) {
		return input.fetch(event.req);
	} : NoHandler);
	const composed = input.middleware?.length && composeHandler(input.middleware, handler);
	const eventHandler = handlerWithFetch(composed || handler);
	return Object.assign(eventHandler, input, composed && { fetch: eventHandler.fetch });
}
function handlerWithFetch(handler) {
	if ("fetch" in handler) return handler;
	return Object.assign(handler, { fetch: (req) => {
		if (typeof req === "string") req = new URL(req, "http://_");
		if (req instanceof URL) req = new Request(req);
		const event = new H3Event(req);
		try {
			return Promise.resolve(toResponse(handler(event), event));
		} catch (error) {
			return Promise.resolve(toResponse(toError(error), event));
		}
	} });
}
function toEventHandler(handler) {
	if (typeof handler === "function") return handler;
	if (typeof handler?.handler === "function" && handler.constructor?.["~h3"]) return handler.handler;
	if (typeof handler?.fetch === "function") return function _fetchHandler(event) {
		return handler.fetch(event.req);
	};
}
const NoHandler = () => kNotFound;
var H3Core = class {
	static "~h3" = true;
	config;
	"~middleware";
	"~routes" = [];
	"~dispatch";
	"~composed";
	constructor(config = {}) {
		this["~middleware"] = [];
		this.config = config;
		this.fetch = this.fetch.bind(this);
		this.handler = this.handler.bind(this);
	}
	fetch(request) {
		return this["~request"](request);
	}
	handler(event) {
		const route = this["~findRoute"](event);
		if (route) {
			event.context.params = route.params;
			event.context.matchedRoute = route.data;
		}
		return (this["~dispatch"] ??= createDispatcher(this))(event, route);
	}
	"~request"(request, context) {
		const event = new H3Event(request, context, this);
		let handlerRes;
		try {
			if (event[kMalformedURL] && !this.config.allowMalformedURL) throw new HTTPError({
				status: 400,
				message: "Bad Request"
			});
			if (this.config.onRequest) {
				const hookRes = this.config.onRequest(event);
				handlerRes = typeof hookRes?.then === "function" ? hookRes.then(() => this.handler(event)) : this.handler(event);
			} else handlerRes = this.handler(event);
		} catch (error) {
			handlerRes = Promise.reject(error);
		}
		return toResponse(handlerRes, event, this.config);
	}
	"~findRoute"(_event) {}
	"~addRoute"(_route) {
		this["~routes"].push(_route);
	}
	"~getMiddleware"(_event, _route) {
		return this["~middleware"];
	}
};
function createDispatcher(app) {
	const notFound = (event) => {
		if (event.app === app) event[kNotFound] = true;
		return kNotFound;
	};
	if (app["~getMiddleware"] !== H3Core.prototype["~getMiddleware"]) return (event, route) => callMiddleware(event, app["~getMiddleware"](event, route || void 0), routeHandler(route, notFound));
	const middleware = app["~middleware"];
	if (middleware.length === 0) return (event, route) => routeHandler(route, notFound)(event);
	const composed = app["~composed"] ??= composeMiddleware(middleware);
	return (event, route) => composed(event, routeHandler(route, notFound));
}
function routeHandler(route, notFound) {
	const data = route?.data;
	if (!data) return notFound;
	return data.middleware?.length ? data["~composed"] ??= composeHandler(data.middleware, data.handler) : data.handler;
}
const H3 = /* @__PURE__ */ (() => {
	class H3 extends H3Core {
		"~rou3";
		constructor(config = {}) {
			super(config);
			this["~rou3"] = createRouter();
			this.request = this.request.bind(this);
			config.plugins?.forEach((plugin) => plugin(this));
		}
		register(plugin) {
			plugin(this);
			return this;
		}
		request(_req, _init, context) {
			return this["~request"](toRequest(_req, _init), context);
		}
		mount(base, input) {
			base = !base || base === "/" ? "" : normalizeRoute(base).replace(/\/$/, "");
			if ("handler" in input) {
				if (input["~middleware"].length > 0) {
					this["~middleware"].push((event, next) => {
						const originalPathname = event.url.pathname;
						if (!originalPathname.startsWith(base) || originalPathname.length > base.length && originalPathname[base.length] !== "/") return next();
						if (hasEmptySegmentAfterBase(originalPathname, base)) throw new HTTPError({ status: 404 });
						event.url.pathname = stripBase(originalPathname, base);
						const restore = () => {
							event.url.pathname = originalPathname;
						};
						try {
							const result = (input["~composed"] ??= composeMiddleware(input["~middleware"]))(event, () => {
								restore();
								return next();
							});
							if (typeof result?.then === "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						} catch (err) {
							restore();
							throw err;
						}
					});
					this["~dispatch"] = this["~composed"] = void 0;
				}
				for (const r of input["~routes"]) this["~addRoute"]({
					...r,
					route: base + r.route
				});
			} else {
				const fetchHandler = "fetch" in input ? input.fetch : input;
				this.all(`${base}/**`, function _mountedMiddleware(event) {
					if (hasEmptySegmentAfterBase(event.url.pathname, base)) throw new HTTPError({ status: 404 });
					return fetchHandler(requestWithBaseURL(event.req, base, { url: event.url }));
				});
			}
			return this;
		}
		on(method, route, handler, opts) {
			const _method = (method || "").toUpperCase();
			route = normalizeRoute(route);
			this["~addRoute"]({
				method: _method,
				route,
				handler: toEventHandler(handler),
				middleware: opts?.middleware,
				meta: {
					...handler.meta,
					...opts?.meta
				}
			});
			return this;
		}
		all(route, handler, opts) {
			return this.on("", route, handler, opts);
		}
		"~findRoute"(_event) {
			const match = findRoute(this["~rou3"], _event.req.method, _event.url.pathname);
			if (match === void 0 && _event.req.method === "HEAD") return findRoute(this["~rou3"], "GET", _event.url.pathname);
			return match;
		}
		"~addRoute"(_route) {
			addRoute(this["~rou3"], _route.method, _route.route, _route);
			super["~addRoute"](_route);
		}
		use(arg1, arg2, arg3) {
			let route;
			let fn;
			let opts;
			if (typeof arg1 === "string") {
				route = arg1;
				fn = arg2;
				opts = arg3;
			} else {
				fn = arg1;
				opts = arg2;
			}
			if (typeof fn !== "function" && "handler" in fn) return this.mount(route || "", fn);
			this["~middleware"].push(normalizeMiddleware(fn, {
				...opts,
				route
			}));
			this["~dispatch"] = this["~composed"] = void 0;
			return this;
		}
	}
	for (const method of [
		"get",
		"post",
		"put",
		"delete",
		"patch",
		"head",
		"options",
		"connect",
		"trace",
		"query"
	]) H3Core.prototype[method] = function(route, handler, opts) {
		return this.on(method, route, handler, opts);
	};
	return H3;
})();
const MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
const TIME = String.raw`\d{2}:\d{2}:\d{2}`;
new RegExp(String.raw`^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (?<day>\d{2}) (?:${MONTHS}) \d{4} ${TIME} GMT$`), new RegExp(String.raw`^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (?<day>\d{2})-(?:${MONTHS})-\d{2} ${TIME} GMT$`), new RegExp(String.raw`^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:${MONTHS}) (?<day>[ \d]\d) ${TIME} \d{4}$`);
// node_modules/.pnpm/h3@2.1.1/node_modules/h3/dist/h3.mjs
function parseURLEncodedBody(body) {
	return collectEntries(new URLSearchParams(body).entries());
}
function parseFormData(form) {
	return collectEntries(form.entries());
}
function collectEntries(entries) {
	const parsed = new NullProtoObj();
	for (const [key, value] of entries) if (hasProp(parsed, key)) {
		if (!Array.isArray(parsed[key])) parsed[key] = [parsed[key]];
		parsed[key].push(value);
	} else parsed[key] = value;
	return parsed;
}
async function readBody$1(event, options) {
	const mediaType = (event.req.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
	const type = options?.type;
	if (type === "formData") {
		let form;
		try {
			form = await event.req.formData();
		} catch (error) {
			if (HTTPError.isError(error)) throw error;
			throw new HTTPError({
				status: 400,
				statusText: "Bad Request",
				message: "Invalid form data body"
			});
		}
		return parseFormData(form);
	}
	if (!type && mediaType === "multipart/form-data") throw new HTTPError({
		status: 415,
		statusText: "Unsupported Media Type",
		message: "Multipart bodies are not supported"
	});
	const text = await event.req.text();
	if (type === "text") return text;
	if (!text) return;
	if (type === "urlencoded" || !type && mediaType === "application/x-www-form-urlencoded") return parseURLEncodedBody(text);
	try {
		return JSON.parse(text);
	} catch {
		throw new HTTPError({
			status: 400,
			statusText: "Bad Request",
			message: "Invalid JSON body"
		});
	}
}
// node_modules/.pnpm/h3@2.1.1/node_modules/h3/dist/_entries/node.mjs
function toNodeHandler(app) {
	return toNodeHandler$1(app.fetch);
}
// node_modules/.pnpm/dsh-h3@0.5.0_@deepseek-ai+c_381622ffd2025d9cfbb6b30b212f04a7/node_modules/dsh-h3/dist/index.mjs
/** Match the start of a dynamic route segment. */
const DYNAMIC_ROUTE_RE = /\/[^/]*[:*({]/;
/** Define an H3 route service. Each activation registers routes on the host WebServer and returns a disposer. */
function defineWebServer(setup) {
	if (typeof setup !== "function") throw new TypeError("dsh-h3: defineWebServer requires a setup callback");
	const server = function(ctx, options) {
		const webServer = ctx?.webServer;
		if (typeof webServer?.register !== "function") throw new TypeError("dsh-h3: server(ctx) requires the webServer service");
		const instance = {
			context: ctx,
			options
		};
		const app = new H3();
		bindHostInstance(app, instance);
		app.use((event) => {
			if (event.app === void 0 && event.context.__host_instance === void 0) event.context.__host_instance = instance;
		});
		const result = setup(app);
		if (result !== void 0 && result !== app) throw new TypeError("dsh-h3: setup must be synchronous and return nothing or the app");
		const groups = /* @__PURE__ */ new Map();
		for (const h3Route of app["~routes"]) {
			const route = hostRouteOf(h3Route.route);
			const key = `${route.kind}\0${route.path}`;
			let group = groups.get(key);
			if (!group) {
				group = {
					route,
					methods: /* @__PURE__ */ new Set(),
					routes: []
				};
				groups.set(key, group);
			}
			group.methods.add(h3Route.method ?? "");
			group.routes.push(h3Route);
		}
		const disposers = [];
		const dispose = () => {
			for (const unregister of disposers.splice(0).reverse()) unregister();
			if (server.__host_instance === instance) delete server.__host_instance;
		};
		try {
			for (const { route, methods, routes } of groups.values()) {
				const routedApp = new H3({
					...app.config,
					plugins: void 0
				});
				bindHostInstance(routedApp, instance);
				routedApp["~middleware"] = app["~middleware"];
				for (const h3Route of routes) routedApp["~addRoute"](h3Route);
				const handler = toNodeHandler(routedApp);
				const dispose = webServer.register({
					...route,
					auth: "anonymous",
					handler: async (req, res) => {
						const method = req.method ?? "GET";
						if (!methods.has("") && !methods.has(method) && !(method === "HEAD" && methods.has("GET"))) {
							const allowed = new Set(methods);
							if (allowed.has("GET")) allowed.add("HEAD");
							res.writeHead(405, { allow: [...allowed].join(", ") });
							res.end();
							return;
						}
						patchResponseEnd(res);
						await handler(req, res);
					}
				});
				disposers.push(dispose);
			}
		} catch (error) {
			dispose();
			throw error;
		}
		server.__host_instance = instance;
		return dispose;
	};
	return server;
}
/**
* Ensure the res.end callback runs after the response emits finish.
*/
function patchResponseEnd(res) {
	const originalEnd = res.end;
	res.end = function(chunk, encoding, callback) {
		const done = typeof chunk === "function" ? chunk : typeof encoding === "function" ? encoding : callback;
		const chunkData = typeof chunk === "function" ? void 0 : chunk;
		const encodingStr = typeof encoding === "string" ? encoding : "utf8";
		if (this.writableEnded) return ServerResponse.prototype.end.call(this, chunkData, encodingStr, done);
		if (done) this.once("finish", done);
		return originalEnd.call(this, chunkData, encodingStr);
	};
}
/** Derive and validate the host route rule for an H3 pattern. */
function hostRouteOf(pattern) {
	const dynamicIndex = pattern.search(DYNAMIC_ROUTE_RE);
	if (dynamicIndex === 0) throw new TypeError("dsh-h3: root-level patterns need a WebServer fallback; use a static prefix for named routes");
	const kind = dynamicIndex < 0 ? "exact" : "prefix";
	const path = dynamicIndex < 0 ? pattern === "/" ? pattern : pattern.replace(/\/$/, "") : pattern.slice(0, dynamicIndex);
	if (!path.startsWith("/") || path.startsWith("//") || path !== "/" && path.endsWith("/") || /[?#\\]/.test(path) || new URL(path, "http://localhost").pathname !== path) throw new TypeError("dsh-h3: route path must be an absolute pathname without a trailing slash");
	return {
		kind,
		path
	};
}
// node_modules/.pnpm/dsh-h3@0.5.0_@deepseek-ai+c_381622ffd2025d9cfbb6b30b212f04a7/node_modules/dsh-h3/dist/utils.mjs
/** Get the options passed to the server at activation. */
function getServerOptions(source) {
	return instanceOf(source).options;
}
function instanceOf(source) {
	const instance = typeof source === "function" ? source.__host_instance : hostInstanceOf(source.app) ?? source?.context?.__host_instance;
	if (!instance) throw new TypeError("dsh-h3: service is not active or event does not belong to a host service");
	return instance;
}
// src/host/activity-calls.ts
const KERNEL_ACTIVITY_TOOL_NAME = "third_kernel_activity";
/**
* Instance-scoped join between an adapter tool-call card and the tool body
* DSH executes for it. Normally the card waits for a terminal result. A steer
* can release the observer with a running snapshot without stopping the tool.
*/
var KernelActivityCalls = class {
	entries = /* @__PURE__ */ new Map();
	open(sessionId, callId, onAbort) {
		let resolve;
		let reject;
		const promise = new Promise((res, rej) => {
			resolve = res;
			reject = rej;
		});
		promise.catch(() => {});
		this.entries.set(callId, {
			sessionId,
			settled: false,
			waiters: 0,
			onAbort,
			onAbortFired: false,
			promise,
			resolve,
			reject
		});
		return {
			complete: (result) => this.settle(callId, result, void 0),
			fail: (error) => this.settle(callId, void 0, error)
		};
	}
	async wait(callId, signal) {
		const entry = this.entries.get(callId);
		if (!entry) throw new Error("This kernel activity is no longer available.");
		if (signal?.aborted) {
			if (!entry.onAbortFired) {
				entry.onAbortFired = true;
				entry.onAbort?.();
			}
			throw new Error("Kernel activity was cancelled.");
		}
		entry.waiters += 1;
		try {
			return await new Promise((resolve, reject) => {
				const onAbort = () => {
					if (!entry.onAbortFired) {
						entry.onAbortFired = true;
						entry.onAbort?.();
					}
					reject(/* @__PURE__ */ new Error("Kernel activity was cancelled."));
				};
				signal?.addEventListener("abort", onAbort, { once: true });
				entry.promise.then((result) => {
					signal?.removeEventListener("abort", onAbort);
					resolve(result);
				}, (error) => {
					signal?.removeEventListener("abort", onAbort);
					reject(error instanceof Error ? error : new Error(String(error)));
				});
			});
		} finally {
			entry.waiters -= 1;
			if (entry.settled && entry.waiters === 0 && this.entries.get(callId) === entry) this.entries.delete(callId);
		}
	}
	/** DSH acknowledged the tool result (or denial); no observer waiter is needed any more. */
	forget(callId) {
		const entry = this.entries.get(callId);
		if (!entry) return;
		if (!entry.settled) {
			entry.settled = true;
			entry.reject(/* @__PURE__ */ new Error("Kernel activity is no longer observed."));
		}
		this.entries.delete(callId);
	}
	failSession(sessionId, error) {
		for (const [callId, entry] of [...this.entries]) {
			if (entry.sessionId !== sessionId) continue;
			this.settle(callId, void 0, error);
			this.entries.delete(callId);
		}
	}
	failAll(error) {
		for (const callId of [...this.entries.keys()]) this.settle(callId, void 0, error);
		this.entries.clear();
	}
	settle(callId, result, error) {
		const entry = this.entries.get(callId);
		if (!entry || entry.settled) return;
		entry.settled = true;
		if (result !== void 0) entry.resolve(result);
		else entry.reject(error instanceof Error ? error : new Error(String(error ?? "Kernel activity failed.")));
	}
};
// src/host/utils/process.ts
const STRIPPED_ENV_KEYS = /* @__PURE__ */ new Set([
	"ACP_BACKEND",
	"OPENAI_API_KEY",
	"CODEX_API_KEY",
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"ANTHROPIC_BASE_URL",
	"CLAUDE_CODE_OAUTH_TOKEN",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"XAI_API_KEY",
	"ELECTRON_RUN_AS_NODE",
	"CLAUDECODE"
]);
const STRIPPED_ENV_PREFIXES = [
	"DSH_",
	"DEEPSEEK_",
	"DS_BOT_",
	"ANTIGRAVITY_",
	"AGY_"
];
const INJECTED_GIT_CONFIG_ENV_RE = /^GIT_CONFIG_(?:COUNT|PARAMETERS|(?:KEY|VALUE)_\d+)$/i;
function isInjectedGitConfigEnvKey(key) {
	return INJECTED_GIT_CONFIG_ENV_RE.test(String(key ?? ""));
}
/** Same contract as DS Bot's setCaseInsensitiveEnv: Windows has one PATH, one NO_PROXY. */
function setCaseInsensitiveEnv(env, name, value) {
	const upper = name.toUpperCase();
	for (const key of Object.keys(env)) if (key !== name && key.toUpperCase() === upper) delete env[key];
	if (value === void 0) delete env[name];
	else env[name] = value;
}
const LOOPBACK_NO_PROXY = [
	"127.0.0.1",
	"localhost",
	"::1",
	"[::1]"
];
function mergeLoopbackEntries(rawValue) {
	if (rawValue === "*") return "*";
	const values = [];
	if (typeof rawValue === "string") for (const entry of rawValue.split(",")) {
		const trimmed = entry.trim();
		if (trimmed !== "" && !values.some((seen) => seen.toLowerCase() === trimmed.toLowerCase())) values.push(trimmed);
	}
	for (const entry of LOOPBACK_NO_PROXY) if (!values.some((seen) => seen.toLowerCase() === entry)) values.push(entry);
	return values.join(",");
}
/**
* Merge loopback exclusions into a copy of `env`.
*
* POSIX children get both canonical spellings because curl honors only the
* lowercase form while other readers honor only uppercase. Windows has one
* case-insensitive environment block: a narrow `no_proxy` and a global
* `NO_PROXY=*` in the same block would let an unpredictable sorted merge pick
* one for both, so every casing is folded into exactly one `NO_PROXY`.
*/
function withLoopbackNoProxy(env, { platform = process$1.platform } = {}) {
	const next = { ...env };
	const nonEmpty = (value) => typeof value === "string" && value !== "" ? value : void 0;
	let upperRaw;
	let lowerRaw;
	let oddRaw;
	for (const key of Object.keys(next)) {
		if (key.toUpperCase() !== "NO_PROXY") continue;
		const value = next[key];
		delete next[key];
		if (key === "NO_PROXY") upperRaw = value;
		else if (key === "no_proxy") lowerRaw = value;
		else if (oddRaw === void 0 && nonEmpty(value) !== void 0) oddRaw = value;
	}
	const upper = nonEmpty(upperRaw);
	const lower = nonEmpty(lowerRaw);
	const odd = nonEmpty(oddRaw);
	if (platform === "win32") {
		next.NO_PROXY = mergeLoopbackEntries(lower ?? upper ?? odd);
		return next;
	}
	const baseUpper = upper ?? lower ?? odd;
	const baseLower = lower ?? upper ?? odd;
	next.NO_PROXY = mergeLoopbackEntries(baseUpper);
	next.no_proxy = mergeLoopbackEntries(baseLower);
	return next;
}
function cleanEnv(extra, options) {
	const env = {};
	for (const [key, value] of Object.entries(process$1.env)) {
		if (value === void 0) continue;
		const upper = key.toUpperCase();
		if (isInjectedGitConfigEnvKey(upper)) continue;
		if (!options?.keepApiKeys && STRIPPED_ENV_KEYS.has(upper)) continue;
		if (STRIPPED_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
		env[key] = value;
	}
	if (options?.pathDirs && options.pathDirs.length > 0) setCaseInsensitiveEnv(env, Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH", options.pathDirs.join(delimiter));
	if (extra) for (const [key, value] of Object.entries(extra)) setCaseInsensitiveEnv(env, key, value);
	return withLoopbackNoProxy(env);
}
/** Merge caller overrides case-insensitively (Windows Path/PATH, https_proxy/HTTPS_PROXY). */
function withEnvOverrides(env, extra) {
	if (!extra) return env;
	const next = { ...env };
	for (const [key, value] of Object.entries(extra)) setCaseInsensitiveEnv(next, key, value);
	return next;
}
/** Background probes must not trigger mise's auto-install/network metadata fetch. */
function withProbeEnv(env = cleanEnv()) {
	const next = { ...env };
	const existingKey = Object.keys(next).find((key) => key.toUpperCase() === "MISE_OFFLINE" && next[key] !== void 0);
	if (existingKey === void 0 || String(next[existingKey] ?? "").trim() === "") setCaseInsensitiveEnv(next, existingKey ?? "MISE_OFFLINE", "1");
	return next;
}
/**
* Build a sanitized environment for a specific executable. When spawning Node
* (`process.execPath`) under an Electron host (`ELECTRON_RUN_AS_NODE=1`), keep
* `ELECTRON_RUN_AS_NODE` so JS entrypoints (npm-cli.js, unwrapped vendor shims)
* run as Node instead of launching a GUI Electron window.
*/
function envForExecutable(file, extra, options) {
	const env = cleanEnv(extra, options);
	if (file === process$1.execPath && process$1.env.ELECTRON_RUN_AS_NODE) env.ELECTRON_RUN_AS_NODE = process$1.env.ELECTRON_RUN_AS_NODE;
	return env;
}
function redactDiagnostic(text, secrets = []) {
	let clean = stripVTControlCharacters(text);
	clean = clean.replace(/(https?:\/\/)[^/\s?#@]+@/gi, "$1[redacted]@");
	clean = clean.replace(/([?&#](?:code|access_token|refresh_token|id_token|token|auth_code|authorization_code)=)[^&#\s]+/gi, "$1[redacted]");
	for (const secret of secrets) if (secret.length > 0) clean = clean.replaceAll(secret, "[redacted]");
	return clean;
}
function isChildAlive(child) {
	return child.exitCode === null && child.signalCode === null;
}
/** Whether ANY process of the detached child's POSIX process group still lives. */
function processGroupAlive(pid) {
	if (!Number.isSafeInteger(pid) || pid <= 1) return false;
	try {
		process$1.kill(-pid, 0);
		return true;
	} catch (error) {
		return error?.code === "EPERM";
	}
}
function signalProcessGroup(pid, signal) {
	if (!Number.isSafeInteger(pid) || pid <= 1) return false;
	try {
		process$1.kill(-pid, signal);
		return true;
	} catch {
		return false;
	}
}
function delay(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
async function waitForChildClosed(child, timeoutMs) {
	const deadline = Date.now() + Math.max(0, timeoutMs);
	while (true) {
		if (!isChildAlive(child)) return true;
		const remaining = deadline - Date.now();
		if (remaining <= 0) return false;
		await delay(Math.min(25, remaining));
	}
}
async function waitForTargetGone(child, pid, timeoutMs) {
	const deadline = Date.now() + Math.max(0, timeoutMs);
	const gone = () => !isChildAlive(child) && (pid === void 0 || !processGroupAlive(pid));
	while (true) {
		if (gone()) return true;
		const remaining = deadline - Date.now();
		if (remaining <= 0) return gone();
		await delay(Math.min(25, remaining));
	}
}
/**
* Stop a child and its tree/process group. On Windows `taskkill /T /F` runs
* first (child.kill only kills the leader; descendants are orphaned), falling
* back to child.kill when taskkill fails. On POSIX a detached child is a
* process group: SIGTERM the group, and keep the SIGKILL escalation armed
* while the group still has live members even if the leader already exited.
*/
async function terminateChild(child, graceMs = 1500) {
	const pid = child.pid;
	if (!pid) {
		try {
			child.kill();
		} catch {}
		return;
	}
	if (process$1.platform === "win32") {
		if (!isChildAlive(child)) return;
		await new Promise((resolve) => {
			let settled = false;
			const done = () => {
				if (settled) return;
				settled = true;
				resolve();
			};
			const fallback = () => {
				if (isChildAlive(child)) try {
					child.kill();
				} catch {}
				done();
			};
			try {
				const killer = spawn("taskkill", [
					"/pid",
					String(pid),
					"/T",
					"/F"
				], {
					stdio: "ignore",
					windowsHide: true
				});
				killer.once("error", fallback);
				killer.once("close", (code) => {
					if (code !== 0) fallback();
					else done();
				});
			} catch {
				fallback();
			}
		});
		await waitForChildClosed(child, graceMs);
		return;
	}
	const groupMode = pid > 1;
	const targetGone = () => !isChildAlive(child) && (!groupMode || !processGroupAlive(pid));
	if (targetGone()) return;
	let signalled = false;
	if (groupMode) signalled = signalProcessGroup(pid, "SIGTERM");
	if (!signalled && isChildAlive(child)) try {
		child.kill("SIGTERM");
	} catch {}
	if (await waitForTargetGone(child, groupMode ? pid : void 0, graceMs)) return;
	if (groupMode && processGroupAlive(pid)) signalProcessGroup(pid, "SIGKILL");
	if (isChildAlive(child)) try {
		child.kill("SIGKILL");
	} catch {}
	await waitForTargetGone(child, groupMode ? pid : void 0, 1e3);
}
const PROBE_FORCE_KILL_AFTER_MS = 1e3;
const POST_KILL_CLOSE_MS = 250;
async function runBoundedCommand(file, args, options = {}) {
	const timeoutMs = options.timeoutMs ?? 1e4;
	const maxBytes = options.maxBytes ?? 262144;
	if (options.signal?.aborted) return {
		code: null,
		signal: null,
		stdout: "",
		stderr: "",
		timedOut: false,
		aborted: true,
		overflowed: false
	};
	const spawnOptions = {
		cwd: options.cwd,
		env: options.env ?? envForExecutable(file),
		detached: process$1.platform !== "win32",
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		],
		windowsHide: true
	};
	return await new Promise((resolve) => {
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
				overflowed: false,
				spawnError: error instanceof Error ? error.message : String(error)
			});
			return;
		}
		let settled = false;
		let timedOut = false;
		let aborted = false;
		let overflowed = false;
		let spawnError;
		let killing = false;
		let stdout = "";
		let stderr = "";
		let outBytes = 0;
		let errBytes = 0;
		let lineBuffer = "";
		let timeoutTimer;
		let forceKillTimer;
		let postKillTimer;
		function cleanupTimers() {
			if (timeoutTimer) clearTimeout(timeoutTimer);
			if (forceKillTimer) clearTimeout(forceKillTimer);
			if (postKillTimer) clearTimeout(postKillTimer);
			timeoutTimer = void 0;
			forceKillTimer = void 0;
			postKillTimer = void 0;
			options.signal?.removeEventListener("abort", onAbort);
		}
		function flushLineBuffer() {
			if (options.onLine && lineBuffer.trim()) options.onLine(stripVTControlCharacters(lineBuffer).trim());
			lineBuffer = "";
		}
		function finish(code = null, signal = null) {
			if (settled) return;
			settled = true;
			cleanupTimers();
			flushLineBuffer();
			resolve({
				code,
				signal,
				stdout: stripVTControlCharacters(stdout),
				stderr: stripVTControlCharacters(stderr),
				timedOut,
				aborted,
				overflowed,
				...spawnError ? { spawnError } : {}
			});
		}
		function schedulePostKillClose() {
			if (postKillTimer) clearTimeout(postKillTimer);
			postKillTimer = setTimeout(() => {
				try {
					child.stdout?.destroy();
					child.stderr?.destroy();
				} catch {}
				finish(child.exitCode ?? null, child.signalCode ?? "SIGKILL");
			}, POST_KILL_CLOSE_MS);
			postKillTimer.unref?.();
		}
		function beginKill() {
			if (killing || settled) return;
			killing = true;
			if (timeoutTimer) clearTimeout(timeoutTimer);
			if (process$1.platform === "win32") {
				terminateChild(child).catch(() => {});
				schedulePostKillClose();
				return;
			}
			const pid = child.pid;
			let signalled = false;
			if (pid !== void 0 && pid > 1) signalled = signalProcessGroup(pid, "SIGTERM");
			if (!signalled && isChildAlive(child)) try {
				child.kill("SIGTERM");
			} catch {}
			forceKillTimer = setTimeout(() => {
				if (settled) return;
				if (pid !== void 0 && pid > 1 && processGroupAlive(pid)) signalProcessGroup(pid, "SIGKILL");
				if (isChildAlive(child)) try {
					child.kill("SIGKILL");
				} catch {}
				schedulePostKillClose();
			}, PROBE_FORCE_KILL_AFTER_MS);
			forceKillTimer.unref?.();
		}
		function onAbort() {
			if (killing || settled) return;
			aborted = true;
			beginKill();
		}
		function appendLineChunk(chunk) {
			if (!options.onLine) return;
			lineBuffer += chunk;
			const parts = lineBuffer.split(/\r?\n/);
			lineBuffer = parts.pop() ?? "";
			for (const part of parts) {
				const clean = stripVTControlCharacters(part).trim();
				if (clean) options.onLine(clean);
			}
		}
		child.stdout?.setEncoding("utf8").on("data", (chunk) => {
			if (settled || overflowed || killing) return;
			const size = Buffer$1.byteLength(chunk);
			if (outBytes + size > maxBytes) {
				overflowed = true;
				beginKill();
				return;
			}
			outBytes += size;
			stdout += chunk;
			appendLineChunk(chunk);
		});
		child.stderr?.setEncoding("utf8").on("data", (chunk) => {
			if (settled || overflowed || killing) return;
			const size = Buffer$1.byteLength(chunk);
			if (errBytes + size > maxBytes) {
				overflowed = true;
				beginKill();
				return;
			}
			errBytes += size;
			stderr += chunk;
			appendLineChunk(chunk);
		});
		child.once("error", (error) => {
			spawnError = error.message;
			finish(null, null);
		});
		child.once("close", (code, signal) => {
			if (killing && process$1.platform !== "win32" && child.pid !== void 0 && processGroupAlive(child.pid)) signalProcessGroup(child.pid, "SIGKILL");
			finish(code, signal);
		});
		timeoutTimer = setTimeout(() => {
			if (killing || settled) return;
			timedOut = true;
			beginKill();
		}, Math.max(0, timeoutMs));
		timeoutTimer.unref?.();
		if (options.signal?.aborted) {
			aborted = true;
			beginKill();
		} else options.signal?.addEventListener("abort", onAbort, { once: true });
	});
}
// src/host/utils/activity-diagnostic.ts
function displayFilePath(text) {
	return text.replace(/(^|[\s'"`(])\/([a-z]:[\\/])/gi, "$1$2");
}
function activityDiagnostic(text) {
	const line = redactDiagnostic(text).replace(/\b(?:bearer|basic)\s+[^\s,;]+/gi, "[redacted]").replace(/\b(?:[\w-]*token|api[_-]?key|password|secret|cookie|authorization)["']?\s*[:=].*/gi, "[redacted]").replace(/\b(?:sk-|gh[pousr]_|github_pat_)[\w-]+/g, "[redacted]").replace(/-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*/g, "[redacted]").trim().split(/[\r\n]/, 1)[0] ?? "";
	return displayFilePath(line.length > 512 ? `${line.slice(0, 511)}…` : line);
}
// src/host/activity-tool.ts
const TOOL_KINDS = [
	"command",
	"edit",
	"read",
	"search",
	"mcp",
	"web",
	"other"
];
const KERNELS = [
	"codex",
	"claude",
	"agy"
];
function toolCallKind(kind) {
	if (kind === "command") return "execute";
	if (kind === "edit") return "edit";
	if (kind === "read") return "read";
	if (kind === "search") return "search";
	if (kind === "web") return "fetch";
	return "other";
}
function resultText(result) {
	const tail = result.durationMs !== void 0 ? `\n\n[completed in ${result.durationMs}ms]` : "";
	const output = result.output ?? "";
	return output === "" ? tail.trim() || result.title : `${output}${tail}`;
}
/**
* Inert DSH tool that renders kernel activity or a steer checkpoint. Its body
* waits for a result or running snapshot; it never executes the operation.
*/
function kernelActivityTool(calls) {
	return {
		name: KERNEL_ACTIVITY_TOOL_NAME,
		description: "Display card for a tool that a local CLI kernel has already executed. The adapter emits it to show pending, completed, and failed kernel operations; do not call it yourself.",
		parameters: {
			type: "object",
			additionalProperties: false,
			properties: {
				activityId: {
					type: "string",
					description: "Adapter-issued identity correlating this card with the kernel event."
				},
				kernel: {
					type: "string",
					enum: [...KERNELS]
				},
				kind: {
					type: "string",
					enum: [...TOOL_KINDS]
				},
				name: {
					type: "string",
					description: "Original tool name reported by the kernel."
				},
				title: {
					type: "string",
					description: "Display title for the operation."
				},
				detail: { type: "string" },
				command: { type: "string" },
				cwd: { type: "string" }
			},
			required: [
				"activityId",
				"kernel",
				"kind",
				"name",
				"title"
			]
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					status: {
						type: "string",
						enum: [
							"completed",
							"failed",
							"running"
						]
					},
					kernel: {
						type: "string",
						enum: [...KERNELS]
					},
					kind: {
						type: "string",
						enum: [...TOOL_KINDS]
					},
					name: { type: "string" },
					title: { type: "string" },
					detail: { type: "string" },
					command: { type: "string" },
					cwd: { type: "string" },
					output: { type: "string" },
					exitCode: { type: "number" },
					durationMs: { type: "number" }
				},
				required: [
					"status",
					"kernel",
					"kind",
					"name",
					"title"
				]
			},
			render: (_args, value) => {
				return [{
					type: "text",
					text: resultText(value)
				}];
			},
			presentationMeta: (_args, value) => value
		},
		host: "independent",
		isConcurrencySafe: () => true,
		async execute(args, exec) {
			const input = args;
			if (typeof input?.activityId !== "string" || input.activityId === "") throw new Error("Missing kernel activity identity.");
			const result = await calls.wait(input.activityId, exec.signal);
			if (result.status === "failed") {
				const facts = [...result.exitCode !== void 0 ? [`exit code ${result.exitCode}`] : [], ...result.durationMs !== void 0 ? [`${result.durationMs}ms`] : []];
				const title = activityDiagnostic(result.title);
				const reason = activityDiagnostic(result.output ?? "");
				const fallback = result.kind === "read" || result.kind === "edit" || /^file\s/i.test(title) ? "内核未提供具体错误原因，请核对文件路径和访问权限。" : "内核未提供具体错误原因。";
				const tail = reason && reason !== title ? reason : fallback;
				throw new Error(`Kernel tool failed${facts.length > 0 ? ` (${facts.join(", ")})` : ""}: ${title}\n${tail}`);
			}
			return result;
		},
		presentCall(args) {
			const input = args;
			if (typeof input?.title !== "string") return void 0;
			if (input.kind === "command") return {
				card: "terminal",
				title: input.command ?? input.title,
				...input.cwd ? { cwd: input.cwd } : {},
				...input.detail ? { description: input.detail.split("\n")[0].slice(0, 240) } : {}
			};
			return {
				card: "generic",
				title: input.title,
				kind: toolCallKind(input.kind),
				...input.detail ? { rawInput: input.detail } : input.command ? { rawInput: input.command } : {}
			};
		},
		presentResult(_args, result) {
			if (result.isError) return void 0;
			const value = result.meta;
			if (value === void 0 || typeof value !== "object") return void 0;
			const tail = value.durationMs !== void 0 ? `\n\n[completed in ${value.durationMs}ms]` : "";
			if (value.kind === "command") return {
				card: "terminal",
				title: value.command ?? value.title,
				...value.output !== void 0 ? { output: `${value.output}${tail}` } : tail !== "" ? { output: tail.trim() } : {},
				...value.exitCode !== void 0 ? { exitCode: value.exitCode } : {}
			};
			const content = [{
				type: "text",
				text: resultText(value)
			}];
			return {
				card: "generic",
				title: value.title,
				content
			};
		}
	};
}
// src/host/context-window.ts
/** Key into the optional contextWindowOverrides map: "<kernelId>/<modelId>". */
function contextWindowOverrideKey(kernelId, model) {
	return `${kernelId}/${model}`;
}
/**
* Validate host-supplied context budget overrides without letting a malformed
* entry fail plugin startup or leak into model metadata.
*/
function parseContextWindowOverrides(raw, onWarning) {
	const overrides = /* @__PURE__ */ new Map();
	if (raw === void 0) return overrides;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		onWarning?.("Ignoring contextWindowOverrides: expected an object keyed by \"<kernelId>/<modelId>\".");
		return overrides;
	}
	for (const [key, value] of Object.entries(raw)) {
		const slash = key.indexOf("/");
		const kernelId = slash > 0 ? key.slice(0, slash) : "";
		const model = slash > 0 ? key.slice(slash + 1) : "";
		if (!isKernelId(kernelId) || model === "" || model.trim() !== model || model.startsWith("/")) {
			onWarning?.(`Ignoring contextWindowOverrides entry "${key}": expected "<kernelId>/<modelId>" with kernelId codex, claude, or agy.`);
			continue;
		}
		if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
			onWarning?.(`Ignoring contextWindowOverrides entry "${key}": contextWindow must be a positive safe integer.`);
			continue;
		}
		overrides.set(contextWindowOverrideKey(kernelId, model), value);
	}
	return overrides;
}
// src/host/utils/network.ts
const NETWORK_ERROR_RE = new RegExp([
	String.raw`\b(?:post|get|head|put|delete|patch)\s+"https?:\/\/[^"]+":`,
	String.raw`\b(?:dial|read|write|proxyconnect)\s+(?:tcp|udp)\b`,
	String.raw`\bi\/o timeout\b`,
	String.raw`\bcontext deadline exceeded\b`,
	String.raw`\bclient\.timeout exceeded\b`,
	String.raw`(?:^|[\s:])unexpected\s+eof\b`,
	String.raw`:\s*eof(?:[\s)"]|$)`,
	String.raw`\bhttp2:\s*client connection lost\b`,
	String.raw`\bno such host\b`,
	String.raw`\b(?:wsarecv|wsasend):`,
	String.raw`\bx509:\s*certificate\b`,
	String.raw`\b(?:econnrefused|econnreset|econnaborted|etimedout|enotfound|eai_again|ehostunreach|enetunreach|enetdown|epipe)\b`,
	String.raw`\berr_(?:connection_(?:refused|reset|closed|aborted|timed_out)|timed_out|proxy_connection_failed|name_not_resolved|socket_closed|tls_|ssl_)`,
	String.raw`\bund_err_(?:connect_timeout|socket|headers_timeout|body_timeout)\b`,
	String.raw`\bfetch failed\b`,
	String.raw`\bsocket hang up\b`,
	String.raw`\bconnection (?:reset|refused|timed out|closed|aborted)\b`,
	String.raw`\bbroken pipe\b`,
	String.raw`\b(?:network|host) (?:is )?unreachable\b`,
	String.raw`\btemporary failure in name resolution\b`,
	String.raw`\bdns (?:lookup |resolution )?failed\b`,
	String.raw`\bfailed to lookup address\b`,
	String.raw`\berror (?:sending request|trying to connect)\b`,
	String.raw`\bproxy (?:error|connect|connection|timeout)\b`,
	String.raw`\b(?:unable|failed|could not) (?:to )?(?:connect|reach)\b`,
	String.raw`\b(?:request|connect|connection|network|socket|read|write)\s+timed?\s*out\b`,
	String.raw`\bnetwork (?:error|timeout|failure)\b`,
	String.raw`\btls handshake\b`,
	String.raw`\b(?:unable to verify the first|self[- ]signed) certificate\b`,
	String.raw`\b(?:bad gateway|gateway timeout)\b`
].join("|"), "i");
function isNetworkError(text) {
	const clean = stripVTControlCharacters(String(text ?? "")).trim();
	if (!clean) return false;
	return NETWORK_ERROR_RE.test(clean);
}
// src/host/drivers/agy-context.ts
/**
* agy advertises Gemini's nominal 1 MiB window, but its ACP executor
* checkpoints at 512,000 tokens. Report the effective budget so DSH
* compaction runs before agy silently rewrites the conversation.
*/
const AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW = 512e3;
const GEMINI_MODEL_ID = /^(?:\w[\w.-]*\/)*gemini(?:$|[-._:])/i;
const NON_CHAT_GEMINI_MODEL_ID = /(?:^|\/)gemini[-._:](?:embedding|embed)(?:[-._:]|$)/i;
const CONTEXT_WINDOW_KEYS = [
	"contextWindow",
	"context_window",
	"maxContextTokens",
	"max_context_tokens"
];
function isRecord$2(value) {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
/** Only positive safe integers are valid for DSH model context metadata. */
function validContextWindow$1(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : void 0;
}
/** Recognise Gemini chat model ids, including custom gateway aliases such as gemini-4-helium. */
function isAgyGeminiModel(modelId) {
	const id = modelId.trim();
	return id !== "" && GEMINI_MODEL_ID.test(id) && !NON_CHAT_GEMINI_MODEL_ID.test(id);
}
/** Read context metadata from an ACP model entry, CLI row, or option when a peer does provide it. */
function readContextWindow(source) {
	if (!isRecord$2(source)) return void 0;
	for (const key of CONTEXT_WINDOW_KEYS) {
		const value = validContextWindow$1(source[key]);
		if (value !== void 0) return value;
	}
	if (isRecord$2(source._meta)) for (const key of CONTEXT_WINDOW_KEYS) {
		const value = validContextWindow$1(source._meta[key]);
		if (value !== void 0) return value;
	}
}
/**
* Resolve the agy budget for one concrete model. Explicit user overrides win
* over peer metadata, while agy Gemini models never exceed the measured cap.
*/
function effectiveAgyContextWindow(modelId, reported, override) {
	const gemini = isAgyGeminiModel(modelId);
	const explicit = validContextWindow$1(override);
	if (explicit !== void 0) return gemini ? Math.min(explicit, AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW) : explicit;
	const metadata = validContextWindow$1(reported);
	if (gemini) return metadata === void 0 ? AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW : Math.min(metadata, AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW);
	return metadata;
}
function defaultModelWindow(query) {
	const overrideFor = query.overrideFor;
	const aliasOverride = validContextWindow$1(overrideFor?.(DEFAULT_MODEL_ID));
	const defaultModel = query.models.find((model) => model.isDefault === true);
	if (defaultModel) {
		if (aliasOverride !== void 0) return effectiveAgyContextWindow(defaultModel.id, void 0, aliasOverride);
		return effectiveAgyContextWindow(defaultModel.id, defaultModel.contextWindow, overrideFor?.(defaultModel.id));
	}
	if (query.models.length === 0) return aliasOverride;
	const windows = query.models.map((model) => effectiveAgyContextWindow(model.id, model.contextWindow, overrideFor?.(model.id)));
	if (aliasOverride !== void 0) return query.models.some((model) => isAgyGeminiModel(model.id)) ? Math.min(aliasOverride, AGY_GEMINI_EFFECTIVE_CONTEXT_WINDOW) : aliasOverride;
	const first = windows[0];
	if (first !== void 0 && windows.every((window) => window === first)) return first;
	if (query.models.every((model) => isAgyGeminiModel(model.id))) return Math.min(...windows.filter((window) => window !== void 0));
}
/** Resolve model metadata for LocalKernelAdapter, including the synthetic default alias. */
function resolveAgyContextWindow(query) {
	if (query.model === "default") return defaultModelWindow(query);
	return effectiveAgyContextWindow(query.model, query.matched?.contextWindow, query.overrideFor?.(query.model));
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
const MAX_LINE_CHARS = 67108864;
const MAX_STDERR_LINES = 30;
const EXIT_DRAIN_GRACE_MS = 250;
/**
* Line assembly adapted from DS Bot's lines.js. A single oversized line is
* dropped without discarding the other lines in the same chunk, and without
* closing the transport: tool output can legitimately contain a huge JSON
* line while later (<limit) messages remain valid.
*/
function lineSplitter(onLine, { maxLineChars = MAX_LINE_CHARS } = {}) {
	let pieces = [];
	let pendingChars = 0;
	let dropping = false;
	return (chunk) => {
		let start = 0;
		let at = chunk.indexOf("\n", start);
		while (at !== -1) {
			const slice = chunk.slice(start, at);
			start = at + 1;
			if (dropping) {
				dropping = false;
				pieces = [];
				pendingChars = 0;
				at = chunk.indexOf("\n", start);
				continue;
			}
			if (pendingChars + slice.length > maxLineChars) {
				pieces = [];
				pendingChars = 0;
				at = chunk.indexOf("\n", start);
				continue;
			}
			pieces.push(slice);
			pendingChars += slice.length;
			const line = pieces.join("").trim();
			pieces = [];
			pendingChars = 0;
			if (line !== "") onLine(line);
			at = chunk.indexOf("\n", start);
		}
		if (start < chunk.length) {
			if (dropping) return;
			const tail = chunk.slice(start);
			if (pendingChars + tail.length > maxLineChars) {
				dropping = true;
				pieces = [];
				pendingChars = 0;
				return;
			}
			pieces.push(tail);
			pendingChars += tail.length;
		}
	};
}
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
	splitLine;
	closed = false;
	closePromise;
	exitDrainTimer;
	streamsDestroyed = false;
	constructor(options) {
		this.options = options;
		this.splitLine = lineSplitter((line) => this.handleLine(line), { maxLineChars: options.maxLineChars ?? 67108864 });
		this.child = spawn(options.file, [...options.args], {
			cwd: options.cwd,
			env: options.env ?? envForExecutable(options.file),
			detached: process$1.platform !== "win32",
			stdio: [
				"pipe",
				"pipe",
				"pipe"
			],
			windowsHide: true
		});
		this.child.stdin?.on("error", () => {});
		this.child.stdout?.setEncoding("utf8");
		this.child.stdout?.on("data", (chunk) => this.feedStdout(String(chunk)));
		this.child.stdout?.on("end", () => this.flushStdout());
		this.child.stdout?.on("error", () => {});
		this.child.stderr?.setEncoding("utf8");
		this.child.stderr?.on("data", (chunk) => {
			for (const line of redactDiagnostic(String(chunk)).split(/\r?\n/)) {
				const trimmed = line.trim();
				if (trimmed) {
					this.stderrLines.push(trimmed);
					if (this.stderrLines.length > MAX_STDERR_LINES) this.stderrLines.shift();
				}
			}
		});
		this.child.stderr?.on("error", () => {});
		this.child.once("error", (error) => {
			this.handleProcessEnded(null, null, error instanceof Error ? error : new Error(String(error)));
		});
		this.child.once("exit", (code, signal) => {
			if (this.closed || this.exitDrainTimer) return;
			this.exitDrainTimer = setTimeout(() => {
				this.exitDrainTimer = void 0;
				this.handleProcessEnded(code, signal);
			}, EXIT_DRAIN_GRACE_MS);
			this.exitDrainTimer.unref?.();
		});
		this.child.once("close", (code, signal) => {
			if (this.exitDrainTimer) {
				clearTimeout(this.exitDrainTimer);
				this.exitDrainTimer = void 0;
			}
			this.handleProcessEnded(code, signal);
		});
	}
	get dead() {
		return this.closed;
	}
	stderrTail() {
		return [...this.stderrLines];
	}
	sendRaw(payload, callback) {
		if (this.closed || !this.child.stdin?.writable) throw new Error("CLI transport is closed.");
		this.child.stdin.write(`${JSON.stringify(payload)}\n`, callback);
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
		if (opts.signal?.aborted) return Promise.reject(opts.signal.reason ?? /* @__PURE__ */ new Error("Request aborted."));
		const id = this.nextId++;
		const timeoutMs = opts.timeoutMs ?? 6e4;
		return new Promise((resolve, reject) => {
			let timer;
			let sent = false;
			const markSent = () => {
				if (sent || opts.signal?.aborted) return;
				sent = true;
				try {
					opts.onSent?.();
				} catch {}
			};
			const cleanup = () => {
				clearTimeout(timer);
				opts.signal?.removeEventListener("abort", onAbort);
			};
			const fail = (error) => {
				if (!this.pending.delete(id)) return;
				cleanup();
				reject(error);
			};
			function onAbort() {
				fail(opts.signal?.reason ?? /* @__PURE__ */ new Error("Request aborted."));
			}
			this.pending.set(id, {
				onReply: (result, error) => {
					markSent();
					try {
						opts.onReply?.(result, error);
					} catch {}
				},
				resolve: (value) => {
					cleanup();
					resolve(value);
				},
				reject: (error) => {
					cleanup();
					reject(error);
				}
			});
			if (timeoutMs > 0) {
				timer = setTimeout(() => fail(/* @__PURE__ */ new Error(`RPC request "${method}" timed out after ${timeoutMs}ms.`)), timeoutMs);
				timer.unref?.();
			}
			opts.signal?.addEventListener("abort", onAbort, { once: true });
			try {
				opts.onBeforeSend?.();
				if (!this.pending.has(id)) return;
				this.sendRaw({
					jsonrpc: "2.0",
					id,
					method,
					...params !== void 0 ? { params } : {}
				}, (error) => {
					if (error) fail(error);
					else if (this.pending.has(id)) markSent();
				});
			} catch (error) {
				fail(error);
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
		if (this.exitDrainTimer) {
			clearTimeout(this.exitDrainTimer);
			this.exitDrainTimer = void 0;
		}
		this.closePromise = (async () => {
			this.fail(/* @__PURE__ */ new Error("CLI transport closed."));
			try {
				this.child.stdin?.end();
			} catch {}
			try {
				await terminateChild(this.child);
			} catch {}
			this.destroyStreams();
		})();
		return await this.closePromise;
	}
	destroyStreams() {
		if (this.streamsDestroyed) return;
		this.streamsDestroyed = true;
		try {
			this.child.stdout?.removeAllListeners("data");
			this.child.stdout?.removeAllListeners("end");
			this.child.stderr?.removeAllListeners("data");
			this.child.stderr?.removeAllListeners("end");
		} catch {}
		try {
			this.child.stdin?.destroy();
		} catch {}
		try {
			this.child.stdout?.destroy();
		} catch {}
		try {
			this.child.stderr?.destroy();
		} catch {}
	}
	handleProcessEnded(code, signal, error) {
		if (this.closed) return;
		if (this.exitDrainTimer) {
			clearTimeout(this.exitDrainTimer);
			this.exitDrainTimer = void 0;
		}
		this.flushStdout();
		const detail = this.stderrLines.length > 0 ? `: ${this.stderrLines.slice(-3).join(" | ")}` : "";
		const reason = error ?? (code === 0 ? /* @__PURE__ */ new Error("CLI process exited.") : /* @__PURE__ */ new Error(`CLI process exited (code=${code ?? "null"}, signal=${signal ?? "none"})${detail}`));
		try {
			this.fail(reason);
		} finally {
			this.destroyStreams();
		}
	}
	feedStdout(chunk) {
		if (this.closed) return;
		this.splitLine(chunk);
	}
	flushStdout() {
		if (this.closed) return;
		this.feedStdout("\n");
	}
	fail(error) {
		const wasClosed = this.closed;
		this.closed = true;
		if (this.exitDrainTimer) {
			clearTimeout(this.exitDrainTimer);
			this.exitDrainTimer = void 0;
		}
		for (const entry of this.pending.values()) entry.reject(error);
		this.pending.clear();
		if (!wasClosed) try {
			this.options.onExit?.(error);
		} catch {}
	}
	handleLine(line) {
		if (this.closed) return;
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
		try {
			this.options.onMessage?.(record);
		} catch {}
		const msg = record;
		if (typeof msg.id === "number" && msg.method === void 0 && ("result" in record || "error" in record)) {
			const entry = this.pending.get(msg.id);
			if (!entry) return;
			this.pending.delete(msg.id);
			entry.onReply(msg.result, msg.error);
			if (msg.error !== void 0 && msg.error !== null) {
				const raw = msg.error;
				const obj = raw !== null && typeof raw === "object" ? raw : void 0;
				const err = new Error(typeof obj?.message === "string" && obj.message ? obj.message : typeof raw === "string" ? raw : "JSON-RPC error");
				if (typeof obj?.code === "number") err.code = obj.code;
				if (obj && "data" in obj) err.data = obj.data;
				entry.reject(err);
			} else entry.resolve(msg.result);
			return;
		}
		if (msg.id !== void 0 && typeof msg.method === "string") {
			if (typeof msg.id !== "string" && typeof msg.id !== "number") return;
			const reqId = msg.id;
			const method = msg.method;
			const fail = (error) => {
				const code = error && typeof error === "object" && typeof error.code === "number" ? error.code : -32603;
				this.respondError(reqId, code, error instanceof Error ? error.message : String(error));
			};
			if (!this.options.onRequest) {
				this.respondError(reqId, -32601, `Method not handled: ${method}`);
				return;
			}
			let answer;
			try {
				answer = this.options.onRequest(reqId, method, msg.params);
			} catch (error) {
				fail(error);
				return;
			}
			Promise.resolve(answer).then((result) => this.respond(reqId, result ?? {})).catch(fail);
			return;
		}
		if (typeof msg.method === "string") try {
			this.options.onNotification?.(msg.method, msg.params);
		} catch {}
	}
};
// src/host/drivers/agy.ts
const DEFAULT_CANCEL_ACK_TIMEOUT_MS = 3e3;
const ACK_TIMED_OUT_MESSAGE = "Antigravity ACP did not acknowledge cancel in time.";
const CHANGE_KINDS = /* @__PURE__ */ new Set([
	"edit",
	"delete",
	"move",
	"execute"
]);
const VERBS = {
	read: "Read",
	edit: "Edit",
	delete: "Delete",
	move: "Move",
	search: "Search",
	execute: "Run",
	think: "Think",
	fetch: "Fetch"
};
const ANONYMOUS_MCP_TITLE = /^mcp(?:\s*:\s*tool)?$/i;
function isRecord$1(value) {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function configOptionKey(option) {
	return option.category ?? option.id;
}
function configOptionsOf(options, category) {
	return options.find((option) => configOptionKey(option) === category);
}
function validConfigOptions(raw) {
	return Array.isArray(raw) ? raw.filter((option) => isRecord$1(option) && (typeof option.id === "string" || typeof option.category === "string")) : [];
}
function mergeConfigOptions(previous, incoming) {
	if (incoming.length === 0) return [...previous];
	const priorModel = configOptionsOf(previous, "model");
	const nextModel = configOptionsOf(incoming, "model");
	if (nextModel && nextModel.options === void 0 && priorModel?.options) incoming = incoming.map((option) => option === nextModel ? {
		...option,
		options: priorModel.options
	} : option);
	if (configOptionsOf(incoming, "model") !== void 0 && configOptionsOf(incoming, "mode") !== void 0 || previous.length === 0) return [...incoming];
	const replacements = /* @__PURE__ */ new Map();
	const anonymous = [];
	for (const option of incoming) {
		const key = configOptionKey(option);
		if (key === "") anonymous.push(option);
		else replacements.set(key, option);
	}
	const previousModel = configOptionsOf(previous, "model")?.currentValue;
	const incomingModel = configOptionsOf(incoming, "model")?.currentValue;
	const dropPriorThought = incomingModel !== void 0 && previousModel !== void 0 && incomingModel !== previousModel && !replacements.has("thought_level");
	const seen = /* @__PURE__ */ new Set();
	const merged = [];
	for (const option of previous) {
		const key = configOptionKey(option);
		if (dropPriorThought && key === "thought_level") continue;
		if (key !== "" && replacements.has(key)) {
			if (!seen.has(key)) {
				seen.add(key);
				merged.push(replacements.get(key));
			}
		} else merged.push(option);
	}
	for (const [key, option] of replacements) if (!seen.has(key)) merged.push(option);
	return [...merged, ...anonymous];
}
function configOptionValue(options, category) {
	const value = configOptionsOf(options, category)?.currentValue;
	return typeof value === "string" && value !== "" ? value : void 0;
}
function acpChunkText(content) {
	return (Array.isArray(content) ? content : [content]).map((block) => isRecord$1(block) && block.type === "text" && typeof block.text === "string" ? block.text : "").join("");
}
function flattenOptions(items) {
	if (!Array.isArray(items)) return [];
	const out = [];
	for (const item of items) {
		if (!isRecord$1(item)) continue;
		if (Array.isArray(item.options)) out.push(...flattenOptions(item.options));
		else if (typeof item.value === "string" && item.value.trim()) {
			const contextWindow = readContextWindow(item);
			out.push({
				value: item.value.trim(),
				name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.value.trim(),
				...typeof item.description === "string" && item.description.trim() ? { description: item.description.trim() } : {},
				...contextWindow !== void 0 ? { contextWindow } : {}
			});
		}
	}
	return out;
}
function agyModeValue(permissionMode) {
	if (permissionMode === "read-only") return "default";
	if (permissionMode === "full-access") return "auto";
	return "accept-edits";
}
function modeRefused(mode, detail) {
	const extra = detail instanceof Error ? `: ${detail.message}` : "";
	return Object.assign(/* @__PURE__ */ new Error(`Antigravity did not switch to a "${mode}" mode, so the turn did not start${extra}`), { code: "LOCAL_AGENT_MODE" });
}
function acpMcpModes(init, mcp) {
	if (!mcp) return ["none"];
	const caps = init.agentCapabilities && typeof init.agentCapabilities === "object" ? init.agentCapabilities : void 0;
	if ((caps?.mcpCapabilities ?? caps?.mcp_capabilities)?.http === false) return ["stdio", "none"];
	return [
		"http",
		"stdio",
		"none"
	];
}
function fatalSessionError(error) {
	if (isRecord$1(error) && [
		"LOCAL_AGENT_MODEL",
		"LOCAL_AGENT_EXIT",
		"LOCAL_AGENT_SIGNIN",
		"LOCAL_AGENT_QUOTA",
		"LOCAL_AGENT_BUSY",
		"TRANSPORT",
		"INPUT_CONTENT_BLOCKED",
		"CONTEXT_WINDOW_EXCEEDED"
	].includes(String(error.code))) return true;
	if (isRecord$1(error) && typeof error.status === "number" && ([
		401,
		403,
		408,
		429
	].includes(error.status) || error.status >= 500)) return true;
	const data = isRecord$1(error) ? error.data : void 0;
	return [
		error,
		data,
		isRecord$1(data) ? data.error : void 0
	].some((item) => {
		if (!isRecord$1(item)) return false;
		const detail = `${item.message ?? item.detail ?? ""} ${item.code ?? ""}`;
		return isNetworkError(detail) || /not signed in|not logged in|login required|unauthorized|authentication|unauthenticated|auth failed|local agent signin|timed out|timeout/i.test(detail.replace(/[_-]/g, " ")) || item.code === -32e3;
	});
}
function acpMcpServers(mcp, mode) {
	if (!mcp || mode === "none") return [];
	if (mode === "stdio") return [{
		name: mcp.name,
		command: process$1.execPath,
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
	if (toolCall.kind !== void 0 && toolCall.kind !== "other" && toolCall.kind !== "mcp" || acpToolCommand(toolCall) !== void 0) return false;
	const meta = isRecord$1(toolCall._meta) ? toolCall._meta : void 0;
	if ([
		data.mcpServer,
		data.serverName,
		toolCall.mcpServer,
		toolCall.serverName,
		meta?.mcpServer,
		meta?.serverName
	].filter((value) => value !== void 0).some((value) => value !== serverName)) return false;
	const name = acpToolNameOf(toolCall);
	if (name === "call_mcp_tool") {
		const targets = [toolCall.rawInput, toolCall.args].filter(isRecord$1).flatMap((input) => [
			input.ServerName,
			input.serverName,
			input.mcpServer
		]).filter((value) => value !== void 0);
		return targets.length > 0 && targets.every((value) => value === serverName);
	}
	if (name !== "") return name.startsWith(`mcp__${serverName}__`) || name.startsWith(`mcp_${serverName}_`) || name.startsWith(`${serverName}__`) || name.startsWith(`${serverName}:`) || name.startsWith(`${serverName}/`);
	return data.mcpServer === serverName || meta?.mcpServer === serverName || meta?.serverName === serverName || String(meta?.["cognition.ai/permissionRule"] ?? "").startsWith(`mcp__${serverName}__`);
}
function acpInputOf(call) {
	return isRecord$1(call.rawInput) ? call.rawInput : {};
}
function acpCallInputOf(call) {
	const raw = acpInputOf(call);
	return isRecord$1(call.args) ? {
		...call.args,
		...raw
	} : raw;
}
function acpToolNameOf(call) {
	return String(call.name ?? call.toolName ?? (isRecord$1(call._meta) ? call._meta["cognition.ai/toolName"] : "") ?? "").trim();
}
function nativeQuestions(call) {
	let raw = acpCallInputOf(call).questions;
	if (typeof raw === "string") try {
		raw = JSON.parse(raw);
	} catch {
		return;
	}
	if (!Array.isArray(raw) || !raw.length) return void 0;
	const questions = [];
	for (const item of raw) {
		if (!isRecord$1(item) || typeof item.question !== "string" || !item.question.trim()) return void 0;
		const options = [];
		if (item.options !== void 0 && !Array.isArray(item.options)) return void 0;
		for (const option of item.options ?? []) {
			const label = typeof option === "string" ? option : isRecord$1(option) ? option.label : void 0;
			if (typeof label !== "string" || !label.trim()) return void 0;
			options.push({
				label,
				...isRecord$1(option) && typeof option.description === "string" ? { description: option.description } : {}
			});
		}
		questions.push({
			id: `q${questions.length + 1}`,
			question: item.question.trim(),
			...typeof item.header === "string" ? { header: item.header } : {},
			...options.length ? { options } : {},
			multiSelect: item.is_multi_select === true || item.multi_select === true || item.multiSelect === true,
			isSecret: item.is_secret === true || item.isSecret === true
		});
	}
	return questions;
}
function acpDescribeCall(call) {
	const input = acpCallInputOf(call);
	const command = input.command ?? input.cmd ?? input.CommandLine;
	const hasCommand = typeof command === "string" && command !== "";
	const locationText = (Array.isArray(call.locations) ? call.locations : []).map((location) => isRecord$1(location) && typeof location.path === "string" ? location.path : void 0).filter((path) => Boolean(path)).join(", ");
	const target = hasCommand ? `\`${command.length > 160 ? `${command.slice(0, 157)}…` : command}\`` : locationText || input.path || input.file_path || input.Path || input.TargetFile || input.AbsolutePath || input.FilePath || input.url || input.query || input.pattern || "";
	const kind = typeof call.kind === "string" ? call.kind : void 0;
	const verb = kind !== void 0 ? VERBS[kind] : void 0;
	const display = (value) => hasCommand ? value : displayFilePath(value);
	const title = typeof call.title === "string" && call.title.trim() !== "" ? display(call.title.trim()) : void 0;
	const label = display(String(target));
	const rawTarget = label.replaceAll("`", "");
	if (title !== void 0 && (target === "" || title.includes(rawTarget) && (verb === void 0 || title !== rawTarget))) return title;
	if (verb !== void 0 && target !== "") return `${verb} ${label}`;
	return [title ?? verb ?? "Use a tool", label].filter(Boolean).join(": ");
}
function acpToolKind(kind) {
	if (kind === "execute") return "command";
	if (kind === "read") return "read";
	if (kind === "edit" || kind === "delete" || kind === "move") return "edit";
	if (kind === "search") return "search";
	if (kind === "fetch") return "web";
	return "other";
}
function acpToolCommand(call) {
	const input = acpCallInputOf(call);
	const command = input.CommandLine ?? input.command ?? input.cmd;
	return typeof command === "string" && command.trim() !== "" ? command.trim() : void 0;
}
function acpToolOutput(call) {
	const raw = isRecord$1(call.rawOutput) ? call.rawOutput : void 0;
	const exitCode = [
		raw?.exit_code,
		raw?.exitCode,
		call.exitCode,
		call.exit_code
	].find((code) => typeof code === "number" && Number.isFinite(code));
	const failed = call.status === "failed" || call.status === "cancelled" || exitCode !== void 0 && exitCode !== 0;
	const parts = [];
	for (const content of [call.content, raw?.content]) {
		if (!Array.isArray(content)) continue;
		for (const value of content) {
			if (!isRecord$1(value)) continue;
			if (value.type === "content" && isRecord$1(value.content) && value.content.type === "text" && typeof value.content.text === "string") parts.push(value.content.text);
			else if (value.type === "text" && typeof value.text === "string") parts.push(value.text);
		}
		if (parts.length > 0) break;
	}
	const firstText = (...values) => values.find((value) => typeof value === "string" && value.trim() !== "") ?? "";
	let text = firstText(call.rawOutput, raw?.output, raw?.text, raw?.content, parts.join("\n"));
	if (failed) {
		const error = raw?.error ?? call.error;
		const detail = isRecord$1(error) ? error : void 0;
		const code = detail?.code ?? raw?.errorCode ?? raw?.error_code ?? raw?.code ?? call.errorCode ?? call.code;
		const label = typeof code === "number" || typeof code === "string" ? String(code).trim() : "";
		const reason = firstText(error, detail?.message, detail?.reason, raw?.errorMessage, raw?.error_message, call.errorMessage, raw?.stderr, call.stderr, raw?.message, call.message, raw?.reason, call.reason) || (label ? "" : firstText(...parts, text));
		text = activityDiagnostic([label && !reason.includes(label) ? label : "", reason].filter(Boolean).join(": "));
		if (!text && call.status === "cancelled") text = "Cancelled by the kernel.";
	}
	return {
		...text !== "" ? { text } : {},
		...exitCode !== void 0 ? { exitCode } : {}
	};
}
function acpDetailText(call, action) {
	const lines = Object.entries(acpCallInputOf(call)).filter(([, value]) => value !== void 0 && value !== null && value !== "").map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]).filter(([, value]) => !action.includes(value) && !action.includes(displayFilePath(value))).map(([key, value]) => `${key}: ${value}`);
	const paths = (Array.isArray(call.locations) ? call.locations : []).map((location) => isRecord$1(location) && typeof location.path === "string" ? location.path : void 0).filter((path) => typeof path === "string" && path !== "" && !action.includes(displayFilePath(path)));
	if (paths.length > 0) lines.push(paths.join(", "));
	return lines.join("\n").slice(0, 4e3);
}
function mergeAcpCall(known, update) {
	const merged = { ...known ?? {} };
	for (const [key, value] of Object.entries(update)) {
		if (key === "sessionUpdate" || value === void 0 || value === null) continue;
		merged[key] = value;
	}
	for (const key of [
		"_meta",
		"args",
		"rawInput"
	]) if (isRecord$1(known?.[key]) && isRecord$1(update[key])) merged[key] = {
		...known[key],
		...update[key]
	};
	return merged;
}
function isAnonymousMcpPlaceholder(call) {
	const title = typeof call.title === "string" ? call.title.trim() : "";
	if (!ANONYMOUS_MCP_TITLE.test(title)) return false;
	if (call.name !== void 0 || call.toolName !== void 0) return false;
	if (Object.keys(acpInputOf(call)).length > 0) return false;
	if ((Array.isArray(call.locations) ? call.locations.length : 0) > 0) return false;
	const meta = call._meta;
	if (isRecord$1(meta) && (meta.mcpServer !== void 0 || meta.serverName !== void 0 || meta["cognition.ai/toolName"] !== void 0 || meta["cognition.ai/permissionRule"] !== void 0)) return false;
	return true;
}
const ACP_META_TOOL_NAMES = /* @__PURE__ */ new Set([
	"search_tool",
	"search_tools",
	"use_tool",
	"list_tools",
	"tool_search",
	"toolsearch",
	"load_tool",
	"discover_tool",
	"discover_tools"
]);
function isMetaAcpCall(call) {
	const base = acpToolNameOf(call).replace(/^mcp(?:__|_)/i, "").split(/__|[:/]/).map((part) => part.trim()).filter(Boolean).at(-1) ?? "";
	if (ACP_META_TOOL_NAMES.has(base.toLowerCase())) return true;
	const title = typeof call.title === "string" ? call.title.trim() : "";
	if (title === "") return false;
	const first = title.split(/[\s:()[\]/]+/)[0] ?? "";
	return ACP_META_TOOL_NAMES.has(first.replace(/^mcp(?:__|_)/i, "").toLowerCase());
}
function acpStepsDescription(update) {
	if (update.name !== "update_steps" || !isRecord$1(update.rawInput)) return void 0;
	const steps = update.rawInput.steps;
	if (!Array.isArray(steps) || steps.length === 0) return void 0;
	const summary = steps.map((step) => {
		if (!isRecord$1(step)) return "";
		return `${step.status === "completed" || step.status === "done" ? "[x]" : step.status === "in_progress" ? "[~]" : "[ ]"} ${String(step.title ?? "")}`;
	}).filter(Boolean).join(" | ");
	return summary ? `Steps: ${summary}` : void 0;
}
const EFFORT_ORDER$1 = [
	"off",
	"none",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
];
function variantLevel(id, base) {
	return EFFORT_ORDER$1.find((level) => id === `${base}-${level}`);
}
function modelUnavailable(model) {
	return Object.assign(/* @__PURE__ */ new Error(`Antigravity 无法选择模型或思考档位“${model}”。请刷新模型列表并重新选择。`), { code: "LOCAL_AGENT_MODEL" });
}
function rememberAvailableModels(catalog, result) {
	const available = isRecord$1(result.models) && Array.isArray(result.models.availableModels) ? result.models.availableModels : [];
	for (const raw of available) {
		if (!isRecord$1(raw)) continue;
		const modelId = raw.modelId ?? raw.id;
		const id = typeof modelId === "string" ? modelId.trim() : "";
		if (!id) continue;
		const reportedWindow = readContextWindow(raw);
		const contextWindow = reportedWindow !== void 0 ? effectiveAgyContextWindow(id, reportedWindow) : validContextWindow$1(catalog.get(id)?.contextWindow) ?? effectiveAgyContextWindow(id);
		const native = isRecord$1(raw._meta) ? raw._meta.reasoningEfforts : void 0;
		const efforts = [];
		if (Array.isArray(native)) for (const item of native) {
			const entry = isRecord$1(item) ? item : {
				id: item,
				name: item
			};
			const value = entry.id ?? entry.value ?? entry.name;
			if (typeof value === "string" && value.trim()) efforts.push({
				id: value.trim(),
				name: String(entry.name ?? entry.label ?? value)
			});
		}
		catalog.set(id, {
			...catalog.get(id),
			id,
			name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
			...typeof raw.description === "string" && raw.description.trim() ? { description: raw.description.trim() } : {},
			...contextWindow !== void 0 ? { contextWindow } : {},
			...Array.isArray(native) ? { reasoningEfforts: efforts } : {}
		});
	}
}
function modelsFromCatalog(config, catalog, supportsImages, observed, defaultModelId) {
	const inputModalities = supportsImages ? ["text", "image"] : ["text"];
	const bases = /* @__PURE__ */ new Map();
	for (const { value: id, ...item } of flattenOptions(configOptionsOf(config, "model")?.options)) bases.set(id, {
		id,
		...item
	});
	const thought = configOptionsOf(config, "thought_level");
	const shared = flattenOptions(thought?.options).map(({ value: id, ...item }) => ({
		id,
		...item
	}));
	const vocabulary = [.../* @__PURE__ */ new Set([...EFFORT_ORDER$1, ...shared.map((item) => item.id)])];
	const groups = /* @__PURE__ */ new Map();
	for (const model of catalog.values()) {
		if (bases.has(model.id)) continue;
		const suffix = vocabulary.find((level) => model.id.endsWith(`-${level}`));
		if (!suffix) continue;
		const base = model.id.slice(0, -suffix.length - 1);
		const levels = groups.get(base) ?? /* @__PURE__ */ new Map();
		levels.set(suffix, model);
		groups.set(base, levels);
	}
	const tiered = [...bases.keys()].some((id) => groups.has(id));
	const consumed = /* @__PURE__ */ new Set();
	if (tiered) for (const [id, levels] of groups) {
		if (!bases.has(id)) {
			if (levels.size < 2) continue;
			const first = levels.values().next().value;
			bases.set(id, {
				id,
				name: first?.name.replace(/\s*\([^()]*\)\s*$/, "").trim() || id
			});
		}
		for (const model of levels.values()) consumed.add(model.id);
	}
	for (const model of catalog.values()) if (!consumed.has(model.id) && !bases.has(model.id)) bases.set(model.id, model);
	let resolvedDefaultId;
	if (defaultModelId) {
		const requested = defaultModelId.trim();
		if (bases.has(requested)) resolvedDefaultId = requested;
		else {
			const suffix = vocabulary.find((level) => requested.endsWith(`-${level}`));
			const base = suffix ? requested.slice(0, -suffix.length - 1) : void 0;
			if (base && bases.has(base)) resolvedDefaultId = base;
		}
	}
	return [...bases.values()].map((model) => {
		const ownEntry = catalog.get(model.id);
		const own = ownEntry?.reasoningEfforts;
		const levels = new Map((own ?? (tiered ? [] : observed?.get(model.id) ?? shared)).map((item) => [item.id, item]));
		if (tiered) for (const [id, entry] of groups.get(model.id) ?? []) {
			levels.set(id, shared.find((item) => item.id === id) ?? {
				id,
				name: id === "xhigh" ? "Extra high" : id[0].toUpperCase() + id.slice(1)
			});
			for (const item of entry.reasoningEfforts ?? []) levels.set(item.id, item);
		}
		const rank = (id) => vocabulary.includes(id) ? vocabulary.indexOf(id) : vocabulary.length;
		const efforts = [...levels.values()].sort((a, b) => rank(a.id) - rank(b.id));
		const currentModel = configOptionValue(config, "model");
		const defaultEffort = !tiered && (!currentModel || currentModel === model.id) && thought?.currentValue && levels.has(thought.currentValue) ? thought.currentValue : void 0;
		const groupWindows = [...groups.get(model.id)?.values() ?? []].map((entry) => validContextWindow$1(entry.contextWindow)).filter((value) => value !== void 0);
		const reportedWindow = validContextWindow$1(model.contextWindow) ?? validContextWindow$1(ownEntry?.contextWindow) ?? (groupWindows.length > 0 ? Math.min(...groupWindows) : void 0);
		const contextWindow = effectiveAgyContextWindow(model.id, reportedWindow);
		return {
			...model,
			...contextWindow !== void 0 ? { contextWindow } : {},
			inputModalities,
			...efforts.length ? { reasoningEfforts: efforts } : {},
			...defaultEffort ? { defaultReasoningEffort: defaultEffort } : {},
			...resolvedDefaultId === model.id ? { isDefault: true } : {}
		};
	});
}
function parseAgyModelsCliOutput(stdout) {
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const rawLine of stdout.split(/\r?\n/)) {
		const line = stripVTControlCharacters(rawLine).trim();
		const match = /^(\w[\w./:-]*)(?:(?:\t| {2})(.+))?$/.exec(line);
		const id = match?.[1];
		if (!id || !/[\d._-]/.test(id) || seen.has(id)) continue;
		seen.add(id);
		const name = match?.[2]?.trim() || id;
		const contextWindow = effectiveAgyContextWindow(id);
		out.push({
			id,
			name,
			...contextWindow !== void 0 ? { contextWindow } : {}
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
	const thoughtTokens = typeof u.thoughtTokens === "number" && u.thoughtTokens > 0 ? u.thoughtTokens : void 0;
	if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0 && thoughtTokens === void 0) return void 0;
	return {
		inputTokens,
		outputTokens,
		...cacheReadTokens > 0 ? { cacheReadTokens } : {},
		...cacheWriteTokens > 0 ? { cacheWriteTokens } : {},
		...thoughtTokens !== void 0 ? { reasoningTokens: thoughtTokens } : {},
		totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
	};
}
var AgyDriverSession = class {
	id;
	kernelId = "agy";
	interruptOnSteer = true;
	cwd;
	supportsImages;
	resumed;
	forked = false;
	transport;
	mcpServerName;
	cancelAckTimeoutMs;
	configOptions;
	currentPermissionMode;
	currentMode;
	modeNotices = 0;
	configEpoch = 0;
	expectedConfigEcho;
	modelChanges = 0;
	observedEfforts = /* @__PURE__ */ new Map();
	compactAvailable = false;
	catalog = /* @__PURE__ */ new Map();
	executable;
	initialModelId;
	defaultModelId;
	concreteOnly = /* @__PURE__ */ new Set();
	appliedVariant;
	asyncSubagents = /* @__PURE__ */ new Set();
	currentModel;
	knownModel;
	currentEffort;
	defaultEffort;
	defaultEffortsByModel = /* @__PURE__ */ new Map();
	lastSystemPrompt;
	activeHandler;
	currentTurn;
	retired = false;
	pendingPermissions = /* @__PURE__ */ new Map();
	toolCalls = /* @__PURE__ */ new Map();
	reportedToolCalls = /* @__PURE__ */ new Set();
	completedToolCalls = /* @__PURE__ */ new Set();
	toolStartedAt = /* @__PURE__ */ new Map();
	questions = /* @__PURE__ */ new Map();
	presentedQuestions = /* @__PURE__ */ new Set();
	questionText = [];
	anonymousToolSeq = 0;
	messageFallbackSeq = 0;
	constructor(transport, sessionId, cwd, result, supportsImages, resumed = false, mcpServerName, options = {}) {
		this.transport = transport;
		this.id = sessionId;
		this.cwd = cwd;
		const configOptions = validConfigOptions(result.configOptions);
		this.configOptions = configOptions;
		rememberAvailableModels(this.catalog, result);
		this.executable = options.executable;
		if (isRecord$1(result.models) && typeof result.models.currentModelId === "string") this.initialModelId = result.models.currentModelId;
		const configuredModel = (isRecord$1(result.models) && typeof result.models.currentModelId === "string" ? result.models.currentModelId.trim() : "") || configOptionValue(configOptions, "model")?.trim();
		this.defaultModelId = configuredModel?.trim() || void 0;
		this.rememberEfforts(configOptions);
		this.supportsImages = supportsImages;
		this.resumed = resumed;
		this.mcpServerName = mcpServerName;
		this.cancelAckTimeoutMs = typeof options.cancelAckTimeoutMs === "number" ? options.cancelAckTimeoutMs : DEFAULT_CANCEL_ACK_TIMEOUT_MS;
		this.currentPermissionMode = options.permissionMode ?? "workspace-write";
		this.currentMode = configOptionValue(configOptions, "mode") ?? (isRecord$1(result.modes) && typeof result.modes.currentModeId === "string" ? result.modes.currentModeId : void 0);
		this.defaultEffort = configOptionValue(configOptions, "thought_level");
		this.knownModel = configOptionValue(configOptions, "model");
		if (this.knownModel && this.defaultEffort && this.initialModelId === `${this.knownModel}-${this.defaultEffort}`) this.currentModel = this.knownModel;
		if (this.knownModel && this.defaultEffort) this.defaultEffortsByModel.set(this.knownModel, this.defaultEffort);
	}
	get dead() {
		return this.transport.dead || this.retired;
	}
	handleNotification(method, params) {
		try {
			this.processNotification(method, params);
		} catch {}
	}
	processNotification(method, params) {
		if (method !== "session/update") return;
		if (!isRecord$1(params) || params.sessionId !== this.id || !isRecord$1(params.update) || this.dead) return;
		const update = params.update;
		const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
		const emit = this.currentTurn?.cancelled ? void 0 : this.activeHandler;
		if (kind === "available_commands_update") {
			this.compactAvailable = Array.isArray(update.availableCommands) && update.availableCommands.some((item) => isRecord$1(item) && item.name === "compact");
			if (this.currentTurn?.running) emit?.({ type: "idle" });
			return;
		}
		if (kind !== "agent_message_chunk" && kind !== "agent_thought_chunk") this.messageFallbackSeq += 1;
		if (kind === "config_option_update") {
			const raw = update.configOptions;
			if (Array.isArray(raw)) {
				const incoming = validConfigOptions(raw);
				if (raw.length > 0 && incoming.length === 0) return;
				const echo = this.expectedConfigEcho;
				this.expectedConfigEcho = void 0;
				const duplicate = echo && isDeepStrictEqual(echo, incoming) && isDeepStrictEqual(incoming, this.configOptions);
				const mode = configOptionsOf(incoming, "mode");
				if (mode && !duplicate) this.noteMode(mode.currentValue);
				if (this.currentTurn?.cancelled) return;
				if (!duplicate) {
					if (configOptionsOf(incoming, "model") && mode) this.configEpoch++;
					const nextModel = configOptionValue(incoming, "model");
					if (nextModel && nextModel !== configOptionValue(this.configOptions, "model")) this.modelChanges++;
					this.configOptions = incoming.length === 0 ? [] : mergeConfigOptions(this.configOptions, incoming);
					this.noteConfigNotification(incoming);
				}
				rememberAvailableModels(this.catalog, update);
				this.rememberEfforts(incoming);
				if (this.currentTurn?.running) emit?.({ type: "idle" });
				const selector = configOptionsOf(incoming, "model");
				if (emit && (selector || configOptionsOf(incoming, "thought_level"))) {
					const models = modelsFromCatalog(this.configOptions, this.catalog, this.supportsImages, this.observedEfforts, this.defaultModelId);
					if (models.length > 0) {
						const complete = mode && flattenOptions(selector?.options).length > 0;
						const modelId = configOptionValue(this.configOptions, "model");
						emit({
							type: "models",
							models,
							...!complete ? {
								partial: true,
								...modelId ? { modelId } : {}
							} : {}
						});
					}
				}
			}
			return;
		}
		if (kind === "current_mode_update") {
			const modeId = typeof update.currentModeId === "string" ? update.currentModeId : typeof update.modeId === "string" ? update.modeId : void 0;
			this.noteMode(modeId);
			if (this.currentTurn?.running && !this.currentTurn.cancelled) emit?.({ type: "idle" });
			return;
		}
		if (!this.currentTurn?.running || this.currentTurn.cancelled) return;
		if (kind === "usage_update") {
			if (isRecord$1(update._meta) && update._meta["cognition.ai/subagent_context"] !== void 0) return;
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
				status: update.status === "completed" ? "completed" : update.status === "started" || update.status === "in_progress" ? "started" : "failed"
			});
			return;
		}
		if (!emit) return;
		if (kind === "agent_message_chunk") {
			const text = acpChunkText(update.content);
			if (text) {
				const event = {
					type: "text",
					text,
					blockId: typeof update.messageId === "string" && update.messageId !== "" ? update.messageId : `message:${this.messageFallbackSeq}`
				};
				if (this.questions.size) this.questionText.push(event);
				else emit(event);
			}
			return;
		}
		if (kind === "agent_thought_chunk") {
			const text = acpChunkText(update.content);
			if (text) emit({
				type: "thought",
				text,
				blockId: typeof update.messageId === "string" && update.messageId !== "" ? update.messageId : `thought:${this.messageFallbackSeq}`
			});
			return;
		}
		if (kind === "tool_call" || kind === "tool_call_update") {
			this.handleToolCall(update, emit);
			return;
		}
		if (kind === "plan") {
			const entries = Array.isArray(update.entries) ? update.entries : [];
			if (entries.length > 0) {
				const text = entries.map((entry) => entry && typeof entry === "object" ? `- ${String(entry.content ?? entry.title ?? "")}` : "").filter((line) => line !== "- ").join("\n");
				if (text) emit({
					type: "thought",
					text
				});
			}
		}
	}
	noteMode(mode) {
		this.modeNotices++;
		this.currentMode = mode;
		const turn = this.currentTurn;
		const required = agyModeValue(this.currentPermissionMode);
		if (!turn?.running || turn.cancelled || mode === required || mode === "default" || required === "auto" && mode === "accept-edits") return;
		turn.failure = Object.assign(/* @__PURE__ */ new Error(`Antigravity left the required "${required}" mode during the turn.`), { code: "LOCAL_AGENT_MODE" });
		this.cancel();
	}
	noteConfigNotification(incoming) {
		const model = configOptionValue(incoming, "model");
		if (model !== void 0 && model !== this.knownModel) {
			this.knownModel = model;
			this.currentModel = model;
			this.appliedVariant = void 0;
			this.currentEffort = void 0;
			this.defaultEffort = this.defaultEffortsByModel.get(model);
		}
		const thought = configOptionValue(incoming, "thought_level");
		if (thought !== void 0 && this.currentEffort !== void 0 && this.currentEffort !== thought) this.currentEffort = void 0;
		if (thought !== void 0 && this.currentEffort === void 0 && !this.defaultEffort) this.defaultEffort = thought;
	}
	rememberEfforts(incoming) {
		const model = configOptionValue(this.configOptions, "model");
		if (!model) return;
		const thought = configOptionsOf(incoming, "thought_level");
		const levels = flattenOptions(thought?.options).map(({ value: id, ...rest }) => ({
			id,
			...rest
		}));
		if (levels.length) this.observedEfforts.set(model, levels);
		else if (!thought && configOptionsOf(incoming, "model") && configOptionsOf(incoming, "mode")) {
			this.observedEfforts.set(model, []);
			this.defaultEffortsByModel.delete(model);
			this.defaultEffort = void 0;
			this.currentEffort = void 0;
		}
	}
	handleToolCall(update, emit) {
		const id = typeof update.toolCallId === "string" && update.toolCallId !== "" ? update.toolCallId : void 0;
		const call = mergeAcpCall(id !== void 0 ? this.toolCalls.get(id) : void 0, update);
		const status = typeof call.status === "string" ? call.status : "";
		const terminal = status === "completed" || status === "failed" || status === "cancelled";
		if (id === void 0) {
			const steps = acpStepsDescription({
				...call,
				...update
			});
			if (steps !== void 0) {
				const anonId = `update-steps-${++this.anonymousToolSeq}`;
				const detail = acpDetailText(call, steps);
				for (const phase of ["started", "completed"]) emit({
					type: "tool",
					id: anonId,
					phase,
					kind: "other",
					name: "update_steps",
					title: steps,
					...detail !== "" ? { detail } : {},
					...phase === "completed" ? { failed: false } : {}
				});
			}
			return;
		}
		if (this.completedToolCalls.has(id)) return;
		if (this.presentedQuestions.has(id) && update.sessionUpdate === "tool_call_update") return;
		if (terminal) {
			this.toolCalls.delete(id);
			this.completedToolCalls.add(id);
			for (const [finish, toolId] of this.pendingPermissions) if (toolId === id) finish(null);
			if (this.completedToolCalls.size > 1e3) this.completedToolCalls.delete(this.completedToolCalls.values().next().value);
		} else {
			this.toolCalls.delete(id);
			this.toolCalls.set(id, call);
			if (this.toolCalls.size > 200) this.toolCalls.delete(this.toolCalls.keys().next().value);
		}
		const meta = isMetaAcpCall(call);
		if (this.mcpServerName !== void 0 && isOwnAcpToolCall(update, call, this.mcpServerName) || status !== "failed" && (meta || isAnonymousMcpPlaceholder(call))) {
			emit({ type: "idle" });
			return;
		}
		const described = acpStepsDescription({
			...call,
			...update
		}) ?? acpDescribeCall(call);
		const kind = acpToolKind(call.kind);
		const name = acpToolNameOf(call) || String(call.kind ?? "tool") || "tool";
		if (name === "ask_question" && (call.kind === void 0 || call.kind === "other") && !call.mcpServer && !call.serverName && !(isRecord$1(call._meta) && (call._meta.mcpServer || call._meta.serverName))) {
			if (this.presentedQuestions.has(id)) return;
			if (status === "cancelled" || status === "failed") {
				this.questions.delete(id);
				if (status === "cancelled") return;
			} else {
				const questions = nativeQuestions(call);
				if (questions) this.questions.set(id, questions);
				if (this.questions.has(id) || !terminal) return;
			}
		}
		if (name === "invoke_subagent") {
			if (status === "failed" || status === "cancelled") this.asyncSubagents.delete(id);
			else this.asyncSubagents.add(id);
		} else if (name === "manage_subagents" && status === "completed") {
			const input = acpCallInputOf(call);
			if (/^kill_?all$/i.test(String(input.Action ?? input.action))) this.asyncSubagents.clear();
		}
		const command = acpToolCommand(call);
		const detail = acpDetailText(call, described);
		if (!this.reportedToolCalls.has(id)) {
			this.reportedToolCalls.delete(id);
			this.reportedToolCalls.add(id);
			if (this.reportedToolCalls.size > 1e3) this.reportedToolCalls.delete(this.reportedToolCalls.values().next().value);
			this.toolStartedAt.set(id, Date.now());
			emit({
				type: "tool",
				id,
				phase: "started",
				kind,
				name,
				title: described,
				...command !== void 0 ? { command } : {},
				...detail !== "" ? { detail } : {}
			});
		} else if (!terminal) emit({ type: "idle" });
		if (terminal) {
			const startedAt = this.toolStartedAt.get(id);
			this.toolStartedAt.delete(id);
			const output = acpToolOutput(call);
			const failed = status !== "completed" || output.exitCode !== void 0 && output.exitCode !== 0;
			emit({
				type: "tool",
				id,
				phase: "completed",
				kind,
				name,
				title: described,
				...command !== void 0 ? { command } : {},
				...detail !== "" ? { detail } : {},
				...output.text !== void 0 ? { output: output.text } : {},
				...output.exitCode !== void 0 ? { exitCode: output.exitCode } : {},
				...startedAt !== void 0 ? { durationMs: Math.max(0, Date.now() - startedAt) } : {},
				failed
			});
		}
	}
	async handleRequest(method, params) {
		if (method !== "session/request_permission") throw Object.assign(/* @__PURE__ */ new Error(`Unhandled ACP request: ${method}`), { code: -32601 });
		const data = params && typeof params === "object" ? params : {};
		const emit = this.activeHandler;
		if (!emit || this.dead || data.sessionId !== this.id || !this.currentTurn?.running || this.currentTurn.cancelled || !isRecord$1(data.toolCall)) return { outcome: { outcome: "cancelled" } };
		const requested = data.toolCall;
		const id = typeof requested.toolCallId === "string" ? requested.toolCallId : void 0;
		if (id && this.completedToolCalls.has(id)) return { outcome: { outcome: "cancelled" } };
		const call = mergeAcpCall(id !== void 0 ? this.toolCalls.get(id) : void 0, requested);
		if (call.status === "completed" || call.status === "cancelled" || call.status === "failed") return { outcome: { outcome: "cancelled" } };
		const title = acpDescribeCall(call);
		const detail = acpDetailText(call, title);
		const rawOptions = Array.isArray(data.options) ? data.options : [];
		const options = [];
		const ids = /* @__PURE__ */ new Set();
		for (const option of rawOptions) {
			if (!isRecord$1(option) || typeof option.optionId !== "string" || !option.optionId.trim() || ids.has(option.optionId)) return { outcome: { outcome: "cancelled" } };
			ids.add(option.optionId);
			const { optionId, kind } = option;
			if (kind !== "allow_once" && kind !== "allow_always" && kind !== "reject_once" && kind !== "reject_always") continue;
			options.push({
				optionId,
				kind,
				name: String(option.name ?? optionId)
			});
		}
		if (!options.length) return { outcome: { outcome: "cancelled" } };
		if (this.mcpServerName && isOwnAcpToolCall(data, call, this.mcpServerName)) {
			const allow = options.find((option) => option.kind === "allow_once");
			if (allow) return { outcome: {
				outcome: "selected",
				optionId: allow.optionId
			} };
		}
		return await new Promise((resolve) => {
			const finish = (optionId) => {
				this.pendingPermissions.delete(finish);
				if (optionId && options.some((option) => option.optionId === optionId)) resolve({ outcome: {
					outcome: "selected",
					optionId
				} });
				else resolve({ outcome: { outcome: "cancelled" } });
			};
			this.pendingPermissions.set(finish, id);
			emit({
				type: "permission",
				id: randomUUID(),
				title,
				...detail !== "" ? { detail } : {},
				changes: CHANGE_KINDS.has(String(call.kind ?? "")) || acpToolCommand(call) !== void 0 || acpToolNameOf(call) === "run_command",
				options,
				reply: finish
			});
		});
	}
	async runTurn(request, onEvent) {
		while (this.currentTurn?.cancelled && !request.signal.aborted) {
			const previous = this.currentTurn;
			await new Promise((resolve) => {
				const done = () => {
					request.signal.removeEventListener("abort", done);
					resolve();
				};
				request.signal.addEventListener("abort", done, { once: true });
				previous.settled.then(done);
			});
		}
		if (this.dead) throw new Error("Antigravity ACP process is closed.");
		if (request.signal.aborted) return;
		if (this.currentTurn) throw new Error("Antigravity ACP already has a running prompt.");
		this.asyncSubagents.clear();
		this.toolCalls.clear();
		this.reportedToolCalls.clear();
		this.completedToolCalls.clear();
		this.toolStartedAt.clear();
		this.questions.clear();
		this.questionText.length = 0;
		let settle;
		const turn = {
			cancelled: false,
			running: false,
			settled: new Promise((resolve) => {
				settle = resolve;
			}),
			rejectCancel: () => {}
		};
		const cancelWait = new Promise((_, reject) => {
			turn.rejectCancel = reject;
		});
		cancelWait.catch(() => {});
		this.currentTurn = turn;
		this.activeHandler = onEvent;
		const onAbort = () => {
			this.cancel();
		};
		request.signal.addEventListener("abort", onAbort, { once: true });
		try {
			const mode = agyModeValue(request.permissionMode);
			await this.applyMode(mode, request.signal);
			if (turn.cancelled) return;
			this.currentPermissionMode = request.permissionMode;
			const requested = request.model && request.model !== "default" ? request.model : void 0;
			const { model: nextModel, effort: desiredEffort } = this.resolveSelection(requested, request.reasoningEffort || void 0);
			const reportedModel = configOptionValue(this.configOptions, "model");
			const modelChanged = reportedModel && reportedModel !== nextModel && reportedModel !== this.appliedVariant;
			let modelSwitched = false;
			if (nextModel && (nextModel !== this.currentModel || modelChanged || this.appliedVariant && desiredEffort !== this.currentEffort)) {
				await this.applyModel(nextModel, desiredEffort, request.signal);
				modelSwitched = true;
			}
			if (turn.cancelled) return;
			if (!(nextModel && this.appliedVariant) && (modelSwitched || desiredEffort !== this.currentEffort)) await this.applyEffort(desiredEffort, request.signal);
			if (!turn.cancelled && this.currentMode !== mode) await this.applyMode(mode, request.signal);
			if (turn.cancelled) return;
			const prompt = [];
			const blocks = request.systemPrompt && request.systemPrompt !== this.lastSystemPrompt ? withSystemPromptBlocks(request.blocks, request.systemPrompt) : request.blocks;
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
			const promptPromise = acpRequest(this.transport, "session/prompt", {
				sessionId: this.id,
				prompt
			}, {
				timeoutMs: 0,
				onBeforeSend: () => {
					if (this.currentMode !== mode) throw modeRefused(mode);
					const reported = configOptionValue(this.configOptions, "model");
					if (nextModel && reported && nextModel !== reported && reported !== this.appliedVariant) {
						this.currentModel = void 0;
						throw Object.assign(/* @__PURE__ */ new Error(`Antigravity did not switch to model "${nextModel}".`), { code: "LOCAL_AGENT_MODEL" });
					}
					const actualLevel = configOptionValue(this.configOptions, "thought_level");
					const expectedLevel = nextModel && this.appliedVariant ? variantLevel(this.appliedVariant, nextModel) : desiredEffort;
					if (nextModel && actualLevel && reported === nextModel && expectedLevel && expectedLevel !== actualLevel && (this.appliedVariant || this.catalog.has(`${nextModel}-${expectedLevel}`))) {
						this.currentModel = void 0;
						throw modelUnavailable(`${nextModel}-${expectedLevel}`);
					}
					turn.running = true;
				},
				onSent: () => {
					if (!turn.cancelled && this.currentTurn === turn) onEvent({ type: "accepted" });
				},
				onReply: () => {
					turn.running = false;
				}
			});
			let res;
			try {
				res = await Promise.race([promptPromise, cancelWait]);
			} catch (error) {
				if (turn.failure) throw turn.failure;
				if (turn.cancelled) {
					if (error instanceof Error && error.message.includes("acknowledge cancel")) throw error;
					return;
				}
				throw error;
			}
			if (turn.failure) throw turn.failure;
			if (turn.cancelled) return;
			if (res?.stopReason !== "cancelled") this.lastSystemPrompt = request.systemPrompt;
			const usage = extractAcpUsage(res?.usage);
			if (usage) onEvent({
				type: "usage",
				usage
			});
			const stopReason = res?.stopReason === "max_tokens" ? "max-tokens" : res?.stopReason === "cancelled" ? "cancelled" : "stop";
			const questions = [...this.questions.values()].flat();
			const showCard = stopReason === "stop" && questions.length > 0;
			const text = this.questionText.map((event) => event.text).join("");
			if (showCard && questions.some((item) => text.includes(item.question))) {
				const labels = new Set(questions.flatMap((item) => item.options?.map((option) => option.label) ?? []));
				const remainder = text.split("\n").filter((line) => {
					const value = line.replace(/^\s*(?:[-*•]\s*)?(?:\[\d+\]|\d+[.)])?\s*/, "").replaceAll("**", "").trim();
					return !labels.has(value) && !questions.some((item) => value.startsWith(item.question));
				}).join("\n").trim();
				if (remainder && !questions.some((item) => item.isSecret)) onEvent({
					type: "text",
					text: remainder
				});
			} else if (!questions.some((item) => item.isSecret)) for (const event of this.questionText) onEvent(event);
			if (showCard) {
				for (const id of this.questions.keys()) {
					this.presentedQuestions.add(id);
					if (this.presentedQuestions.size > 256) this.presentedQuestions.delete(this.presentedQuestions.values().next().value);
				}
				onEvent({
					type: "question",
					continuation: "prompt",
					id: randomUUID(),
					questions: questions.map((item, index) => ({
						...item,
						id: `q${index + 1}`
					})),
					reply: () => {}
				});
			}
			onEvent({
				type: "done",
				stopReason
			});
		} finally {
			request.signal.removeEventListener("abort", onAbort);
			if (turn.cancelTimer) clearTimeout(turn.cancelTimer);
			if (this.currentTurn === turn) {
				this.currentTurn = void 0;
				this.activeHandler = void 0;
				this.cancelPendingPermissions();
			}
			settle();
		}
	}
	cancel() {
		const turn = this.currentTurn;
		if (turn) {
			if (turn.cancelled) return;
			turn.cancelled = true;
			if (this.cancelAckTimeoutMs > 0) {
				turn.cancelTimer = setTimeout(() => {
					turn.cancelTimer = void 0;
					this.retired = true;
					turn.rejectCancel(/* @__PURE__ */ new Error(ACK_TIMED_OUT_MESSAGE));
					this.transport.close().catch(() => {});
				}, this.cancelAckTimeoutMs);
				turn.cancelTimer.unref?.();
			}
		}
		this.cancelPendingPermissions();
		if (turn?.running && !this.transport.dead) try {
			this.transport.notify("session/cancel", { sessionId: this.id });
		} catch {}
	}
	async compact(signal) {
		if (!this.compactAvailable || this.currentTurn || this.dead || signal.aborted) return false;
		let completed = false;
		let failed = false;
		try {
			await this.runTurn({
				blocks: [{
					type: "text",
					text: "/compact"
				}],
				...this.currentModel !== void 0 ? { model: this.currentModel } : {},
				...this.currentEffort !== void 0 ? { reasoningEffort: this.currentEffort } : {},
				cwd: this.cwd,
				permissionMode: this.currentPermissionMode,
				approvalPolicy: "never",
				signal
			}, (event) => {
				if (event.type === "done") completed = event.stopReason === "stop";
				else if (event.type === "compaction" && event.status === "failed") failed = true;
				else if (event.type === "permission") event.reply(null);
			});
			if (completed && !failed && !signal.aborted) {
				this.currentEffort = void 0;
				return true;
			}
			return false;
		} catch {
			return false;
		}
	}
	async close() {
		this.retired = true;
		this.cancelPendingPermissions();
		await this.transport.close();
	}
	cancelPendingPermissions() {
		for (const finish of this.pendingPermissions.keys()) finish(null);
		this.pendingPermissions.clear();
	}
	patchConfigValue(category, value) {
		this.configOptions = this.configOptions.map((option) => configOptionKey(option) === category ? {
			...option,
			currentValue: value
		} : option);
	}
	configReply(category, value) {
		const notices = this.modeNotices;
		const before = this.configOptions;
		const epoch = this.configEpoch;
		const modelChanges = this.modelChanges;
		return (result, error) => {
			if (error != null) return;
			const incoming = validConfigOptions(result?.configOptions);
			const mode = configOptionValue(incoming, "mode") ?? (typeof result?.currentModeId === "string" ? result.currentModeId : void 0);
			if (mode || category === "mode" && notices === this.modeNotices) this.currentMode = mode ?? value;
			if (epoch !== this.configEpoch) return;
			if (result) rememberAvailableModels(this.catalog, result);
			const currentModel = configOptionValue(this.configOptions, "model");
			const replyModel = configOptionValue(incoming, "model");
			const modelFresh = configOptionsOf(before, "model") === configOptionsOf(this.configOptions, "model");
			const changesModel = modelFresh && replyModel !== void 0 && replyModel !== currentModel;
			const fresh = incoming.filter((option) => {
				const key = configOptionKey(option);
				if (key === "thought_level") {
					if (changesModel) return true;
					if (modelChanges !== this.modelChanges) return replyModel !== void 0 && replyModel === currentModel && !configOptionsOf(this.configOptions, key);
					if (!modelFresh && replyModel !== void 0 && replyModel !== currentModel) return false;
				}
				return configOptionsOf(this.configOptions, key) === configOptionsOf(before, key);
			});
			const latestMode = configOptionsOf(this.configOptions, "mode");
			if (latestMode && configOptionsOf(incoming, "mode") && !configOptionsOf(fresh, "mode")) fresh.push(latestMode);
			const latestThought = configOptionsOf(this.configOptions, "thought_level");
			if (latestThought && latestThought !== configOptionsOf(before, "thought_level") && !changesModel && configOptionsOf(fresh, "model") && configOptionsOf(fresh, "mode") && !configOptionsOf(fresh, "thought_level")) fresh.push(latestThought);
			if (fresh.length) {
				this.configOptions = mergeConfigOptions(this.configOptions, fresh);
				if (configOptionsOf(incoming, "model") && configOptionsOf(incoming, "mode")) this.expectedConfigEcho = incoming;
				this.rememberEfforts(fresh);
			}
			if (!configOptionsOf(incoming, category) && configOptionsOf(this.configOptions, category) === configOptionsOf(before, category)) this.patchConfigValue(category, category === "mode" ? this.currentMode ?? "" : value);
		};
	}
	async requestSetConfig(category, value, signal) {
		const opt = configOptionsOf(this.configOptions, category);
		if (!opt) return false;
		await acpRequest(this.transport, "session/set_config_option", {
			sessionId: this.id,
			configId: opt.id || category,
			value
		}, {
			timeoutMs: 1e4,
			signal,
			onReply: this.configReply(category, value)
		});
		return true;
	}
	async applyMode(mode, signal) {
		if (mode === this.currentMode) return;
		if (configOptionsOf(this.configOptions, "mode") !== void 0) {
			let applied = false;
			try {
				applied = await this.requestSetConfig("mode", mode, signal);
			} catch (error) {
				if (signal.aborted || this.dead || fatalSessionError(error)) throw error;
			}
			if (applied) {
				if (this.currentMode !== mode) throw modeRefused(mode);
				return;
			}
		}
		try {
			await acpRequest(this.transport, "session/set_mode", {
				sessionId: this.id,
				modeId: mode
			}, {
				timeoutMs: 1e4,
				signal,
				onReply: this.configReply("mode", mode)
			});
		} catch (error) {
			if (signal.aborted || fatalSessionError(error)) throw error;
			throw modeRefused(mode, error);
		}
		if (this.currentMode !== mode) throw modeRefused(mode);
	}
	resolveSelection(model, effort) {
		if (model && this.catalog.has(model)) {
			const choices = flattenOptions(configOptionsOf(this.configOptions, "model")?.options);
			const base = choices.find((item) => variantLevel(model, item.value))?.value;
			if (base && !choices.some((item) => item.value === model)) return {
				model: base,
				effort: effort ?? variantLevel(model, base)
			};
		}
		return {
			model,
			effort
		};
	}
	concreteId(model, effort) {
		if (this.catalog.has(model)) return void 0;
		const variants = [...this.catalog.keys()].filter((id) => variantLevel(id, model));
		const initial = this.initialModelId && variantLevel(this.initialModelId, model);
		const target = effort ?? this.defaultEffortsByModel.get(model) ?? initial;
		if (!target) return variants.length === 1 ? variants[0] : void 0;
		const selected = variants.find((id) => variantLevel(id, model) === target);
		if (!selected && variants.length && effort) throw modelUnavailable(`${model}-${effort}`);
		return selected;
	}
	async applyModel(model, effort, signal) {
		const priorEffort = this.currentEffort;
		const priorThought = configOptionsOf(this.configOptions, "thought_level");
		const set = async (id) => {
			signal.throwIfAborted();
			if (!await this.requestSetConfig("model", id, signal)) await acpRequest(this.transport, "session/set_model", {
				sessionId: this.id,
				modelId: id
			}, {
				timeoutMs: 1e4,
				signal,
				onReply: this.configReply("model", id)
			});
		};
		let variant = !configOptionsOf(this.configOptions, "model") || this.concreteOnly.has(model) ? this.concreteId(model, effort) : void 0;
		this.appliedVariant = void 0;
		this.currentModel = void 0;
		try {
			await set(variant ?? model);
		} catch (error) {
			if (signal.aborted || this.dead || this.currentTurn?.cancelled || variant || !isRecord$1(error) || error.code !== "LOCAL_AGENT_MODEL" || error.rpcCode !== -32602 || error.status !== void 0 && error.status !== 400) throw error;
			variant = this.concreteId(model, effort);
			if (!variant && this.executable && !this.catalog.size) {
				const exe = this.executable;
				const res = await runBoundedCommand(exe.file, [...exe.prefixArgs, "models"], {
					cwd: this.cwd,
					env: exe.probeEnv ?? exe.env,
					signal,
					timeoutMs: 5e3,
					maxBytes: 65536
				});
				signal.throwIfAborted();
				if (res.code === 0 && !res.overflowed && !res.timedOut && !res.aborted) for (const item of parseAgyModelsCliOutput(res.stdout)) this.catalog.set(item.id, item);
				variant = this.concreteId(model, effort);
			}
			if (!variant || this.currentTurn?.cancelled || this.dead) throw error;
			await set(variant);
			this.concreteOnly.add(model);
		}
		const reported = configOptionValue(this.configOptions, "model");
		if (reported && reported !== model && reported !== variant) throw Object.assign(/* @__PURE__ */ new Error(`Antigravity did not switch to model "${model}".`), { code: "LOCAL_AGENT_MODEL" });
		this.currentModel = model;
		this.knownModel = model;
		if (variant) {
			this.appliedVariant = variant;
			this.currentEffort = effort;
			return;
		}
		const switchedEffort = priorThought !== configOptionsOf(this.configOptions, "thought_level") ? configOptionValue(this.configOptions, "thought_level") : void 0;
		if (switchedEffort !== void 0 && (priorEffort === void 0 || switchedEffort !== priorEffort)) {
			this.defaultEffort = switchedEffort;
			this.defaultEffortsByModel.set(model, switchedEffort);
		} else this.defaultEffort = this.defaultEffortsByModel.get(model);
		this.currentEffort = void 0;
	}
	async applyEffort(effort, signal) {
		const target = effort ?? this.defaultEffort;
		if (target === void 0) {
			if (effort === void 0) this.currentEffort = void 0;
			return;
		}
		try {
			if (!await this.requestSetConfig("thought_level", target, signal) || configOptionValue(this.configOptions, "thought_level") !== target) return;
		} catch (error) {
			if (signal.aborted || this.dead || fatalSessionError(error)) throw error;
			return;
		}
		this.currentEffort = effort;
		if (effort === void 0) {
			this.defaultEffort = target;
			this.defaultEffortsByModel.set(this.currentModel ?? "", target);
		}
	}
	toolRunning() {
		const turn = this.currentTurn;
		if (!turn?.running || turn.cancelled || this.dead) return false;
		return this.toolCalls.size > 0 || this.asyncSubagents.size > 0;
	}
};
async function initializeAcp(transport, signal) {
	const res = await acpRequest(transport, "initialize", {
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
async function acpRequest(transport, method, params, options) {
	let wire;
	try {
		return await transport.request(method, params, {
			...options,
			onReply(result, error) {
				wire = error;
				options.onReply?.(result, error);
			}
		});
	} catch (error) {
		if (options.signal?.aborted || !(error instanceof Error)) throw error;
		const outer = isRecord$1(wire) ? wire : {};
		const data = isRecord$1(outer.data) ? outer.data : {};
		const nested = isRecord$1(data.error) ? data.error : {};
		const exit = /^CLI process exited \(code=([^,]+), signal=[^)]+\)/.exec(error.message);
		const exited = wire == null && (transport.dead || exit !== null);
		if (wire == null && !exited) throw error;
		const reason = isRecord$1(outer.message) && typeof outer.message.reason === "string" ? JSON.stringify({ reason: outer.message.reason }) : error.message;
		const rawDetails = [
			exit && exited ? `Antigravity exited (${exit[1]}): ${transport.stderrTail().slice(-3).map((line) => line.split("\r").at(-1)).join(" | ")}` : reason,
			nested.message,
			nested.detail,
			data.message,
			data.detail
		].filter((item) => typeof item === "string" && Boolean(item.trim()));
		const details = rawDetails.map(activityDiagnostic);
		const text = [...new Set(details)].join(": ");
		const status = [...[
			nested,
			data,
			outer
		].flatMap((item) => [
			item.status,
			item.statusCode,
			item.status_code
		]), /\bHTTP\s+([1-5]\d\d)\b/i.exec(text)?.[1]].map((value) => typeof value === "string" && /^[1-5]\d\d$/.test(value) ? Number(value) : value).find((value) => typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599);
		const provider = [
			nested.code,
			data.code,
			outer.code
		].find((item) => typeof item === "string" && /^[\w.-]{1,96}$/.test(item.trim()) && activityDiagnostic(item) === item.trim())?.trim();
		const key = provider?.toLowerCase().replaceAll("-", "_") ?? "";
		const rpcCode = typeof outer.code === "number" ? outer.code : void 0;
		let code = provider ?? "LOCAL_AGENT_ERROR";
		const network = status === void 0 && isNetworkError(rawDetails.join("\n"));
		if (status === 429) code = "LOCAL_AGENT_QUOTA";
		else if (status === 503 || status === 529 || !exited && /\bdatabase (?:is )?(?:locked|busy)\b|\bsqlite_busy\b/i.test(text)) code = "LOCAL_AGENT_BUSY";
		else if (network) code = "TRANSPORT";
		else if (status === 401 || /^(?:auth_failed|unauthorized|unauthenticated|authentication_failed|not_logged_in|invalid_token)$/.test(key)) code = "LOCAL_AGENT_SIGNIN";
		else if (/^(?:rate_limit(?:_exceeded)?|too_many_requests|quota_exceeded|insufficient_quota|usage_limit_exceeded|resource_exhausted)$/.test(key)) code = "LOCAL_AGENT_QUOTA";
		else if (/^(?:overloaded(?:_error)?|service_unavailable)$/.test(key)) code = "LOCAL_AGENT_BUSY";
		else if (/^context_(?:length|window)_exceeded$/.test(key)) code = "CONTEXT_WINDOW_EXCEEDED";
		else if (key === "no_adapter") code = "LOCAL_AGENT_MISSING";
		else if (key === "" || /^(?:invalid_request(?:_error)?|bad_request|http_400|content_filter|usage_policy_violation)$/.test(key)) {
			if (/rate[ _-]?limit|too many requests|tokens per minute|quota|usage limit|resource[ _-]?exhausted|exhausted your capacity/i.test(text)) code = "LOCAL_AGENT_QUOTA";
			else if (/temporarily overloaded|service unavailable/i.test(text)) code = "LOCAL_AGENT_BUSY";
			else if (rpcCode === -32e3 || /not signed in|not logged in|login required|unauthorized|unauthenticated|token (?:has )?expired|authentication (?:required|failed)|auth failed/i.test(text)) code = "LOCAL_AGENT_SIGNIN";
			else if (/prompt is too long|context[ _-]?(?:window|length)[ _-]?(?:exceeded|is full)|exceeds the (?:model's )?(?:maximum )?context/i.test(text)) code = "CONTEXT_WINDOW_EXCEEDED";
			else if ((status === void 0 || status === 400) && (key === "content_filter" || key === "usage_policy_violation" || nested.type === "usage_policy_violation" || data.type === "usage_policy_violation" || /prompt (?:was )?rejected due to (?:our )?content policy/i.test(text))) code = "INPUT_CONTENT_BLOCKED";
			else if (exited) code = "LOCAL_AGENT_EXIT";
		}
		if ((status === void 0 || status === 400) && rpcCode === -32602 && /\bunknown model id\s*:/i.test(text) && (code === "LOCAL_AGENT_ERROR" || key === "invalid_params" || key === "invalid_request" || key === "unknown_model")) throw Object.assign(/* @__PURE__ */ new Error(`${text} (JSON-RPC ${rpcCode})。请刷新 Antigravity 模型列表并重新选择模型和思考档位。`), {
			code: "LOCAL_AGENT_MODEL",
			rpcCode,
			status
		});
		const suffix = code === "LOCAL_AGENT_SIGNIN" ? " Sign in with: agy acp --login." : code === "LOCAL_AGENT_ERROR" && rpcCode !== void 0 ? ` (JSON-RPC ${rpcCode})` : "";
		throw Object.assign(/* @__PURE__ */ new Error(`${text || "Antigravity ACP request failed."}${suffix}`), {
			code,
			rpcCode,
			...status !== void 0 ? { status } : {}
		});
	}
}
const coldRecovery = Symbol("coldRecovery");
const agyDriver = {
	kernelId: "agy",
	effectiveContextWindow(query) {
		return resolveAgyContextWindow(query);
	},
	async listModels(executable, opts) {
		opts.signal.throwIfAborted();
		let supportsImages = false;
		const [cliRes, result] = await Promise.all([runBoundedCommand(executable.file, [...executable.prefixArgs, "models"], {
			cwd: opts.cwd,
			...executable.probeEnv ? { env: executable.probeEnv } : {},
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
				cwd: opts.cwd,
				...executable.probeEnv ? { env: executable.probeEnv } : {}
			});
			try {
				supportsImages = acpSupportsImages(await initializeAcp(transport, opts.signal));
				return await acpRequest(transport, "session/new", {
					cwd: opts.cwd,
					mcpServers: []
				}, {
					timeoutMs: 15e3,
					signal: opts.signal
				}) ?? {};
			} catch {
				return {};
			} finally {
				await transport.close();
			}
		})()]);
		opts.signal.throwIfAborted();
		const catalog = /* @__PURE__ */ new Map();
		rememberAvailableModels(catalog, result);
		if (cliRes.code === 0 && cliRes.stdout) {
			for (const extra of parseAgyModelsCliOutput(cliRes.stdout)) if (!catalog.has(extra.id)) catalog.set(extra.id, extra);
		}
		const configOptions = validConfigOptions(result.configOptions);
		const configuredModel = (isRecord$1(result.models) && typeof result.models.currentModelId === "string" ? result.models.currentModelId.trim() : "") || configOptionValue(configOptions, "model")?.trim();
		return modelsFromCatalog(configOptions, catalog, supportsImages, void 0, configuredModel || void 0);
	},
	async openSession(executable, opts) {
		opts.signal.throwIfAborted();
		if (opts.resumeOnly && !opts.resumeId?.trim()) throw new Error("Antigravity ACP requires a saved session id for resume-only requests.");
		const timing = opts;
		const recovery = timing[coldRecovery];
		let sessionRef;
		const bufferedNotifications = [];
		const transport = new JsonRpcTransport({
			file: executable.file,
			args: [...executable.prefixArgs, "acp"],
			cwd: opts.cwd,
			...executable.env ? { env: executable.env } : {},
			onNotification: (method, params) => {
				if (sessionRef) sessionRef.handleNotification(method, params);
				else if (method === "session/update" && isRecord$1(params) && isRecord$1(params.update) && [
					"available_commands_update",
					"current_mode_update",
					"config_option_update"
				].includes(String(params.update.sessionUpdate))) {
					if (bufferedNotifications.length >= 128) bufferedNotifications.shift();
					bufferedNotifications.push({
						method,
						params
					});
				}
			},
			onRequest: (_id, method, params) => sessionRef ? sessionRef.handleRequest(method, params) : Promise.resolve({ outcome: { outcome: "cancelled" } })
		});
		try {
			const init = await initializeAcp(transport, opts.signal);
			const supportsImages = acpSupportsImages(init);
			const modes = acpMcpModes(init, opts.mcp);
			let lastError;
			const missingSession = /session (?:not found|does not exist|unknown)|unknown session/i;
			const methods = opts.resumeId ? ["session/load", "session/resume"] : [];
			if (!opts.resumeOnly) methods.push("session/new");
			for (const method of methods) {
				const loaded = method !== "session/new";
				for (const mode of modes) {
					bufferedNotifications.length = 0;
					let result;
					try {
						result = await acpRequest(transport, method, {
							...loaded ? { sessionId: opts.resumeId } : {},
							cwd: opts.cwd,
							mcpServers: acpMcpServers(opts.mcp, mode)
						}, {
							timeoutMs: 2e4,
							signal: opts.signal
						});
					} catch (error) {
						if (opts.signal.aborted || transport.dead || fatalSessionError(error)) throw error;
						const unsupported = isRecord$1(error) && error.rpcCode === -32601;
						if (!unsupported || !isRecord$1(lastError) || lastError.rpcCode === -32601 && !missingSession.test(String(lastError.message))) lastError = error;
						if (unsupported) break;
						continue;
					}
					opts.signal.throwIfAborted();
					const sessionId = result?.sessionId ?? (loaded ? opts.resumeId : void 0);
					if (loaded && sessionId !== opts.resumeId) throw Object.assign(/* @__PURE__ */ new Error(`Invalid Antigravity ACP session id returned by ${method}.`), { code: "LOCAL_AGENT_SESSION_LOST" });
					if (!isRecord$1(result) || typeof sessionId !== "string" || !sessionId.trim()) throw new Error(`Invalid Antigravity ACP session id returned by ${method}.`);
					const options = validConfigOptions(result.configOptions);
					if (isRecord$1(init.agentInfo) && init.agentInfo.name === "Antigravity ACP Server" && isRecord$1(init.agentCapabilities) && init.agentCapabilities.loadSession === true && configOptionsOf(options, "mode") && !configOptionsOf(options, "model") && !(isRecord$1(result.models) && Array.isArray(result.models.availableModels) && result.models.availableModels.length)) {
						const attempts = recovery?.attempts ?? 0;
						if (attempts >= 2) throw Object.assign(/* @__PURE__ */ new Error("Antigravity 未能加载模型列表，已停止发送。请检查网络并刷新模型列表，无需重新登录。"), { code: "LOCAL_AGENT_BUSY" });
						await transport.close();
						await setTimeout$1(250 * (attempts + 1), void 0, { signal: opts.signal });
						const reopen = {
							...opts,
							resumeOnly: true,
							resumeId: sessionId,
							[coldRecovery]: {
								loaded: recovery?.loaded ?? loaded,
								attempts: attempts + 1
							}
						};
						return await agyDriver.openSession(executable, reopen);
					}
					sessionRef = new AgyDriverSession(transport, sessionId, opts.cwd, result, supportsImages, recovery?.loaded ?? loaded, mode !== "none" ? opts.mcp?.name : void 0, {
						executable,
						...typeof timing.cancelAckTimeoutMs === "number" ? { cancelAckTimeoutMs: timing.cancelAckTimeoutMs } : {},
						permissionMode: opts.permissionMode
					});
					for (const buffered of bufferedNotifications) sessionRef.handleNotification(buffered.method, buffered.params);
					bufferedNotifications.length = 0;
					return sessionRef;
				}
			}
			if (opts.resumeOnly && lastError instanceof Error && missingSession.test(lastError.message)) throw Object.assign(lastError, { code: "LOCAL_AGENT_SESSION_LOST" });
			throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "ACP session could not be opened."));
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
	"--permission-prompt-tool",
	"stdio"
];
const READ_TOOLS = /* @__PURE__ */ new Set([
	"Read",
	"Glob",
	"Grep",
	"LS",
	"WebFetch",
	"WebSearch",
	"TodoWrite",
	"NotebookRead"
]);
const TERMINAL_STOP_REASONS = /* @__PURE__ */ new Set([
	"end_turn",
	"stop_sequence",
	"refusal",
	"model_context_window_exceeded"
]);
const DEFAULT_RESULT_GRACE_MS = 3e4;
const DEFAULT_RESULT_FALLBACK_MS = 6e4;
const DEFAULT_CANCEL_ACK_MS = 3e3;
const DEFAULT_MCP_RECONNECT_MS = 1e4;
const INTERRUPTED_MESSAGE = "The turn was interrupted.";
const ASK_USER_QUESTION_DENIAL = "AskUserQuestion is unavailable in headless mode. Ask the user directly in plain text.";
const defaultFlags = {
	partialMessages: true,
	hookEvents: true,
	disallowedTools: true,
	systemPromptFile: true
};
function noteUnsupportedClaudeFlags(claudeFlags, stderr) {
	if (stderr === "") return false;
	let changed = false;
	if (claudeFlags.partialMessages && /unknown option.*include-partial-messages|unrecognized option.*include-partial-messages/i.test(stderr)) {
		claudeFlags.partialMessages = false;
		changed = true;
	}
	if (claudeFlags.hookEvents && /unknown option.*include-hook-events|unrecognized option.*include-hook-events/i.test(stderr)) {
		claudeFlags.hookEvents = false;
		changed = true;
	}
	if (claudeFlags.disallowedTools && /unknown option.*disallowed-?tools|unrecognized option.*disallowed-?tools/i.test(stderr)) {
		claudeFlags.disallowedTools = false;
		changed = true;
	}
	if (claudeFlags.systemPromptFile && /unknown option.*append-system-prompt-file|unrecognized option.*append-system-prompt-file/i.test(stderr)) {
		claudeFlags.systemPromptFile = false;
		changed = true;
	}
	return changed;
}
function claudeFeatureArgs(claudeFlags) {
	const args = [];
	if (claudeFlags.partialMessages) args.push("--include-partial-messages");
	if (claudeFlags.hookEvents) args.push("--include-hook-events");
	if (claudeFlags.disallowedTools) args.push("--disallowedTools", "AskUserQuestion");
	return args;
}
function claudeOptionError(message, code) {
	return Object.assign(new Error(message), { code });
}
function permissionModeArg(mode) {
	if (mode === "full-access") return "bypassPermissions";
	if (mode === "read-only") return "plan";
	return "acceptEdits";
}
function claudeSystemPromptArgs(systemPrompt, tempFiles, useFile) {
	if (!systemPrompt) return [];
	const threshold = process$1.platform === "win32" ? 4e3 : 64e3;
	if (systemPrompt.length <= threshold || !useFile) return ["--append-system-prompt", systemPrompt];
	const file = join(tmpdir(), `dsh-tk-sys-${randomUUID()}.txt`);
	writeFileSync(file, systemPrompt, {
		flag: "wx",
		mode: 384
	});
	tempFiles.push(file);
	return ["--append-system-prompt-file", file];
}
function cleanupTempFiles(files) {
	for (const file of files.splice(0)) try {
		rmSync(file, { force: true });
	} catch {
		files.push(file);
	}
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
		`mcp__${mcp.name}`
	];
}
function claudeContentFor(blocks) {
	const content = [];
	for (const block of blocks) if (block.type === "image") content.push({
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
	return content;
}
function validContextWindow(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function normalizeClaudeModels(raw, resolvedModels) {
	if (!Array.isArray(raw)) return [];
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const obj = item;
		const id = typeof obj.value === "string" && obj.value.trim() ? obj.value.trim() : typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : void 0;
		if (!id || seen.has(id)) continue;
		seen.add(id);
		if (typeof obj.resolvedModel === "string" && obj.resolvedModel.trim()) resolvedModels.set(id, obj.resolvedModel.trim());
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
			...validContextWindow(obj.contextWindow) ? { contextWindow: obj.contextWindow } : {},
			...reasoningEfforts.length > 0 ? { reasoningEfforts } : {}
		});
	}
	const windows = new Map(out.filter((m) => m.contextWindow !== void 0).map((m) => [m.id, m.contextWindow]));
	for (const [alias, resolved] of resolvedModels) if (!windows.has(resolved) && windows.has(alias)) windows.set(resolved, windows.get(alias));
	return out.map((model) => {
		const size = windows.get(resolvedModels.get(model.id) ?? model.id);
		return model.contextWindow === void 0 && size !== void 0 ? {
			...model,
			contextWindow: size
		} : model;
	});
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
function claudeActivityText(block) {
	const name = typeof block.name === "string" && block.name ? block.name : "tool";
	const input = block.input && typeof block.input === "object" && !Array.isArray(block.input) ? block.input : {};
	if (/^(?:Agent|Task)$/i.test(name)) {
		const kind = [input.subagent_type, input.subagentType].filter((value) => typeof value === "string" && value.trim() !== "").map((value) => value.trim().slice(0, 48))[0];
		const detail = [input.description, input.prompt].filter((value) => typeof value === "string" && value.trim() !== "").map((value) => value.replace(/\s+/g, " ").trim().slice(0, 120))[0];
		const head = kind ? `Subagent (${kind})` : "Subagent";
		return detail ? `${head}: ${detail}` : head;
	}
	const command = input.command ?? input.cmd;
	const detail = typeof command === "string" && command.trim() !== "" ? `\`${command.trim().slice(0, 160)}\`` : [
		input.description,
		input.file_path,
		input.path,
		input.pattern,
		input.url,
		input.query
	].filter((value) => typeof value === "string" && value.trim() !== "").map((value) => value.trim().slice(0, 120))[0];
	return detail ? `${name} ${detail}` : name;
}
const META_TOOL_NAMES$1 = /* @__PURE__ */ new Set([
	"search_tool",
	"search_tools",
	"use_tool",
	"list_tools",
	"tool_search",
	"toolsearch",
	"load_tool",
	"discover_tool",
	"discover_tools"
]);
function bareToolName$1(name) {
	let base = name.trim();
	base = base.replace(/^mcp(?:__|_)/i, "");
	base = base.split(/__|[:/]/).map((part) => part.trim()).filter((part) => part !== "").at(-1) ?? "";
	if (base.toLowerCase().startsWith("dsbot_") && base.toLowerCase() !== "dsbot") base = base.slice(6);
	return base;
}
function isMetaToolName(name) {
	return META_TOOL_NAMES$1.has(bareToolName$1(name).toLowerCase());
}
function claudeToolKind(name) {
	if (/^mcp(?:__|_)/i.test(name)) return "mcp";
	const base = bareToolName$1(name).toLowerCase();
	if (base === "bash" || base === "shell" || base === "terminal") return "command";
	if (base === "edit" || base === "write" || base === "multiedit" || base === "notebookedit") return "edit";
	if (base === "read" || base === "notebookread" || base === "ls") return "read";
	if (base === "glob" || base === "grep") return "search";
	if (base === "webfetch" || base === "websearch") return "web";
	return "other";
}
function claudeToolResultText(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((raw) => {
		const block = raw && typeof raw === "object" ? raw : void 0;
		if (block?.type === "text" && typeof block.text === "string") return block.text;
		if (block?.type === "image") return "[image]";
		return "";
	}).filter((text) => text !== "").join("\n");
}
function isOwnMcpToolName(name, serverName) {
	if (!serverName) return false;
	return name.startsWith(`mcp__${serverName}__`) || name.startsWith(`mcp_${serverName}_`) || name.startsWith(`${serverName}__`) || name.startsWith(`${serverName}:`) || name.startsWith(`${serverName}/`);
}
function pickClaudeContextWindow(modelUsage, model, resolvedModels) {
	if (!modelUsage || typeof modelUsage !== "object") return void 0;
	const resolved = model && (resolvedModels.get(model) ?? model);
	let matched;
	let largest;
	for (const [name, raw] of Object.entries(modelUsage)) {
		const value = raw && typeof raw === "object" ? raw.contextWindow : void 0;
		if (!validContextWindow(value)) continue;
		if (model !== void 0 && name === model) return value;
		if ((resolvedModels.get(name) ?? name) === resolved) matched = value;
		if (largest === void 0 || value > largest) largest = value;
	}
	return matched ?? largest;
}
function usageUsedTotal(raw) {
	if (!raw || typeof raw !== "object") return 0;
	const u = raw;
	let used = 0;
	for (const key of [
		"input_tokens",
		"cache_creation_input_tokens",
		"cache_read_input_tokens",
		"output_tokens"
	]) {
		const value = u[key];
		if (typeof value === "number") used += value;
	}
	return used;
}
function missingConversation(detail, expected) {
	const match = /^(?:error:\s*)?(?:no conversation found|(?:conversation|session) (?:not found|does not exist))(?: with session ID:\s*([\w-]+))?[.!]?$/i.exec(detail.trim());
	return !!match && (!match[1] || match[1] === expected);
}
function claudeFailure(frame, detail, prior) {
	const error = frame.error && typeof frame.error === "object" ? frame.error : void 0;
	const reason = typeof frame.error === "string" ? frame.error : typeof error?.type === "string" ? error.type : "";
	const raw = detail || (typeof error?.message === "string" ? error.message : "") || prior?.message || reason || "Claude turn failed.";
	const explicit = [
		frame.status,
		frame.status_code,
		frame.statusCode,
		error?.status,
		error?.status_code,
		error?.statusCode
	].find((value) => /^[45]\d\d$/.test(String(value)));
	const match = raw.match(/(?:^|\bHTTP(?:\/\d(?:\.\d)?)?|\bstatus(?: code)?(?:\s*[:=])?|\bAPI Error:)\s*([45]\d\d)\b/i);
	const currentStatus = Number(explicit ?? match?.[1]) || void 0;
	const status = currentStatus ?? prior?.status;
	const message = (!currentStatus && prior?.status ? prior.message : activityDiagnostic(raw)) || "Claude turn failed.";
	const diagnostic = `${reason} ${message}`;
	const network = status === void 0 && isNetworkError(`${reason}\n${raw}\n${diagnostic}`);
	const authentication = !network && /authentication[_ -](?:error|failed)|unauthenticated|unauthorized|login required|not logged in|\boauth2?\b.+\b(?:failed|expired|invalid)\b/i.test(diagnostic);
	let code;
	if (network) code = "TRANSPORT";
	else if (status === 401) code = "LOCAL_AGENT_SIGNIN";
	else if (status === 403) code = authentication || prior?.status === 403 && prior.code === "LOCAL_AGENT_SIGNIN" ? "LOCAL_AGENT_SIGNIN" : "LOCAL_AGENT_ERROR";
	else if (status === 429) code = "LOCAL_AGENT_QUOTA";
	else if (status === 529 || status === 503) code = "LOCAL_AGENT_BUSY";
	else if (authentication) code = "LOCAL_AGENT_SIGNIN";
	else if (/rate[_ -]limit|quota[_ -]exceeded|too many requests/i.test(diagnostic)) code = "LOCAL_AGENT_QUOTA";
	else if (/overloaded|service_unavailable/i.test(diagnostic)) code = "LOCAL_AGENT_BUSY";
	else code = prior?.code;
	return {
		type: "error",
		message,
		...code ? { code } : {},
		...status ? { status } : {}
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
	resultGraceMs;
	resultFallbackMs;
	cancelAckTimeoutMs;
	mcpServerName;
	mcpReconnectTimeoutMs;
	mcpReconnectSent = false;
	mcpUnavailableWarned = false;
	pendingMcpWarning;
	awaitingResume;
	resumeOnly;
	permissionCwd;
	pendingControls = /* @__PURE__ */ new Map();
	pendingPermissionDecisions = /* @__PURE__ */ new Map();
	resolvedModels = /* @__PURE__ */ new Map();
	sessionId;
	currentModel;
	currentEffort;
	currentPermissionMode;
	permissionModeConfirmed = true;
	modelConfirmed = true;
	initModel;
	activeHandler;
	finishTurn;
	failTurn;
	runningTurn = false;
	pendingPrompts = 0;
	currentTurn;
	retired = false;
	constructor(transport, sessionId, cwd, tempFiles, permissionMode, options = {}) {
		this.transport = transport;
		this.sessionId = sessionId;
		this.cwd = cwd;
		this.tempFiles = tempFiles;
		this.currentPermissionMode = permissionMode;
		this.resumed = options.resumed === true;
		this.resumeOnly = options.resumeOnly === true;
		this.forked = options.forked === true;
		this.awaitingResume = this.resumed || this.forked;
		this.permissionCwd = this.resumed || this.forked ? void 0 : resolve(cwd);
		this.idConfirmed = options.idConfirmed === true;
		this.resultGraceMs = typeof options.resultGraceMs === "number" ? options.resultGraceMs : DEFAULT_RESULT_GRACE_MS;
		this.resultFallbackMs = typeof options.resultFallbackMs === "number" ? options.resultFallbackMs : DEFAULT_RESULT_FALLBACK_MS;
		this.mcpServerName = options.mcpServerName;
		this.mcpReconnectTimeoutMs = options.mcpReconnectTimeoutMs ?? DEFAULT_MCP_RECONNECT_MS;
		this.cancelAckTimeoutMs = options.cancelAckTimeoutMs ?? DEFAULT_CANCEL_ACK_MS;
		if (tempFiles.length > 0) process$1.once("exit", this.cleanupPrompt);
	}
	cleanupPrompt = () => {
		process$1.off("exit", this.cleanupPrompt);
		cleanupTempFiles(this.tempFiles);
	};
	get id() {
		return this.sessionId;
	}
	get dead() {
		return this.transport.dead || this.retired;
	}
	async initialize(acceptSystemInit = false) {
		return normalizeClaudeModels((await this.sendControlRequest({ subtype: "initialize" }, 6e4, acceptSystemInit)).models, this.resolvedModels);
	}
	async probeModels(signal) {
		const models = await this.initialize();
		const fable = models.find((m) => m.id === "fable") ?? models.find((m) => /^claude-fable-\d/.test(m.id));
		if (!fable || fable.contextWindow !== void 0 || signal.aborted) return models;
		try {
			const selected = await this.sendControlRequest({
				subtype: "set_model",
				model: fable.id
			}, 1500);
			const resolved = this.resolvedModels.get(fable.id) ?? fable.id;
			if (signal.aborted || selected.model !== void 0 && selected.model !== fable.id && selected.model !== resolved) return models;
			const usage = await this.sendControlRequest({ subtype: "get_context_usage" }, 4e3);
			const contextWindow = usage.maxTokens;
			if ((usage.model === resolved || usage.model === fable.id) && validContextWindow(contextWindow)) return models.map((m) => (m.id === fable.id || m.id === resolved) && m.contextWindow === void 0 ? {
				...m,
				contextWindow
			} : m);
		} catch {}
		return models;
	}
	sendControlRequest(request, timeoutMs = 15e3, acceptSystemInit = false) {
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
				timer,
				acceptSystemInit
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
		try {
			this.processMessage(msg);
		} catch {}
	}
	processMessage(msg) {
		if (this.retired) return;
		const type = typeof msg.type === "string" ? msg.type : "";
		if (type === "assistant" || type === "user" || type === "stream_event" || type === "control_request" || type === "system") this.awaitingResume = false;
		if (type === "control_response") {
			const resp = msg.response && typeof msg.response === "object" ? msg.response : void 0;
			const reqId = typeof resp?.request_id === "string" ? resp.request_id : void 0;
			if (!reqId) return;
			const entry = this.pendingControls.get(reqId);
			if (!entry) return;
			this.pendingControls.delete(reqId);
			if (entry.timer) clearTimeout(entry.timer);
			if (resp?.subtype !== "success") {
				const error = new Error(typeof resp?.error === "string" ? resp.error : "Claude control request failed.");
				if (resp?.subtype === "error") error.name = "ClaudeControlRefused";
				entry.reject(error);
			} else entry.resolve(resp?.response && typeof resp.response === "object" ? resp.response : {});
			return;
		}
		if (type === "control_request") {
			this.handleIncomingControlRequest(msg);
			return;
		}
		if (type === "control_cancel_request" && typeof msg.request_id === "string") {
			this.pendingPermissionDecisions.delete(msg.request_id);
			return;
		}
		if (msg.parent_tool_use_id != null) return;
		if (type === "system") {
			this.handleSystemMessage(msg);
			return;
		}
		const emit = this.activeHandler;
		const turn = this.currentTurn;
		if (!emit || !turn || this.pendingPrompts === 0) return;
		if (type === "stream_event") {
			if (turn.cancelled) return;
			const ev = msg.event && typeof msg.event === "object" ? msg.event : void 0;
			if (!ev) return;
			this.handleStreamEvent(ev, turn, emit);
			return;
		}
		if (type === "assistant") {
			this.handleAssistantMessage(msg, turn, emit);
			return;
		}
		if (type === "user") {
			if (turn.cancelled) return;
			const message = msg.message && typeof msg.message === "object" ? msg.message : void 0;
			const content = Array.isArray(message?.content) ? message.content : void 0;
			if (!content) return;
			const hadOpenTool = turn.pendingToolUses.size > 0 || turn.awaitingToolResult;
			let sawToolResult = false;
			for (const raw of content) {
				if (!raw || typeof raw !== "object") continue;
				const block = raw;
				if (block.type !== "tool_result") continue;
				sawToolResult = true;
				this.cancelResultTimer(turn);
				if (typeof block.tool_use_id === "string" && block.tool_use_id !== "") {
					const toolId = block.tool_use_id;
					turn.pendingToolUses.delete(toolId);
					const info = turn.toolCalls.get(toolId);
					if (info) {
						turn.toolCalls.delete(toolId);
						emit({
							type: "tool",
							id: toolId,
							phase: "completed",
							kind: info.kind,
							name: info.name,
							title: info.title,
							output: claudeToolResultText(block.content),
							failed: block.is_error === true
						});
					}
				}
				turn.awaitingToolResult = false;
				turn.messageHasToolUse = false;
				turn.messageStopReason = null;
			}
			if (sawToolResult) {
				if (hadOpenTool && !this.toolRunning()) emit({ type: "idle" });
				this.maybeScheduleResultFallback(turn);
			}
			return;
		}
		if (type === "result") this.handleResult(msg, turn, emit);
	}
	checkMcpServers(servers) {
		if (!this.mcpServerName || !Array.isArray(servers) || this.mcpReconnectSent || this.currentTurn?.cancelled) return;
		const server = servers.find((item) => item?.name === this.mcpServerName);
		if (server?.status === "connected" || server?.status === "pending") return;
		if (!server) {
			this.warnMcpUnavailable("server missing from initialization");
			return;
		}
		if (server.status !== "failed") return;
		this.mcpReconnectSent = true;
		this.sendControlRequest({
			subtype: "mcp_reconnect",
			serverName: this.mcpServerName
		}, this.mcpReconnectTimeoutMs).catch((error) => {
			if (this.dead) return;
			const message = error instanceof Error ? error.message : "";
			const code = message.match(/\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND)\b/)?.[0];
			this.warnMcpUnavailable(code ?? (message.includes("timed out") ? "reconnect timed out" : "reconnect failed"));
		});
	}
	warnMcpUnavailable(reason) {
		if (this.mcpUnavailableWarned) return;
		this.mcpUnavailableWarned = true;
		const text = `Claude Code: DSH MCP tools unavailable (${reason}).`;
		if (this.activeHandler && this.pendingPrompts && !this.currentTurn?.cancelled) this.activeHandler({
			type: "status",
			text,
			warning: true
		});
		else this.pendingMcpWarning = text;
	}
	handleSystemMessage(msg) {
		const subtype = typeof msg.subtype === "string" ? msg.subtype : "";
		const turn = this.currentTurn;
		if (turn) this.cancelResultTimer(turn);
		if (subtype === "init") {
			const sessionId = typeof msg.session_id === "string" && msg.session_id ? msg.session_id : void 0;
			const mode = msg.permissionMode ?? msg.permission_mode;
			if (mode === "bypassPermissions" && this.currentPermissionMode !== "full-access" || this.currentPermissionMode === "read-only" && (mode === "acceptEdits" || mode === "auto")) {
				const mismatch = claudeOptionError("Claude Code announced a more permissive mode than requested.", "LOCAL_AGENT_MODE");
				this.rejectControls(mismatch);
				this.rejectTurn(mismatch);
				this.close();
				return;
			}
			if (this.resumed && sessionId && sessionId !== this.sessionId) {
				const lost = claudeOptionError("Claude Code resumed a different conversation.", this.resumeOnly ? "LOCAL_AGENT_SESSION_LOST" : "LOCAL_AGENT_ERROR");
				this.rejectControls(lost);
				this.rejectTurn(lost);
				this.close();
				return;
			}
			if (sessionId) for (const [id, pending] of this.pendingControls) {
				if (!pending.acceptSystemInit) continue;
				this.pendingControls.delete(id);
				clearTimeout(pending.timer);
				pending.resolve({});
			}
			this.initModel = typeof msg.model === "string" && msg.model !== "" ? msg.model : void 0;
			if (typeof msg.cwd === "string" && isAbsolute(msg.cwd)) this.permissionCwd = msg.cwd;
			this.checkMcpServers(msg.mcp_servers);
			if (sessionId && sessionId !== this.sessionId) {
				this.sessionId = sessionId;
				this.idConfirmed = true;
				this.activeHandler?.({
					type: "session-id",
					id: sessionId
				});
			} else if (sessionId) this.idConfirmed = true;
			return;
		}
		if (!turn || turn.cancelled || !this.pendingPrompts) return;
		if (subtype === "compact_boundary") {
			turn.compacting = false;
			this.activeHandler?.({
				type: "compaction",
				status: "completed"
			});
			this.maybeScheduleResultFallback(turn);
			return;
		}
		if (subtype === "status" && msg.status === "compacting") {
			turn.compacting = true;
			this.activeHandler?.({
				type: "compaction",
				status: "started"
			});
			return;
		}
		if (subtype === "status" && turn.compacting) {
			turn.compacting = false;
			this.maybeScheduleResultFallback(turn);
			return;
		}
		if (subtype === "hook_started") {
			turn.pendingHooks.add(String(msg.hook_id ?? msg.uuid ?? "hook"));
			return;
		}
		if (subtype === "hook_response") {
			if (msg.hook_id !== void 0 || msg.uuid !== void 0) turn.pendingHooks.delete(String(msg.hook_id ?? msg.uuid));
			else turn.pendingHooks.clear();
			this.maybeScheduleResultFallback(turn);
			return;
		}
		if (subtype === "api_retry") turn.retryingApi = true;
	}
	handleStreamEvent(ev, turn, emit) {
		const wasRetrying = turn.retryingApi;
		turn.retryingApi = false;
		if (wasRetrying && !this.toolRunning()) emit({ type: "idle" });
		turn.turnSawStreamEvent = true;
		const index = typeof ev.index === "number" ? ev.index : 0;
		if (ev.type === "message_start") {
			this.cancelResultTimer(turn);
			turn.inMessage = true;
			turn.messageHasToolUse = false;
			turn.messageStopReason = null;
			turn.messageStopped = false;
			turn.turnHasAssistantOutput = false;
			const message = ev.message && typeof ev.message === "object" ? ev.message : void 0;
			turn.streamMessageId = typeof message?.id === "string" && message.id !== "" ? message.id : `anon-${++turn.messageSeq}`;
			this.recordTurnUsage(turn, message?.usage);
			return;
		}
		if (ev.type === "content_block_start") {
			this.cancelResultTimer(turn);
			if ((ev.content_block && typeof ev.content_block === "object" ? ev.content_block : void 0)?.type === "tool_use") {
				turn.messageHasToolUse = true;
				turn.turnHasAssistantOutput = false;
			}
			return;
		}
		if (ev.type === "content_block_delta") {
			this.cancelResultTimer(turn);
			const delta = ev.delta && typeof ev.delta === "object" ? ev.delta : void 0;
			if (!delta) return;
			if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
				turn.apiFailure = void 0;
				if (!turn.messageHasToolUse) turn.turnHasAssistantOutput = true;
				this.appendStreamedBlockText(turn, index, delta.text);
				emit({
					type: "text",
					text: delta.text,
					blockId: `${turn.streamMessageId ?? ""}:${index}`
				});
			} else if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
				this.appendStreamedBlockText(turn, index, delta.thinking);
				emit({
					type: "thought",
					text: delta.thinking,
					blockId: `${turn.streamMessageId ?? ""}:${index}`
				});
			}
			return;
		}
		if (ev.type === "content_block_stop") {
			this.cancelResultTimer(turn);
			return;
		}
		if (ev.type === "message_delta") {
			this.cancelResultTimer(turn);
			const delta = ev.delta && typeof ev.delta === "object" ? ev.delta : void 0;
			if (typeof delta?.stop_reason === "string") turn.messageStopReason = delta.stop_reason;
			this.recordTurnUsage(turn, ev.usage);
			this.maybeScheduleResultFallback(turn);
			return;
		}
		if (ev.type === "message_stop") {
			turn.inMessage = false;
			turn.messageStopped = true;
			this.maybeScheduleResultFallback(turn);
		}
	}
	handleAssistantMessage(msg, turn, emit) {
		if (turn.cancelled) return;
		const wasRetrying = turn.retryingApi;
		const message = msg.message && typeof msg.message === "object" ? msg.message : void 0;
		if (msg.isApiErrorMessage === true || message?.isApiErrorMessage === true || msg.error) {
			this.cancelResultTimer(turn);
			turn.apiFailure = claudeFailure(msg, (Array.isArray(message?.content) ? message.content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text) : []).join("\n"));
			return;
		}
		const usage = message?.usage;
		turn.apiFailure = void 0;
		turn.retryingApi = false;
		this.cancelResultTimer(turn);
		if (typeof message?.id === "string" && message.id && turn.lastMessageId !== message.id) {
			turn.lastMessageId = message.id;
			if (!turn.inMessage && turn.streamMessageId !== message.id) {
				turn.messageHasToolUse = false;
				turn.messageStopReason = null;
				turn.messageStopped = false;
			}
		}
		if (typeof message?.stop_reason === "string") turn.messageStopReason = message.stop_reason;
		const messageId = typeof message?.id === "string" && message.id !== "" ? message.id : turn.streamMessageId ?? `anon-${++turn.messageSeq}`;
		if (usage !== void 0) {
			if (typeof message?.id === "string" && message.id !== "") turn.turnCalls.add(message.id);
			this.recordTurnUsage(turn, usage);
			const used = usageUsedTotal(usage);
			if (used > 0) emit({
				type: "context",
				used
			});
		}
		const content = Array.isArray(message?.content) ? message.content : [];
		let sawToolUse = false;
		let sawText = false;
		content.forEach((raw, index) => {
			if (!raw || typeof raw !== "object") return;
			const block = raw;
			if (block.type === "text") {
				if (typeof block.text !== "string" || block.text === "") return;
				sawText = true;
				this.emitAssistantBlockText(turn, messageId, index, block.text, "text", emit);
			} else if (block.type === "thinking") {
				if (typeof block.thinking !== "string" || block.thinking === "") return;
				this.emitAssistantBlockText(turn, messageId, index, block.thinking, "thought", emit);
			} else if (block.type === "tool_use") {
				const toolId = typeof block.id === "string" && block.id !== "" ? block.id : void 0;
				if (toolId) {
					if (turn.emittedToolUses.has(toolId)) return;
					turn.emittedToolUses.add(toolId);
					turn.pendingToolUses.add(toolId);
				} else turn.awaitingToolResult = true;
				sawToolUse = true;
				if (typeof block.name !== "string" || !READ_TOOLS.has(block.name)) this.permissionCwd = void 0;
				turn.messageHasToolUse = true;
				turn.turnHasAssistantOutput = false;
				if (typeof block.name === "string" && isMetaToolName(block.name)) return;
				const toolName = typeof block.name === "string" && block.name !== "" ? block.name : "tool";
				if (toolName === "AskUserQuestion" || isOwnMcpToolName(toolName, this.mcpServerName)) return;
				const input = block.input && typeof block.input === "object" && !Array.isArray(block.input) ? block.input : {};
				const commandValue = input.command ?? input.cmd;
				const command = typeof commandValue === "string" && commandValue.trim() !== "" ? commandValue.trim() : void 0;
				const detail = typeof input.description === "string" && input.description.trim() !== "" ? input.description.trim() : void 0;
				const info = {
					name: toolName,
					kind: claudeToolKind(toolName),
					title: claudeActivityText(block)
				};
				if (toolId) turn.toolCalls.set(toolId, info);
				emit({
					type: "tool",
					id: toolId ?? `claude-anonymous-${randomUUID()}`,
					phase: "started",
					kind: info.kind,
					name: info.name,
					title: info.title,
					...command !== void 0 ? { command } : {},
					...detail !== void 0 ? { detail } : {},
					...typeof input.cwd === "string" && input.cwd !== "" ? { cwd: input.cwd } : {}
				});
			}
		});
		if (sawToolUse) turn.turnHasAssistantOutput = false;
		else if (sawText) turn.turnHasAssistantOutput = true;
		if (wasRetrying && !this.toolRunning()) emit({ type: "idle" });
		this.maybeScheduleResultFallback(turn);
	}
	emitAssistantBlockText(turn, messageId, index, full, kind, emit) {
		let key = `${messageId}:${index}`;
		if (messageId === "" && turn.streamMessageId !== void 0) key = `${turn.streamMessageId}:${index}`;
		let already = turn.emittedBlockText.get(key);
		if (already === void 0 && messageId !== "" && turn.streamMessageId === void 0) {
			const anonymous = turn.emittedBlockText.get(`:${index}`);
			if (anonymous !== void 0) {
				already = anonymous;
				key = `:${index}`;
			}
		}
		already ??= "";
		if (full === already) return;
		let remainder;
		if (already === "") remainder = full;
		else if (full.startsWith(already)) remainder = full.slice(already.length);
		if (remainder === void 0 || remainder === "") return;
		turn.emittedBlockText.set(key, full);
		if (kind === "text") emit({
			type: "text",
			text: remainder,
			blockId: key
		});
		else emit({
			type: "thought",
			text: remainder,
			blockId: key
		});
	}
	appendStreamedBlockText(turn, index, delta) {
		const key = `${turn.streamMessageId ?? ""}:${index}`;
		turn.emittedBlockText.set(key, `${turn.emittedBlockText.get(key) ?? ""}${delta}`);
	}
	handleResult(msg, turn, emit) {
		this.cancelResultTimer(turn);
		if (this.pendingPrompts === 0) return;
		const awaitingResume = this.awaitingResume;
		this.awaitingResume = false;
		this.cancelPendingPermissions();
		if (turn.cancelled) {
			if (--this.pendingPrompts === 0) this.resolveTurn();
			return;
		}
		const errors = Array.isArray(msg.errors) ? msg.errors.filter((e) => typeof e === "string") : [];
		const detail = typeof msg.result === "string" && msg.result.trim() ? msg.result.trim() : errors.join("; ");
		const failed = msg.is_error === true || typeof msg.subtype === "string" && msg.subtype.startsWith("error_") || turn.apiFailure !== void 0;
		const usage = extractClaudeUsage(msg.usage);
		const failure = failed ? claudeFailure(msg, detail, turn.apiFailure) : void 0;
		if (awaitingResume && msg.is_error === true && msg.num_turns === 0 && this.pendingPrompts === 1 && !usage && !failure?.status && !failure?.code && !msg.error && !msg.total_cost_usd && (msg.modelUsage == null || typeof msg.modelUsage === "object" && !Object.keys(msg.modelUsage).length) && (msg.permission_denials == null || Array.isArray(msg.permission_denials) && !msg.permission_denials.length) && (msg.errors == null || Array.isArray(msg.errors) && msg.errors.length === errors.length) && (!msg.session_id || msg.session_id === this.sessionId) && missingConversation(detail, this.sessionId) && errors.every((text) => missingConversation(text, this.sessionId))) {
			this.rejectTurn(claudeOptionError("Claude Code no longer has this conversation.", "LOCAL_AGENT_SESSION_LOST"));
			this.close();
			return;
		}
		const contextWindow = pickClaudeContextWindow(msg.modelUsage, this.initModel ?? this.currentModel, this.resolvedModels);
		const retireChild = failed && this.pendingPrompts > 1;
		this.pendingPrompts = failed ? 0 : this.pendingPrompts - 1;
		this.resetTurnState(turn);
		if (contextWindow !== void 0) emit({
			type: "context",
			size: contextWindow
		});
		if (usage) emit({
			type: "usage",
			usage
		});
		if (this.pendingPrompts > 0) return;
		if (failure) emit(failure);
		else emit({
			type: "done",
			stopReason: "stop"
		});
		this.resolveTurn();
		if (retireChild) this.close();
	}
	recordTurnUsage(turn, usage) {
		if (!usage || typeof usage !== "object") return;
		const u = usage;
		const previous = turn.turnUsage ?? {};
		const pick = (key) => typeof u[key] === "number" ? u[key] : typeof previous[key] === "number" ? previous[key] : void 0;
		const next = {};
		const input = pick("input_tokens");
		const output = pick("output_tokens");
		const cacheRead = pick("cache_read_input_tokens");
		const cacheWrite = pick("cache_creation_input_tokens");
		if (input !== void 0) next.input_tokens = input;
		if (output !== void 0) next.output_tokens = output;
		if (cacheRead !== void 0 && cacheRead > 0) next.cache_read_input_tokens = cacheRead;
		if (cacheWrite !== void 0 && cacheWrite > 0) next.cache_creation_input_tokens = cacheWrite;
		turn.turnUsage = next;
	}
	cancelResultTimer(turn) {
		if (turn.timer !== void 0) {
			clearTimeout(turn.timer);
			turn.timer = void 0;
		}
	}
	resetTurnState(turn) {
		this.cancelResultTimer(turn);
		turn.apiFailure = void 0;
		turn.turnCalls.clear();
		turn.pendingToolUses.clear();
		turn.pendingHooks.clear();
		turn.awaitingToolResult = false;
		turn.retryingApi = false;
		turn.inMessage = false;
		turn.messageHasToolUse = false;
		turn.messageStopReason = null;
		turn.messageStopped = false;
		turn.turnSawStreamEvent = false;
		turn.turnHasAssistantOutput = false;
		turn.turnUsage = void 0;
		turn.streamMessageId = void 0;
		turn.lastMessageId = void 0;
		turn.messageSeq = 0;
		turn.emittedBlockText.clear();
		turn.emittedToolUses.clear();
		turn.toolCalls.clear();
	}
	canFinishWithoutResult(turn) {
		if (this.pendingPrompts !== 1 || this.retired || turn.cancelled) return false;
		if (!turn.turnHasAssistantOutput || turn.apiFailure) return false;
		if (turn.inMessage && !TERMINAL_STOP_REASONS.has(turn.messageStopReason ?? "") || turn.messageHasToolUse) return false;
		if (turn.messageStopReason !== null && !TERMINAL_STOP_REASONS.has(turn.messageStopReason)) return false;
		if (turn.pendingToolUses.size > 0 || turn.awaitingToolResult) return false;
		if (this.pendingPermissionDecisions.size > 0 || turn.pendingHooks.size > 0 || turn.compacting || turn.retryingApi) return false;
		return true;
	}
	maybeScheduleResultFallback(turn) {
		this.cancelResultTimer(turn);
		if (this.dead || !this.canFinishWithoutResult(turn)) return;
		const definitive = turn.messageStopped || TERMINAL_STOP_REASONS.has(turn.messageStopReason ?? "");
		if (!definitive && turn.turnSawStreamEvent) return;
		const delay = definitive ? this.resultGraceMs : this.resultFallbackMs;
		if (!(delay > 0)) return;
		turn.timer = setTimeout(() => {
			turn.timer = void 0;
			if (this.dead || !this.canFinishWithoutResult(turn)) return;
			this.finishWithoutResult(turn, true);
		}, delay);
		turn.timer.unref?.();
	}
	finishWithoutResult(turn, retireChild) {
		if (this.pendingPrompts === 0 || this.currentTurn !== turn) return;
		this.cancelResultTimer(turn);
		const usage = extractClaudeUsage(turn.turnUsage);
		this.pendingPrompts = 0;
		this.resetTurnState(turn);
		this.pendingPermissionDecisions.clear();
		if (usage && this.activeHandler) this.activeHandler({
			type: "usage",
			usage
		});
		if (this.activeHandler) this.activeHandler({
			type: "done",
			stopReason: "stop"
		});
		this.resolveTurn();
		if (retireChild) this.close();
	}
	resolveTurn() {
		const finish = this.finishTurn;
		this.finishTurn = void 0;
		this.failTurn = void 0;
		finish?.();
	}
	rejectTurn(error) {
		const fail = this.failTurn;
		this.finishTurn = void 0;
		this.failTurn = void 0;
		fail?.(error);
	}
	writePrompt(blocks) {
		const turn = this.currentTurn;
		try {
			this.transport.sendRaw({
				type: "user",
				message: {
					role: "user",
					content: claudeContentFor(blocks)
				}
			}, (error) => {
				if (error && this.currentTurn === turn && this.pendingPrompts && !this.dead) {
					this.rejectTurn(claudeOptionError(`Claude stopped reading input: ${error.message}`, "LOCAL_AGENT_EXIT"));
					this.close();
				}
			});
		} catch (error) {
			throw claudeOptionError(`Claude stopped reading input: ${error instanceof Error ? error.message : String(error)}`, "LOCAL_AGENT_EXIT");
		}
	}
	handleExit(error) {
		this.cleanupPrompt();
		if (!this.retired) error = claudeOptionError(error.message, "LOCAL_AGENT_EXIT");
		this.rejectControls(error);
		const turn = this.currentTurn;
		if (!turn) return;
		this.cancelResultTimer(turn);
		const complete = error.message === "CLI process exited." && this.canFinishWithoutResult(turn);
		this.cancelPendingPermissions();
		if (turn.cancelled) {
			this.resolveTurn();
			return;
		}
		if (this.pendingPrompts === 0) return;
		if (complete) {
			this.finishWithoutResult(turn, false);
			return;
		}
		if (!this.retired && turn.apiFailure && this.activeHandler) {
			this.activeHandler(turn.apiFailure);
			this.resolveTurn();
			return;
		}
		this.rejectTurn(error);
	}
	rejectControls(error) {
		for (const [, entry] of this.pendingControls) {
			if (entry.timer) clearTimeout(entry.timer);
			entry.reject(error);
		}
		this.pendingControls.clear();
	}
	async runTurn(request, onEvent) {
		if (this.dead) throw claudeOptionError("Claude session process is closed.", "LOCAL_AGENT_EXIT");
		if (request.signal.aborted) return;
		if (this.runningTurn) throw new Error("Claude session already has a running turn.");
		this.runningTurn = true;
		const onAbort = () => this.cancel();
		request.signal.addEventListener("abort", onAbort, { once: true });
		try {
			await this.dispatchTurn(request, onEvent);
		} finally {
			request.signal.removeEventListener("abort", onAbort);
			this.runningTurn = false;
		}
	}
	async dispatchTurn(request, onEvent) {
		if (!this.permissionModeConfirmed || request.permissionMode !== this.currentPermissionMode) {
			let response;
			try {
				response = await this.sendControlRequest({
					subtype: "set_permission_mode",
					mode: permissionModeArg(request.permissionMode)
				}, 1e4);
			} catch (error) {
				if (!(error instanceof Error && error.name === "ClaudeControlRefused")) this.permissionModeConfirmed = false;
				throw claudeOptionError(`Claude did not apply permission mode "${request.permissionMode}": ${error instanceof Error ? error.message : String(error)}`, "LOCAL_AGENT_MODE");
			}
			const reported = typeof response.mode === "string" ? response.mode : typeof response.permissionMode === "string" ? response.permissionMode : void 0;
			if (reported !== void 0 && reported !== permissionModeArg(request.permissionMode)) {
				this.permissionModeConfirmed = false;
				throw claudeOptionError(`Claude did not apply permission mode "${request.permissionMode}" (reported "${reported}").`, "LOCAL_AGENT_MODE");
			}
			this.currentPermissionMode = request.permissionMode;
			this.permissionModeConfirmed = true;
		}
		if (request.signal.aborted) return;
		const nextModel = request.model && request.model !== "default" ? request.model : void 0;
		if (!this.modelConfirmed || nextModel !== this.currentModel) {
			let response;
			this.modelConfirmed = false;
			try {
				response = await this.sendControlRequest({
					subtype: "set_model",
					model: nextModel ?? null
				}, 1e4);
			} catch (error) {
				throw claudeOptionError(`Claude did not switch to model ${nextModel ?? "default"}: ${error instanceof Error ? error.message : String(error)}`, "LOCAL_AGENT_MODEL");
			}
			const reported = typeof response.model === "string" ? response.model : void 0;
			if (reported !== void 0 && nextModel !== void 0 && reported !== nextModel && reported !== this.resolvedModels.get(nextModel)) throw claudeOptionError(`Claude did not switch to model ${nextModel} (reported "${reported}").`, "LOCAL_AGENT_MODEL");
			this.currentModel = nextModel;
			this.initModel = void 0;
			this.modelConfirmed = true;
		}
		if (request.signal.aborted) return;
		if (request.reasoningEffort !== this.currentEffort) {
			try {
				await this.sendControlRequest({
					subtype: "apply_flag_settings",
					settings: request.reasoningEffort ? { effortLevel: request.reasoningEffort } : {}
				}, 1e4);
			} catch (error) {
				throw claudeOptionError(`Claude did not apply reasoning effort "${request.reasoningEffort ?? "default"}": ${error instanceof Error ? error.message : String(error)}`, "LOCAL_AGENT_OPTION");
			}
			this.currentEffort = request.reasoningEffort;
		}
		if (request.signal.aborted) return;
		const turn = {
			cancelled: false,
			inMessage: false,
			messageHasToolUse: false,
			messageStopReason: null,
			messageStopped: false,
			turnSawStreamEvent: false,
			turnHasAssistantOutput: false,
			pendingToolUses: /* @__PURE__ */ new Set(),
			awaitingToolResult: false,
			retryingApi: false,
			pendingHooks: /* @__PURE__ */ new Set(),
			compacting: false,
			turnCalls: /* @__PURE__ */ new Set(),
			messageSeq: 0,
			emittedBlockText: /* @__PURE__ */ new Map(),
			emittedToolUses: /* @__PURE__ */ new Set(),
			toolCalls: /* @__PURE__ */ new Map()
		};
		const turnFinished = new Promise((resolve, reject) => {
			this.finishTurn = resolve;
			this.failTurn = reject;
		});
		this.currentTurn = turn;
		this.activeHandler = onEvent;
		try {
			this.pendingPrompts += 1;
			this.writePrompt(request.blocks);
			onEvent({ type: "accepted" });
			if (this.pendingMcpWarning) {
				onEvent({
					type: "status",
					text: this.pendingMcpWarning,
					warning: true
				});
				this.pendingMcpWarning = void 0;
			}
			await turnFinished;
		} finally {
			this.cancelResultTimer(turn);
			clearTimeout(turn.cancelTimer);
			this.cancelPendingPermissions();
			if (this.currentTurn === turn) this.currentTurn = void 0;
			this.activeHandler = void 0;
			this.finishTurn = void 0;
			this.failTurn = void 0;
			this.pendingPrompts = 0;
		}
	}
	cancel() {
		const turn = this.currentTurn;
		if (!turn) {
			if (this.runningTurn) this.close();
			return;
		}
		if (turn.cancelled || !this.pendingPrompts || this.dead) return;
		turn.cancelled = true;
		this.cancelResultTimer(turn);
		this.cancelPendingPermissions();
		turn.cancelTimer = setTimeout(() => {
			if (this.currentTurn === turn && this.pendingPrompts > 0) this.close();
		}, this.cancelAckTimeoutMs);
		turn.cancelTimer.unref?.();
		try {
			this.transport.sendRaw({
				type: "control_request",
				request_id: randomUUID(),
				request: { subtype: "interrupt" }
			});
		} catch {
			this.close();
		}
	}
	cancelPendingPermissions() {
		for (const finish of [...this.pendingPermissionDecisions.values()]) finish(null);
		this.pendingPermissionDecisions.clear();
	}
	steerDropsInput(turn) {
		return (turn.pendingToolUses.size > 0 || turn.awaitingToolResult) && this.pendingPermissionDecisions.size === 0 && turn.pendingHooks.size === 0;
	}
	async steer(blocks, signal) {
		const turn = this.currentTurn;
		if (this.dead || !this.pendingPrompts || !this.runningTurn || !this.activeHandler || !turn || turn.cancelled || signal?.aborted) return false;
		if (this.steerDropsInput(turn)) return false;
		try {
			this.pendingPrompts += 1;
			this.writePrompt(blocks);
			this.cancelResultTimer(turn);
			return true;
		} catch {
			if (this.pendingPrompts > 0) this.pendingPrompts -= 1;
			return false;
		}
	}
	async compact(signal) {
		if (this.dead || signal.aborted || this.runningTurn) return false;
		let errorMessage;
		try {
			await this.runTurn({
				blocks: [{
					type: "text",
					text: "/compact"
				}],
				model: this.currentModel,
				reasoningEffort: this.currentEffort,
				cwd: this.cwd,
				permissionMode: this.currentPermissionMode,
				approvalPolicy: "never",
				signal
			}, (event) => {
				if (event.type === "error") errorMessage = event.message;
				else if (event.type === "permission") event.reply(null);
			});
			return !signal.aborted && errorMessage === void 0;
		} catch {
			return false;
		}
	}
	async close() {
		if (!this.retired) {
			this.retired = true;
			this.handleExit(claudeOptionError("Claude session closed.", "LOCAL_AGENT_EXIT"));
		}
		await this.transport.close();
		this.cleanupPrompt();
	}
	toolRunning() {
		const turn = this.currentTurn;
		if (!turn || turn.cancelled || !this.runningTurn || this.dead) return false;
		return turn.pendingToolUses.size > 0 || turn.awaitingToolResult || turn.retryingApi;
	}
	handleIncomingControlRequest(msg) {
		const requestId = typeof msg.request_id === "string" ? msg.request_id : "";
		const req = msg.request && typeof msg.request === "object" ? msg.request : void 0;
		if (!requestId || !req) return;
		if (req.subtype === "can_use_tool") {
			const toolName = typeof req.tool_name === "string" ? req.tool_name : "";
			if (!toolName || toolName !== toolName.trim() || req.input != null && (typeof req.input !== "object" || Array.isArray(req.input))) {
				this.replyControl(requestId, {
					behavior: "deny",
					message: "Malformed tool request."
				});
				return;
			}
			const input = req.input ?? {};
			const emit = this.activeHandler;
			const turn = this.currentTurn;
			if (!emit || !turn || !this.pendingPrompts) {
				this.replyControl(requestId, {
					behavior: "deny",
					message: "No active turn."
				});
				return;
			}
			this.cancelResultTimer(turn);
			if (toolName === "AskUserQuestion") {
				const hint = this.mcpServerName ? ` Alternatively use mcp__${this.mcpServerName}__ask_user_question if available.` : "";
				this.replyControl(requestId, {
					behavior: "deny",
					message: ASK_USER_QUESTION_DENIAL + hint
				});
				return;
			}
			if (turn.cancelled) {
				this.replyControl(requestId, {
					behavior: "deny",
					message: INTERRUPTED_MESSAGE
				});
				return;
			}
			if (this.mcpServerName && toolName === `mcp__${this.mcpServerName}__ask_user_question`) {
				this.replyControl(requestId, {
					behavior: "allow",
					updatedInput: input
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
			const changes = !READ_TOOLS.has(toolName);
			const finish = (optionId) => {
				if (this.pendingPermissionDecisions.get(requestId) !== finish) return;
				this.pendingPermissionDecisions.delete(requestId);
				if (optionId === "allow" && this.currentTurn === turn && !turn.cancelled && !this.dead) {
					if (changes) this.permissionCwd = void 0;
					this.replyControl(requestId, {
						behavior: "allow",
						updatedInput: input
					});
				} else this.replyControl(requestId, {
					behavior: "deny",
					message: turn.cancelled ? INTERRUPTED_MESSAGE : "The user denied this action."
				});
			};
			this.pendingPermissionDecisions.set(requestId, finish);
			try {
				emit({
					type: "permission",
					id: requestId,
					title: `Claude tool: ${toolName}`,
					detail: JSON.stringify({
						cwd: this.permissionCwd,
						input
					}),
					changes,
					options,
					reply: finish
				});
			} catch {
				finish(null);
			}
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
function claudeInitErrorText(error, stderr) {
	return `${error instanceof Error ? error.message : String(error)}\n${stderr.join("\n")}`;
}
const claudeDriver = {
	kernelId: "claude",
	async listModels(executable, opts) {
		let lastError;
		const features = { ...defaultFlags };
		for (let attempt = 0; attempt < 4; attempt++) {
			opts.signal.throwIfAborted();
			let sessionRef;
			const transport = new JsonRpcTransport({
				file: executable.file,
				args: [
					...executable.prefixArgs,
					...CLAUDE_BASE_ARGS,
					...claudeFeatureArgs(features)
				],
				cwd: opts.cwd,
				...executable.probeEnv ? { env: executable.probeEnv } : {},
				onMessage: (msg) => sessionRef?.handleMessage(msg),
				onExit: (err) => sessionRef?.handleExit(err)
			});
			sessionRef = new ClaudeDriverSession(transport, randomUUID(), opts.cwd, [], "workspace-write");
			const onAbort = () => {
				sessionRef?.close();
			};
			opts.signal.addEventListener("abort", onAbort, { once: true });
			try {
				const models = await sessionRef.probeModels(opts.signal);
				opts.signal.throwIfAborted();
				return models;
			} catch (error) {
				opts.signal.throwIfAborted();
				lastError = error;
				if (noteUnsupportedClaudeFlags(features, claudeInitErrorText(error, transport.stderrTail()))) continue;
				throw error;
			} finally {
				opts.signal.removeEventListener("abort", onAbort);
				await sessionRef.close();
			}
		}
		throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "Claude model listing failed."));
	},
	async openSession(executable, opts) {
		if (opts.resumeOnly && (!opts.resumeId || opts.forkFromId)) throw claudeOptionError("Claude requires a saved session to resume.", "LOCAL_AGENT_SESSION_LOST");
		const timing = opts;
		const features = { ...defaultFlags };
		const spawnAttempt = async (extraArgs, flags) => {
			let lastError;
			for (let attempt = 0; attempt <= Object.keys(features).length; attempt++) {
				opts.signal.throwIfAborted();
				const tempFiles = [];
				let sessionRef;
				let transport;
				const onAbort = () => {
					sessionRef?.close();
				};
				try {
					const args = [
						...executable.prefixArgs,
						...CLAUDE_BASE_ARGS,
						...claudeFeatureArgs(features),
						"--permission-mode",
						permissionModeArg(opts.permissionMode),
						...claudeSystemPromptArgs(opts.systemPrompt, tempFiles, features.systemPromptFile),
						...claudeMcpArgs(opts.mcp),
						...extraArgs
					];
					transport = new JsonRpcTransport({
						file: executable.file,
						args,
						cwd: opts.cwd,
						env: opts.mcp && executable.env ? withLoopbackNoProxy(executable.env) : executable.env,
						onMessage: (msg) => sessionRef?.handleMessage(msg),
						onExit: (err) => sessionRef?.handleExit(err)
					});
					const sessionId = flags.resumed && opts.resumeId ? opts.resumeId : randomUUID();
					sessionRef = new ClaudeDriverSession(transport, sessionId, opts.cwd, tempFiles, opts.permissionMode, {
						...flags,
						resumeOnly: opts.resumeOnly,
						resultGraceMs: timing.resultGraceMs,
						resultFallbackMs: timing.resultFallbackMs,
						cancelAckTimeoutMs: timing.cancelAckTimeoutMs,
						mcpServerName: opts.mcp?.name,
						mcpReconnectTimeoutMs: timing.mcpReconnectTimeoutMs
					});
					opts.signal.addEventListener("abort", onAbort, { once: true });
					await sessionRef.initialize(true);
					opts.signal.throwIfAborted();
					if (opts.resumeOnly && sessionRef.dead) throw claudeOptionError("Claude Code could not resume the original conversation.", "LOCAL_AGENT_SESSION_LOST");
					return sessionRef;
				} catch (error) {
					lastError = error;
					const stderr = claudeInitErrorText(error, transport?.stderrTail() ?? []);
					if (sessionRef) await sessionRef.close();
					else {
						await transport?.close();
						cleanupTempFiles(tempFiles);
					}
					opts.signal.throwIfAborted();
					if (noteUnsupportedClaudeFlags(features, stderr)) continue;
					throw error;
				} finally {
					opts.signal.removeEventListener("abort", onAbort);
				}
			}
			throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "Claude session could not start."));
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
			opts.signal.throwIfAborted();
			const message = error instanceof Error ? error.message : String(error);
			const targetId = opts.forkFromId ?? opts.resumeId;
			const missing = targetId && missingConversation(message.replace(/^CLI process exited \(code=\d+, signal=none\): /, ""), targetId);
			const unsupportedFork = opts.forkFromId && /(?:unknown|unrecognized) option.*fork-session/i.test(message);
			if (opts.resumeOnly || !opts.resumeId && !opts.forkFromId || !missing && !unsupportedFork) throw error;
			return await spawnAttempt([], {
				resumed: false,
				forked: false,
				idConfirmed: false
			});
		}
	}
};
// src/host/drivers/codex.ts
const CANCEL_ACK_TIMEOUT_MS = 3e3;
const TURN_START_TIMEOUT_MS = 6e4;
const COMPACTION_TIMEOUT_MS = 12e4;
const EFFORT_ORDER = [
	"off",
	"none",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
];
const NON_ACTIVITY_ITEMS = /* @__PURE__ */ new Set([
	"userMessage",
	"user_message",
	"developerMessage",
	"developer_message",
	"contextCompaction",
	"context_compaction"
]);
const META_TOOL_NAMES = /* @__PURE__ */ new Set([
	"search_tool",
	"search_tools",
	"use_tool",
	"list_tools",
	"tool_search",
	"toolsearch",
	"load_tool",
	"discover_tool",
	"discover_tools"
]);
function codexQuestionItems(raw) {
	if (!Array.isArray(raw)) return [];
	const out = [];
	raw.forEach((value, index) => {
		const question = recordOf(value);
		if (!question) return;
		const id = stringOf(question.id) ?? `q${index}`;
		const options = Array.isArray(question.options) ? question.options.flatMap((option) => {
			const entry = recordOf(option);
			const label = stringOf(entry?.label);
			if (!label) return [];
			const description = stringOf(entry?.description);
			return [{
				label,
				...description ? { description } : {}
			}];
		}) : void 0;
		out.push({
			id,
			question: stringOf(question.question) ?? "",
			...stringOf(question.header) ? { header: stringOf(question.header) } : {},
			...options !== void 0 ? { options } : {},
			...typeof question.isOther === "boolean" ? { isOther: question.isOther } : {},
			...typeof question.isSecret === "boolean" ? { isSecret: question.isSecret } : {}
		});
	});
	return out;
}
function codexAnswerMap(questions, answers) {
	const byId = new Map((answers ?? []).map((answer) => [answer.id, answer]));
	const out = Object.create(null);
	for (const question of questions) {
		const answer = byId.get(question.id);
		const values = answer === void 0 ? [] : [...answer.selected, ...typeof answer.custom === "string" && answer.custom.trim() !== "" ? [answer.custom.trim()] : []];
		out[question.id] = { answers: values };
	}
	return out;
}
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
	if (mode === "read-only") return {
		type: "readOnly",
		networkAccess: false
	};
	return {
		type: "workspaceWrite",
		writableRoots: [cwd],
		networkAccess: false,
		excludeTmpdirEnvVar: false,
		excludeSlashTmp: false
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
		command: process$1.execPath,
		args: [mcp.bridgePath, "--no-notification-stream"],
		tools: { ask_user_question: { approval_mode: "approve" } },
		env: {
			ELECTRON_RUN_AS_NODE: "1",
			THIRD_KERNEL_MCP_URL: mcp.url,
			THIRD_KERNEL_MCP_TOKEN: mcp.token,
			NO_PROXY: "127.0.0.1,localhost,::1",
			no_proxy: "127.0.0.1,localhost,::1"
		}
	} } } };
}
function recordOf(value) {
	return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function stringOf(value) {
	return typeof value === "string" && value !== "" ? value : void 0;
}
function threadIdOf(res) {
	const thread = recordOf(res?.thread);
	if (typeof thread?.id === "string" && thread.id) return thread.id;
	return typeof res?.threadId === "string" && res.threadId ? res.threadId : void 0;
}
function turnIdOf(reply) {
	return stringOf(recordOf(reply?.turn)?.id) ?? stringOf(reply?.id) ?? stringOf(reply?.turnId);
}
function codexInputFor(blocks, systemPrompt) {
	const input = [];
	for (const block of systemPrompt ? withSystemPromptBlocks(blocks, systemPrompt) : blocks) if (block.type === "image") input.push({
		type: "image",
		url: `data:${block.mediaType};base64,${block.base64}`
	});
	else if (block.text !== "") input.push({
		type: "text",
		text: block.text,
		text_elements: []
	});
	if (input.length === 0) input.push({
		type: "text",
		text: "",
		text_elements: []
	});
	return input;
}
function effortRank(id) {
	const rank = EFFORT_ORDER.indexOf(id.trim().toLowerCase());
	return rank === -1 ? EFFORT_ORDER.length : rank;
}
function sortEfforts(efforts) {
	return efforts.map((effort, index) => ({
		effort,
		index,
		rank: effortRank(effort.id)
	})).sort((a, b) => a.rank - b.rank || a.index - b.index).map((entry) => entry.effort);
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
	const obj = recordOf(raw);
	if (!obj) return void 0;
	const id = typeof obj.model === "string" && obj.model.trim() ? obj.model.trim() : typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : void 0;
	if (!id) return void 0;
	const name = typeof obj.displayName === "string" && obj.displayName.trim() ? obj.displayName.trim() : typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : id;
	const description = typeof obj.description === "string" && obj.description.trim() ? obj.description.trim() : void 0;
	const reasoningEfforts = sortEfforts((Array.isArray(obj.supportedReasoningEfforts) ? obj.supportedReasoningEfforts : []).map(normalizeEffort).filter((e) => e !== void 0));
	const contextWindow = typeof obj.contextWindow === "number" && obj.contextWindow > 0 ? obj.contextWindow : void 0;
	const inputModalities = Array.isArray(obj.inputModalities) ? obj.inputModalities.filter((item) => item === "text" || item === "image") : [];
	return {
		id,
		name,
		...description ? { description } : {},
		...contextWindow ? { contextWindow } : {},
		...reasoningEfforts.length > 0 ? { reasoningEfforts } : {},
		...inputModalities.length > 0 ? { inputModalities } : {}
	};
}
function bareToolName(name) {
	const text = String(name ?? "").trim();
	if (text === "") return "";
	const parts = text.replace(/^mcp(?:__|_)/i, "").split(/__|[:/]/).map((part) => part.trim()).filter((part) => part !== "");
	let base = parts.length > 0 ? parts.at(-1) : "";
	if (base.toLowerCase().startsWith("dsbot_") && base.toLowerCase() !== "dsbot") base = base.slice(6);
	return base;
}
function isMetaToolCall(name) {
	return META_TOOL_NAMES.has(bareToolName(name).toLowerCase());
}
function unwrapShellCommand(raw) {
	if (Array.isArray(raw)) {
		if (raw.length >= 3 && /(?:^|\/)(?:ba|z|da|k)?sh$/.test(String(raw[0])) && /^-[a-z]*c$/i.test(String(raw[1]))) return String(raw[2]);
		return raw.join(" ");
	}
	const text = String(raw ?? "").trim();
	const match = /^(?:\/\S+\/)?(?:ba|z|da|k)?sh\s+-[a-z]*c\s+(\S[\s\S]*)$/i.exec(text);
	if (!match) return text;
	const body = match[1].trim();
	if (body.startsWith("\"") && body.endsWith("\"") || body.startsWith("'") && body.endsWith("'")) {
		const quote = body[0];
		const inner = body.slice(1, -1);
		return quote === "\"" ? inner.replace(/\\(["\\$`])/g, "$1") : inner.replace(/'\\''/g, "'");
	}
	return body;
}
function numberValue(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}
function codexToolView(item) {
	const type = stringOf(item.type);
	if (!type) return void 0;
	const status = stringOf(item.status);
	const statusFailed = status === "failed" || status === "declined";
	const durationMs = numberValue(item.durationMs);
	switch (type) {
		case "commandExecution": {
			const command = unwrapShellCommand(item.command);
			const exitCode = numberValue(item.exitCode);
			const output = stringOf(item.aggregatedOutput);
			const cwd = stringOf(item.cwd);
			return {
				kind: "command",
				name: type,
				title: command || "Run command",
				...command ? { command } : {},
				...cwd ? { cwd } : {},
				...output !== void 0 ? { output } : {},
				...exitCode !== void 0 ? { exitCode } : {},
				...durationMs !== void 0 ? { durationMs } : {},
				failed: statusFailed || exitCode !== void 0 && exitCode !== 0
			};
		}
		case "fileChange": {
			const changes = Array.isArray(item.changes) ? item.changes : [];
			const paths = [];
			const details = [];
			for (const raw of changes) {
				const change = recordOf(raw);
				if (!change) continue;
				const path = stringOf(change.path);
				if (path) paths.push(path);
				const diff = typeof change.diff === "string" && change.diff ? `\n${change.diff}` : "";
				details.push(`${stringOf(change.kind) ?? "update"} ${path ?? "file"}${diff}`);
			}
			return {
				kind: "edit",
				name: type,
				title: paths.length > 0 ? `Edit ${paths.slice(0, 3).join(", ")}${paths.length > 3 ? ` (+${paths.length - 3} more)` : ""}` : "Edit files",
				...details.length > 0 ? { detail: details.join("\n\n") } : {},
				failed: statusFailed
			};
		}
		case "mcpToolCall": {
			const tool = stringOf(item.tool) ?? "tool";
			const server = stringOf(item.server);
			const args = recordOf(item.arguments);
			const result = recordOf(item.result);
			const rawContent = Array.isArray(result?.content) ? result.content : [];
			const parts = [];
			for (const raw of rawContent) {
				const block = recordOf(raw);
				if (block?.type === "text" && typeof block.text === "string" && block.text !== "") parts.push(block.text);
			}
			const message = stringOf(recordOf(item.error)?.message);
			return {
				kind: "mcp",
				name: tool,
				title: server ? `${server}/${tool}` : tool,
				...args ? { detail: JSON.stringify(args) } : {},
				...parts.length > 0 ? { output: parts.join("\n") } : message ? { output: message } : {},
				...durationMs !== void 0 ? { durationMs } : {},
				failed: statusFailed || message !== void 0
			};
		}
		case "dynamicToolCall": {
			const tool = stringOf(item.tool) ?? "tool";
			const output = (Array.isArray(item.contentItems) ? item.contentItems : []).map((raw) => stringOf(recordOf(raw)?.text)).filter((text) => text !== void 0).join("\n");
			return {
				kind: "other",
				name: tool,
				title: tool,
				...output ? { output } : {},
				...durationMs !== void 0 ? { durationMs } : {},
				failed: statusFailed || item.success === false
			};
		}
		case "webSearch": {
			const action = recordOf(item.action);
			const queries = Array.isArray(action?.queries) ? action.queries.filter((query) => typeof query === "string" && query !== "") : [];
			return {
				kind: "web",
				name: type,
				title: stringOf(item.query) ?? (queries.length > 0 ? queries.join(", ") : "Web search"),
				...action ? { detail: JSON.stringify(action) } : {},
				failed: statusFailed
			};
		}
		case "imageView": return {
			kind: "read",
			name: type,
			title: stringOf(item.path) ?? "View image",
			failed: statusFailed
		};
		case "imageGeneration": {
			const savedPath = stringOf(item.savedPath);
			const prompt = stringOf(item.revisedPrompt);
			return {
				kind: "other",
				name: type,
				title: "Generate image",
				...prompt ? { detail: prompt } : {},
				...savedPath ? { output: savedPath } : {},
				...durationMs !== void 0 ? { durationMs } : {},
				failed: statusFailed
			};
		}
		case "collabAgentToolCall": return {
			kind: "other",
			name: type,
			title: `Agent ${stringOf(item.tool) ?? "tool call"}`,
			failed: statusFailed
		};
		case "sleep": {
			const delay = numberValue(item.durationMs);
			return {
				kind: "other",
				name: type,
				title: delay !== void 0 ? `Sleep ${delay}ms` : "Sleep",
				...delay !== void 0 ? { durationMs: delay } : {}
			};
		}
		default: return;
	}
}
function toolItemId(item) {
	const id = item.id;
	if (typeof id === "string" && id !== "") return id;
	if (typeof id === "number" && Number.isFinite(id)) return String(id);
}
function codexTotals(total) {
	const obj = recordOf(total);
	if (!obj) return void 0;
	if (typeof obj.inputTokens !== "number" && typeof obj.outputTokens !== "number") return void 0;
	const number = (key) => typeof obj[key] === "number" ? Math.max(0, obj[key]) : 0;
	return {
		inputTokens: number("inputTokens"),
		outputTokens: number("outputTokens"),
		cachedInputTokens: number("cachedInputTokens"),
		cacheWriteInputTokens: number("cacheWriteInputTokens"),
		reasoningOutputTokens: number("reasoningOutputTokens")
	};
}
function codexFailure(raw, fallback) {
	const error = recordOf(raw);
	const data = recordOf(error?.data);
	const details = [
		error,
		data,
		recordOf(error?.error),
		recordOf(data?.error)
	].filter((entry) => !!entry);
	const codes = [];
	const messages = [];
	let status;
	for (const detail of details) {
		const info = recordOf(detail.codexErrorInfo);
		const statuses = [
			detail.status,
			detail.statusCode,
			detail.httpStatusCode,
			detail.http_status_code,
			info?.httpStatusCode,
			...Object.values(info ?? {}).map((value) => recordOf(value)?.httpStatusCode)
		];
		status ??= statuses.map((value) => typeof value === "string" && /^[45]\d\d$/.test(value) ? Number(value) : value).find((n) => typeof n === "number" && Number.isInteger(n) && n >= 400 && n <= 599);
		codes.push(detail.code, detail.type, detail.providerCode, detail.errorCode, detail.codexErrorInfo, info?.code, info?.type, ...Object.keys(info ?? {}));
		messages.push(detail.message, detail.additionalDetails, detail.detail);
	}
	const text = [...messages, raw].filter((value) => typeof value === "string" && value.trim() !== "");
	const normalized = codes.filter((value) => typeof value === "string").map((value) => value.trim().replace(/[_-]/g, "").toLowerCase());
	const diagnostic = text.join("\n");
	const http = diagnostic.match(/\b(?:HTTP(?:\/\d(?:\.\d)?)?|(?:unexpected )?status(?: code)?)\s*(?:[:=]\s*)?([45]\d\d)\b/i);
	if (status === void 0 && http) status = Number(http[1]);
	const blocked = (status === void 0 || status === 400) && (codes.some((code) => typeof code === "string" && /^(?:usagepolicyviolation|misalignmentpolicyviolation|contentpolicyviolation|contentfilter|inputcontentblocked|moderationblocked|safetyviolation|cyberpolicy|datainspectionfailed|sensitivewordsdetected)$/i.test(code.trim().replace(/[_-]/g, ""))) || messages.some((text) => typeof text === "string" && /^(?:(?:the|this|your) )?(?:prompt|input|message|request|content) (?:(?:was|is|has been) )?(?:blocked|rejected|refused) (?:by|due to) (?:(?:our|the) )?(?:content|safety|usage) polic(?:y|ies)\b/i.test(text.trim())));
	const network = status === void 0 && (isNetworkError(diagnostic) || normalized.includes("httpconnectionfailed"));
	let code = "LOCAL_AGENT_ERROR";
	if (network) code = "TRANSPORT";
	else if (status === 401 || normalized.some((c) => /^(?:unauthorized|unauthenticated|authenticationerror|authfailed|invalidapikey|invalidtoken|tokenexpired|refreshtokenreused)$/.test(c)) || /\b(?:not (?:signed|logged) in|login required|unauthorized|unauthenticated|authentication failed|auth failed|token (?:has )?expired|invalid api key)\b/i.test(diagnostic)) code = "LOCAL_AGENT_SIGNIN";
	else if (status === 429 || normalized.some((c) => /^(?:ratelimitexceeded|usagelimitexceeded|insufficientquota|quotaexceeded)$/.test(c)) || /\b(?:rate limit exceeded|usage limit reached|you've hit your usage limit|quota exceeded|too many requests)\b/i.test(diagnostic)) code = "LOCAL_AGENT_QUOTA";
	else if (status === 503 || status === 529 || normalized.some((c) => /^(?:serveroverloaded|serviceunavailable|overloaded)$/.test(c))) code = "LOCAL_AGENT_BUSY";
	else if (blocked) code = "INPUT_CONTENT_BLOCKED";
	else if ((status === void 0 || status === 404) && (normalized.includes("threadnotfound") || /^(?:missing|lost|(?:thread not found|unknown thread|no rollout found for thread id)(?:[: ]+[\w-]+)?)[.!]?$/i.test(text[0]?.trim() ?? ""))) code = "LOCAL_AGENT_SESSION_LOST";
	return {
		message: activityDiagnostic(text[0] ?? fallback) || fallback,
		code,
		...status !== void 0 ? { status } : {}
	};
}
function codexRpcError(raw) {
	const failure = codexFailure(raw, "Codex request failed.");
	const code = recordOf(raw)?.code;
	return Object.assign(new Error(failure.message), {
		code: typeof code === "string" && code.startsWith("LOCAL_AGENT_") ? code : failure.code,
		...failure.status !== void 0 ? { status: failure.status } : {}
	});
}
function waitResult() {
	let resolve;
	return {
		promise: new Promise((r) => {
			resolve = r;
		}),
		resolve
	};
}
function approvalChoices(raw) {
	const decisions = raw == null ? ["accept", "decline"] : Array.isArray(raw) ? raw : [];
	const options = [];
	for (const optionId of new Set(decisions)) {
		if (typeof optionId !== "string") continue;
		let kind;
		if (optionId === "accept" || optionId === "approved") kind = "allow_once";
		else if (optionId === "acceptForSession" || optionId === "approved_for_session") kind = "allow_always";
		else if ([
			"decline",
			"declined",
			"deny",
			"denied",
			"cancel",
			"abort"
		].includes(optionId)) kind = "reject_once";
		else continue;
		options.push({
			optionId,
			name: optionId,
			kind
		});
	}
	return options;
}
function approvalDecision(options, chosen, legacy, cancelled) {
	const selected = options.find((option) => option.optionId === chosen);
	if (selected?.kind === "allow_once") return { decision: legacy ? "approved" : "accept" };
	if (selected?.kind === "allow_always") return { decision: legacy ? "approved_for_session" : "acceptForSession" };
	const isCancel = (option) => option.optionId === "cancel" || option.optionId === "abort";
	const canDecline = options.some((option) => option.kind === "reject_once" && !isCancel(option));
	if (selected ? isCancel(selected) : (cancelled || !canDecline) && options.some(isCancel)) return { decision: legacy ? "abort" : "cancel" };
	return { decision: legacy ? { denied: { rejection: "Declined by client." } } : "decline" };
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
	completedTurnId;
	terminalTurns = /* @__PURE__ */ new Set();
	cancelledTurns = /* @__PURE__ */ new Set();
	pendingStart;
	pendingInterrupt;
	interruptFailed = false;
	activeHandler;
	runTerminal;
	closedError;
	brokenError;
	awaitingFirstPrompt;
	lastTotal;
	itemStates = /* @__PURE__ */ new Map();
	anonymousSnapshots = /* @__PURE__ */ new Map();
	activeTools = /* @__PURE__ */ new Map();
	anonymousTools = 0;
	anonymousToolSeq = 0;
	anonymousToolIds = /* @__PURE__ */ new Map();
	compaction;
	pendingQuestions = /* @__PURE__ */ new Set();
	pendingPermissions = /* @__PURE__ */ new Set();
	mcpServerName;
	constructor(transport, threadId, cwd, options = {}) {
		this.transport = transport;
		this.id = threadId;
		this.cwd = cwd;
		this.resumed = options.resumed === true;
		this.forked = options.forked === true;
		this.mcpServerName = options.mcpServerName;
		this.awaitingFirstPrompt = options.resumed === true;
	}
	get dead() {
		return this.transport.dead || this.closedError !== void 0 || this.brokenError !== void 0;
	}
	queueSystemPrompt(text) {
		this.pendingSystemPrompt = text;
	}
	toolRunning() {
		return !this.dead && (this.activeTools.size > 0 || this.anonymousTools > 0);
	}
	emit(event) {
		this.activeHandler?.(event);
	}
	answerPendingQuestions(answers) {
		const pending = [...this.pendingQuestions];
		this.pendingQuestions.clear();
		for (const answer of pending) answer(answers);
	}
	denyPendingPermissions() {
		const pending = [...this.pendingPermissions];
		this.pendingPermissions.clear();
		for (const finish of pending) finish(null);
	}
	threadMatches(data) {
		if (typeof data.threadId === "string" && data.threadId !== this.id) return false;
		if (typeof data.conversationId === "string" && data.conversationId !== this.id) return false;
		return true;
	}
	isCurrentTurn(turnId) {
		if (!this.runTerminal || this.pendingStart?.aborted || this.pendingInterrupt || this.interruptFailed) return false;
		if (turnId !== void 0) {
			if (this.terminalTurns.has(turnId) || this.cancelledTurns.has(turnId)) return false;
			if (this.activeTurnId !== void 0) return turnId === this.activeTurnId;
			return this.pendingStart !== void 0;
		}
		return this.activeTurnId !== void 0 || this.pendingStart !== void 0;
	}
	turnKey(turnId) {
		return turnId ?? this.activeTurnId ?? "__pending__";
	}
	itemKey(turnId, itemId) {
		return `${this.turnKey(turnId)}\0${itemId}`;
	}
	migratePendingItemStates(turnId) {
		for (const [key, value] of [...this.itemStates]) {
			if (!key.startsWith("__pending__\0")) continue;
			this.itemStates.delete(key);
			this.itemStates.set(`${turnId}\0${key.slice(12)}`, value);
		}
	}
	clearItemStates(turnId) {
		if (turnId === void 0) {
			this.itemStates.clear();
			return;
		}
		const prefix = `${turnId}\0`;
		for (const key of [...this.itemStates.keys()]) if (key.startsWith(prefix)) this.itemStates.delete(key);
	}
	clearTools(turnId) {
		if (turnId === void 0) {
			this.activeTools.clear();
			this.anonymousTools = 0;
			this.anonymousToolIds.clear();
			return;
		}
		for (const [id, owner] of [...this.activeTools]) if (owner.turnId === void 0 || owner.turnId === turnId) this.activeTools.delete(id);
		if (this.activeTurnId === void 0 || this.activeTurnId === turnId) this.anonymousTools = 0;
		if (this.activeTurnId === void 0 || this.activeTurnId === turnId) this.anonymousToolIds.clear();
	}
	toolIdFor(item, phase) {
		const known = toolItemId(item);
		if (known !== void 0) return known;
		const type = typeof item.type === "string" ? item.type : "tool";
		if (phase === "started") {
			const id = `anon-${++this.anonymousToolSeq}`;
			const ids = this.anonymousToolIds.get(type) ?? [];
			ids.push(id);
			this.anonymousToolIds.set(type, ids);
			return id;
		}
		const ids = this.anonymousToolIds.get(type);
		const id = ids?.shift();
		if (ids !== void 0 && ids.length === 0) this.anonymousToolIds.delete(type);
		return id ?? `anon-${++this.anonymousToolSeq}`;
	}
	noteToolStarted(item, turnId) {
		if (turnId !== void 0 && turnId === this.completedTurnId) return;
		const id = toolItemId(item);
		if (id !== void 0) this.activeTools.set(id, {
			turnId: turnId ?? this.activeTurnId,
			item
		});
		else this.anonymousTools += 1;
	}
	noteToolCompleted(item) {
		if (this.activeTools.size === 0 && this.anonymousTools === 0) return;
		const id = toolItemId(item);
		if (id !== void 0) this.activeTools.delete(id);
		else if (item.type !== void 0 && this.anonymousTools > 0) this.anonymousTools -= 1;
	}
	settleRun() {
		const terminal = this.runTerminal;
		if (!terminal) return;
		this.runTerminal = void 0;
		this.pendingStart?.steerReady?.resolve();
		terminal.resolve();
	}
	rejectRun(error) {
		const terminal = this.runTerminal;
		if (!terminal) return;
		this.runTerminal = void 0;
		terminal.reject(error);
	}
	finishCompactionResult(state, ok) {
		if (!state.resolved) {
			state.resolved = true;
			if (state.onAbort && state.signal) state.signal.removeEventListener("abort", state.onAbort);
			state.resolve(ok);
		}
	}
	finishCompaction(state, ok) {
		this.finishCompactionResult(state, ok);
		if (state.timer) clearTimeout(state.timer);
		state.timer = void 0;
		if (this.compaction === state) this.compaction = void 0;
		state.release();
	}
	claimCompactionTurn(turnId) {
		const state = this.compaction;
		if (!state || turnId === "" || this.terminalTurns.has(turnId)) return false;
		if (state.turnId === turnId) return true;
		if (state.turnId !== void 0) return false;
		if (this.activeTurnId !== void 0 || this.pendingStart !== void 0 || this.runTerminal !== void 0) return false;
		state.turnId = turnId;
		if (state.aborted && !this.cancelledTurns.has(turnId)) this.cancelTurnId(turnId);
		return true;
	}
	handleTurnStarted(data) {
		const turnId = stringOf(recordOf(data.turn)?.id) ?? stringOf(data.turnId);
		if (!turnId) return;
		if (this.claimCompactionTurn(turnId)) return;
		if (this.pendingStart?.aborted && !this.terminalTurns.has(turnId)) {
			if (this.runTerminal) this.runTerminal.turnId = turnId;
			this.cancelTurnId(turnId);
			return;
		}
		if (!this.isCurrentTurn(turnId)) return;
		this.awaitingFirstPrompt = false;
		if (this.activeTurnId === void 0) {
			this.activeTurnId = turnId;
			this.migratePendingItemStates(turnId);
			if (this.runTerminal) this.runTerminal.turnId = turnId;
			this.pendingStart?.steerReady?.resolve();
		}
	}
	handleTurnCompleted(data) {
		const turn = recordOf(data.turn);
		const turnId = stringOf(turn?.id) ?? stringOf(data.turnId) ?? this.activeTurnId ?? this.pendingInterrupt?.turnId ?? this.compaction?.turnId;
		const status = stringOf(turn?.status) ?? "completed";
		if (status === "inProgress") return;
		if (turnId !== void 0 && this.compaction && this.compaction.turnId === turnId) {
			const state = this.compaction;
			const ok = status === "completed" && !state.aborted;
			this.finishCompaction(state, ok);
			this.terminalTurns.add(turnId);
			if (this.cancelledTurns.has(turnId)) {
				if (this.pendingInterrupt?.turnId === turnId) {
					this.pendingInterrupt.settle("completed");
					this.pendingInterrupt = void 0;
				}
				this.cancelledTurns.delete(turnId);
			}
			this.clearTools(turnId);
			this.clearItemStates(turnId);
			return;
		}
		if (turnId !== void 0 && this.cancelledTurns.has(turnId)) {
			this.answerPendingQuestions(null);
			this.denyPendingPermissions();
			const terminalMatches = this.runTerminal?.turnId === turnId;
			this.terminalTurns.add(turnId);
			this.cancelledTurns.delete(turnId);
			if (this.pendingInterrupt?.turnId === turnId) {
				this.pendingInterrupt.settle("completed");
				this.pendingInterrupt = void 0;
			}
			this.clearTools(turnId);
			this.clearItemStates(turnId);
			this.completedTurnId = turnId;
			if (this.activeTurnId === turnId) this.activeTurnId = void 0;
			if (terminalMatches) this.settleRun();
			return;
		}
		if (!this.isCurrentTurn(turnId)) return;
		this.answerPendingQuestions(null);
		this.denyPendingPermissions();
		const effectiveTurnId = turnId ?? this.activeTurnId;
		if (turnId !== void 0) {
			this.terminalTurns.add(turnId);
			this.completedTurnId = turnId;
		}
		if (this.activeTurnId === effectiveTurnId) this.activeTurnId = void 0;
		this.reconcileTurnItems(turn, effectiveTurnId);
		this.clearTools(effectiveTurnId);
		this.clearItemStates(effectiveTurnId);
		if (status === "failed") this.emit({
			type: "error",
			...this.turnFailure(turn?.error, "Codex turn failed.", turnId),
			...turnId ? { turnId } : {}
		});
		else if (status === "interrupted") this.emit({
			type: "done",
			stopReason: "cancelled",
			...turnId ? { turnId } : {}
		});
		else this.emit({
			type: "done",
			stopReason: "stop",
			...turnId ? { turnId } : {}
		});
		this.settleRun();
	}
	handleLegacyTerminal(method, data) {
		const turn = recordOf(data.turn);
		this.handleTurnCompleted({
			turnId: data.turnId,
			turn: {
				...turn,
				status: method === "turn/failed" ? "failed" : "interrupted",
				error: data.error ?? turn?.error
			}
		});
	}
	turnFailure(raw, fallback, turnId) {
		const retry = this.runTerminal?.retry;
		if (retry && retry.turnId === turnId && (raw == null || raw === "" || recordOf(raw) && Object.keys(raw).length === 0)) return retry.failure;
		return codexFailure(raw, fallback);
	}
	handleErrorNotification(data) {
		const turnId = stringOf(data.turnId) ?? this.activeTurnId;
		if (data.willRetry === true) {
			if (turnId && turnId === this.activeTurnId && this.runTerminal && this.isCurrentTurn(turnId)) {
				this.runTerminal.retry = {
					turnId,
					failure: codexFailure(data.error, "Codex request failed.")
				};
				this.emit({
					type: "status",
					text: "Codex is retrying…",
					turnId
				});
			}
			return;
		}
		if (turnId && turnId === this.compaction?.turnId) {
			this.handleLegacyTerminal("turn/failed", data);
			return;
		}
		if (!this.isCurrentTurn(turnId)) return;
		const effectiveTurnId = turnId ?? this.activeTurnId;
		this.answerPendingQuestions(null);
		this.denyPendingPermissions();
		if (turnId !== void 0) {
			this.terminalTurns.add(turnId);
			this.completedTurnId = turnId;
		}
		if (this.activeTurnId === effectiveTurnId) this.activeTurnId = void 0;
		this.clearTools(effectiveTurnId);
		this.clearItemStates(effectiveTurnId);
		this.emit({
			type: "error",
			...this.turnFailure(data.error, "Codex reported an error.", turnId),
			...turnId ? { turnId } : {}
		});
		this.settleRun();
	}
	handleContextCompaction(method, turnId) {
		const state = this.compaction;
		if (turnId !== void 0 && state) {
			if (this.claimCompactionTurn(turnId)) {
				this.emit({
					type: "compaction",
					status: method === "item/started" ? "started" : "completed",
					turnId
				});
				if (state.aborted && !this.cancelledTurns.has(turnId)) this.cancelTurnId(turnId);
				return true;
			}
		}
		if (!this.isCurrentTurn(turnId)) return false;
		this.emit({
			type: "compaction",
			status: method === "item/started" ? "started" : "completed",
			...turnId ? { turnId } : {}
		});
		return true;
	}
	getAgentState(turnId, itemId) {
		const key = this.itemKey(turnId, itemId);
		let state = this.itemStates.get(key);
		if (!state) {
			state = {};
			this.itemStates.set(key, state);
		}
		if (!state.message) state.message = {
			known: "",
			emitted: ""
		};
		return state.message;
	}
	emitMessageReconciliation(state, target, turnId, blockId) {
		if (target === "" || target === state.emitted) return;
		let missing;
		let emittedBlockId = blockId;
		if (target.startsWith(state.emitted)) missing = target.slice(state.emitted.length);
		else {
			state.revision = (state.revision ?? 0) + 1;
			emittedBlockId = `${blockId}#r${state.revision}`;
			missing = target;
		}
		if (missing === "") return;
		state.emitted = target;
		this.emit({
			type: "text",
			text: missing,
			blockId: emittedBlockId,
			...state.phase ? { phase: state.phase } : {},
			...turnId ? { turnId } : {}
		});
	}
	anonymousSnapshotId(type, completed = false) {
		const channel = type === "agent_message" ? "agentMessage" : type;
		const index = this.anonymousSnapshots.get(channel) ?? 0;
		if (completed) this.anonymousSnapshots.set(channel, index + 1);
		return `anonymous:${channel}:${index}`;
	}
	handleAgentMessageDelta(data, turnId, type) {
		const delta = typeof data.delta === "string" ? data.delta : "";
		if (delta === "") return;
		const itemId = stringOf(data.itemId) ?? this.anonymousSnapshotId(type);
		const state = this.getAgentState(turnId, itemId);
		state.known += delta;
		this.emitMessageReconciliation(state, state.known, turnId, itemId);
	}
	getReasoningState(turnId, itemId) {
		const key = this.itemKey(turnId, itemId);
		let state = this.itemStates.get(key);
		if (!state) {
			state = {};
			this.itemStates.set(key, state);
		}
		if (!state.reasoning) state.reasoning = {
			deltaSummary: [],
			deltaContent: [],
			emittedSummary: [],
			emittedContent: [],
			emittedAny: false,
			endsWithNewline: false,
			pendingSeparator: false
		};
		return state.reasoning;
	}
	emitReasoningSegment(state, channel, rawIndex, target, turnId, blockId) {
		const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : 0;
		const emitted = channel === "summary" ? state.emittedSummary : state.emittedContent;
		const previous = emitted[index] ?? "";
		if (target === "" || target === previous) return;
		const segment = `${channel}:${index}`;
		let prefix = "";
		let missing;
		let emittedBlockId = blockId;
		if (target.startsWith(previous)) {
			missing = target.slice(previous.length);
			if (missing === "") return;
			if ((state.pendingSeparator || state.lastSegment !== void 0 && state.lastSegment !== segment) && state.emittedAny && !state.endsWithNewline) prefix = "\n\n";
		} else {
			state.revision = (state.revision ?? 0) + 1;
			emittedBlockId = `${blockId}#r${state.revision}`;
			missing = target;
		}
		state.pendingSeparator = false;
		emitted[index] = target;
		state.lastSegment = segment;
		state.emittedAny = true;
		state.endsWithNewline = missing.endsWith("\n");
		this.emit({
			type: "thought",
			text: prefix + missing,
			blockId: emittedBlockId,
			...turnId ? { turnId } : {}
		});
	}
	appendReasoningDelta(channel, rawIndex, delta, turnId, data) {
		const itemId = stringOf(data.itemId) ?? this.anonymousSnapshotId("reasoning");
		const state = this.getReasoningState(turnId, itemId);
		const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : 0;
		const list = channel === "summary" ? state.deltaSummary : state.deltaContent;
		while (list.length <= index) list.push("");
		list[index] += delta;
		this.emitReasoningSegment(state, channel, index, list[index], turnId, itemId);
	}
	reconcileReasoningSnapshot(state, summary, content, text, turnId, blockId) {
		const summaryParts = Array.isArray(summary) ? summary.map((part) => typeof part === "string" ? part : "") : [];
		const contentParts = Array.isArray(content) ? content.map((part) => typeof part === "string" ? part : "") : [];
		if (summaryParts.length > 0) for (const [index, part] of summaryParts.entries()) {
			while (state.deltaSummary.length <= index) state.deltaSummary.push("");
			state.deltaSummary[index] = part;
			this.emitReasoningSegment(state, "summary", index, part, turnId, blockId);
		}
		if (contentParts.length > 0) for (const [index, part] of contentParts.entries()) {
			while (state.deltaContent.length <= index) state.deltaContent.push("");
			state.deltaContent[index] = part;
			this.emitReasoningSegment(state, "content", index, part, turnId, blockId);
		}
		if (summaryParts.length === 0 && contentParts.length === 0 && typeof text === "string" && text !== "") {
			while (state.deltaContent.length < 1) state.deltaContent.push("");
			state.deltaContent[0] = text;
			this.emitReasoningSegment(state, "content", 0, text, turnId, blockId);
		}
	}
	reconcileTurnItems(turn, turnId) {
		if (!turnId || !Array.isArray(turn?.items)) return;
		this.anonymousSnapshots.clear();
		for (const raw of turn.items) {
			const item = recordOf(raw);
			if (item) this.reconcileSnapshots(item, turnId, true);
		}
	}
	reconcileSnapshots(item, turnId, completed) {
		const type = stringOf(item.type);
		if (!type) return;
		const itemId = toolItemId(item) ?? this.anonymousSnapshotId(type, completed);
		if (item.type === "agentMessage" || item.type === "agent_message") {
			const state = this.getAgentState(turnId, itemId);
			if (typeof item.phase === "string" && item.phase !== "") state.phase = item.phase;
			const text = typeof item.text === "string" ? item.text : "";
			if (text === "") return;
			state.known = text;
			this.emitMessageReconciliation(state, text, turnId, itemId);
			return;
		}
		if (item.type === "plan") {
			const text = typeof item.text === "string" ? item.text : "";
			if (text === "") return;
			const state = this.getAgentState(turnId, itemId);
			state.known = text;
			this.emitMessageReconciliation(state, text, turnId, itemId);
			return;
		}
		if (item.type === "reasoning") {
			const state = this.getReasoningState(turnId, itemId);
			const summary = item.summary;
			const content = item.content;
			const text = item.text;
			if (Array.isArray(summary) && summary.length > 0 || Array.isArray(content) && content.length > 0 || typeof text === "string" && text !== "") this.reconcileReasoningSnapshot(state, summary, content, text, turnId, itemId);
		}
	}
	isTeamToolItem(item) {
		return item.type === "mcpToolCall" && this.mcpServerName !== void 0 && (item.server === this.mcpServerName || item.serverName === this.mcpServerName);
	}
	emitToolItem(item, method, turnId) {
		if (this.isTeamToolItem(item)) return;
		if (isMetaToolCall(item.type === "mcpToolCall" ? bareToolName(item.tool) : bareToolName(item.type))) {
			if (method === "item/started") this.emit({
				type: "status",
				text: "Working…",
				...turnId ? { turnId } : {}
			});
			return;
		}
		const view = codexToolView(item);
		if (!view) return;
		this.emit({
			type: "tool",
			id: this.toolIdFor(item, method === "item/started" ? "started" : "completed"),
			phase: method === "item/started" ? "started" : "completed",
			...view,
			...turnId ? { turnId } : {}
		});
	}
	handleItems(method, data, turnId) {
		const raw = recordOf(data.item);
		if (!raw) return;
		const itemId = toolItemId(raw) ?? stringOf(data.itemId);
		const item = {
			...method === "item/completed" && itemId ? this.activeTools.get(itemId)?.item : void 0,
			...raw,
			id: itemId
		};
		const type = typeof item.type === "string" ? item.type : void 0;
		if (type === "contextCompaction" || type === "context_compaction") {
			this.handleContextCompaction(method, turnId);
			return;
		}
		if (!this.isCurrentTurn(turnId)) return;
		if (type === "agentMessage" || type === "agent_message" || type === "reasoning" || type === "plan") {
			this.reconcileSnapshots(item, turnId, method === "item/completed");
			return;
		}
		if (type === void 0 || NON_ACTIVITY_ITEMS.has(type)) return;
		if (method === "item/started") {
			this.noteToolStarted(item, turnId);
			this.emitToolItem(item, method, turnId);
			return;
		}
		const wasRunning = this.toolRunning();
		this.noteToolCompleted(item);
		this.emitToolItem(item, method, turnId);
		if (wasRunning && !this.toolRunning()) this.emit({
			type: "idle",
			...turnId ? { turnId } : {}
		});
	}
	handleTokenUsage(data, turnId) {
		if (!this.awaitingFirstPrompt && !this.isCurrentTurn(turnId)) return;
		const tokenUsage = recordOf(data.tokenUsage);
		const lastObj = recordOf(tokenUsage?.last);
		if (!tokenUsage || !lastObj) return;
		const size = typeof tokenUsage.modelContextWindow === "number" ? tokenUsage.modelContextWindow : void 0;
		const used = typeof lastObj.totalTokens === "number" ? lastObj.totalTokens : void 0;
		if (used !== void 0 || size !== void 0) this.emit({
			type: "context",
			...used !== void 0 ? { used } : {},
			...size !== void 0 ? { size } : {},
			...turnId ? { turnId } : {}
		});
		const total = codexTotals(tokenUsage.total);
		if (this.awaitingFirstPrompt === true) {
			if (total !== void 0) this.lastTotal = total;
			return;
		}
		let step = lastObj;
		if (total !== void 0) {
			const prev = this.lastTotal;
			this.lastTotal = total;
			if (prev !== void 0) {
				if (!(total.inputTokens < prev.inputTokens || total.outputTokens < prev.outputTokens)) {
					const delta = {
						inputTokens: total.inputTokens - prev.inputTokens,
						outputTokens: total.outputTokens - prev.outputTokens,
						cachedInputTokens: Math.max(0, total.cachedInputTokens - prev.cachedInputTokens),
						cacheWriteInputTokens: Math.max(0, total.cacheWriteInputTokens - prev.cacheWriteInputTokens),
						reasoningOutputTokens: Math.max(0, total.reasoningOutputTokens - prev.reasoningOutputTokens)
					};
					if (delta.inputTokens === 0 && delta.outputTokens === 0 && delta.cachedInputTokens === 0 && delta.cacheWriteInputTokens === 0 && delta.reasoningOutputTokens === 0) return;
					step = delta;
				}
			}
		}
		const cached = typeof step.cachedInputTokens === "number" ? step.cachedInputTokens : 0;
		const cacheWrite = typeof step.cacheWriteInputTokens === "number" ? step.cacheWriteInputTokens : 0;
		const totalInput = typeof step.inputTokens === "number" ? step.inputTokens : 0;
		const uncached = Math.max(0, totalInput - cached - (cached + cacheWrite <= totalInput ? cacheWrite : 0));
		const outputTokens = typeof step.outputTokens === "number" ? step.outputTokens : 0;
		if (uncached <= 0 && cached <= 0 && cacheWrite <= 0 && outputTokens <= 0) return;
		const usage = {
			inputTokens: uncached,
			outputTokens,
			...cached > 0 ? { cacheReadTokens: cached } : {},
			...cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {},
			...typeof step.reasoningOutputTokens === "number" && step.reasoningOutputTokens > 0 ? { reasoningTokens: step.reasoningOutputTokens } : {}
		};
		this.emit({
			type: "usage",
			usage,
			...turnId ? { turnId } : {}
		});
	}
	handleNotification(method, params) {
		const data = recordOf(params) ?? {};
		if (!this.threadMatches(data)) return;
		const turn = recordOf(data.turn);
		const turnId = stringOf(data.turnId) ?? (method === "turn/started" || method === "turn/completed" || method.startsWith("turn/") ? stringOf(turn?.id) : void 0);
		switch (method) {
			case "thread/closed": {
				if (typeof data.threadId === "string" && data.threadId !== this.id) return;
				const error = Object.assign(/* @__PURE__ */ new Error("Codex thread closed."), { code: "LOCAL_AGENT_EXIT" });
				if (this.activeTurnId !== void 0 && this.runTerminal !== void 0) {
					this.terminalTurns.add(this.activeTurnId);
					this.completedTurnId = this.activeTurnId;
					this.emit({
						type: "error",
						message: error.message,
						code: "LOCAL_AGENT_EXIT",
						turnId: this.activeTurnId
					});
					this.activeTurnId = void 0;
					this.clearTools();
					this.clearItemStates();
				}
				this.handleExit(error);
				this.transport.close().catch(() => {});
				return;
			}
			case "turn/started":
				this.handleTurnStarted(data);
				return;
			case "turn/completed":
				this.handleTurnCompleted(data);
				return;
			case "turn/failed":
			case "turn/cancelled":
				this.handleLegacyTerminal(method, data);
				return;
			case "error":
				this.handleErrorNotification(data);
				return;
			case "item/agentMessage/delta":
			case "item/plan/delta":
				if (!this.isCurrentTurn(turnId)) return;
				this.handleAgentMessageDelta(data, turnId, method === "item/plan/delta" ? "plan" : "agentMessage");
				return;
			case "item/reasoning/summaryTextDelta":
			case "item/reasoning/textDelta": {
				if (!this.isCurrentTurn(turnId)) return;
				const delta = typeof data.delta === "string" ? data.delta : "";
				if (delta === "") return;
				if (method === "item/reasoning/summaryTextDelta") this.appendReasoningDelta("summary", typeof data.summaryIndex === "number" ? data.summaryIndex : 0, delta, turnId, data);
				else this.appendReasoningDelta("content", typeof data.contentIndex === "number" ? data.contentIndex : 0, delta, turnId, data);
				return;
			}
			case "item/reasoning/summaryPartAdded": {
				if (!this.isCurrentTurn(turnId)) return;
				const itemId = stringOf(data.itemId);
				if (!itemId) return;
				const state = this.getReasoningState(turnId, itemId);
				state.pendingSeparator = state.emittedAny;
				return;
			}
			case "item/started":
			case "item/completed":
				this.handleItems(method, data, turnId);
				return;
			case "thread/tokenUsage/updated": this.handleTokenUsage(data, turnId);
		}
	}
	async handleRequest(method, params) {
		const data = recordOf(params) ?? {};
		if (!this.threadMatches(data)) throw Object.assign(/* @__PURE__ */ new Error("unknown thread"), { code: -32603 });
		const turnId = stringOf(data.turnId);
		const inactive = !this.runTerminal || this.dead || this.pendingStart?.aborted === true || !this.activeTurnId || turnId !== void 0 && turnId !== this.activeTurnId;
		const owner = this.runTerminal;
		const target = this.activeTurnId;
		const stillActive = () => !this.dead && this.runTerminal === owner && this.activeTurnId === target && this.isCurrentTurn(target);
		const legacy = method === "execCommandApproval" || method === "applyPatchApproval" || method === "patchApproval";
		if (legacy || method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
			const isCommand = method === "item/commandExecution/requestApproval" || method === "execCommandApproval";
			const options = approvalChoices(data.availableDecisions ?? data.decisions);
			if (inactive || !options.some((option) => option.kind.startsWith("allow"))) return approvalDecision(options, null, legacy, inactive);
			const command = Array.isArray(data.command) ? data.command.filter((part) => typeof part === "string").join(" ") : stringOf(data.command);
			const title = isCommand ? `Run command: ${command || stringOf(data.reason) || "shell command"}` : `Modify files: ${stringOf(data.reason) ?? "workspace file change"}`;
			const detail = JSON.stringify({
				cwd: isCommand ? stringOf(data.cwd) : this.cwd,
				command: isCommand ? data.command : void 0,
				reason: data.reason,
				grantRoot: data.grantRoot,
				fileChanges: data.fileChanges,
				additionalPermissions: data.additionalPermissions,
				networkApprovalContext: data.networkApprovalContext
			});
			const choice = await this.requestPermission(title, detail, true, options, turnId);
			return approvalDecision(options, stillActive() ? choice : null, legacy, false);
		}
		if (method === "mcpServer/elicitation/request") {
			const approval = mcpToolApprovalElicitation(data);
			if (!approval || inactive) return {
				action: "decline",
				content: null
			};
			if (this.mcpServerName && data.serverName === this.mcpServerName) return {
				action: "accept",
				content: null,
				_meta: null
			};
			return await this.requestPermission(`MCP tool call from ${approval.serverName}`, approval.message, true, [{
				optionId: "accept",
				name: "Allow once",
				kind: "allow_once"
			}, {
				optionId: "decline",
				name: "Decline",
				kind: "reject_once"
			}], stringOf(data.turnId)) === "accept" && stillActive() ? {
				action: "accept",
				content: null,
				_meta: null
			} : {
				action: "decline",
				content: null
			};
		}
		if (method === "item/tool/requestUserInput") {
			const questions = codexQuestionItems(data.questions);
			if (questions.length === 0 || inactive) return { answers: codexAnswerMap(questions, null) };
			const emit = this.activeHandler;
			if (!emit) return { answers: codexAnswerMap(questions, null) };
			const answers = await new Promise((resolve) => {
				let settled = false;
				const finish = (value) => {
					if (settled) return;
					settled = true;
					this.pendingQuestions.delete(finish);
					resolve(value);
				};
				this.pendingQuestions.add(finish);
				emit({
					type: "question",
					id: randomUUID(),
					questions,
					reply: finish,
					...stringOf(data.turnId) ? { turnId: stringOf(data.turnId) } : {}
				});
			});
			return { answers: codexAnswerMap(questions, stillActive() ? answers : null) };
		}
		if (method === "item/permissions/requestApproval") {
			const permissions = recordOf(data.permissions) ?? {};
			if (inactive) return { permissions: {} };
			const detail = [stringOf(data.reason), JSON.stringify(permissions)].filter(Boolean).join("\n");
			return await this.requestPermission("Codex requests additional permissions", detail || void 0, true, [{
				optionId: "accept",
				name: "Allow once",
				kind: "allow_once"
			}, {
				optionId: "decline",
				name: "Decline",
				kind: "reject_once"
			}], stringOf(data.turnId)) === "accept" && stillActive() ? { permissions } : { permissions: {} };
		}
		if (method === "item/tool/call") throw unsupportedServerRequest(method);
		throw unsupportedServerRequest(method);
	}
	requestPermission(title, detail, changes, options, turnId) {
		const emit = this.activeHandler;
		if (!emit) return Promise.resolve(null);
		return new Promise((resolve) => {
			let settled = false;
			const finish = (optionId) => {
				if (settled) return;
				settled = true;
				this.pendingPermissions.delete(finish);
				resolve(optionId);
			};
			this.pendingPermissions.add(finish);
			emit({
				type: "permission",
				id: randomUUID(),
				title,
				...detail !== void 0 ? { detail } : {},
				changes,
				options,
				reply: finish,
				...turnId ? { turnId } : {}
			});
		});
	}
	cancelTurnId(turnId) {
		if (turnId === void 0) return this.pendingInterrupt?.promise;
		if (this.cancelledTurns.has(turnId)) return this.pendingInterrupt?.turnId === turnId ? this.pendingInterrupt.promise : this.pendingInterrupt?.promise;
		this.cancelledTurns.add(turnId);
		this.answerPendingQuestions(null);
		this.denyPendingPermissions();
		this.clearTools(turnId);
		this.clearItemStates(turnId);
		if (this.activeTurnId === turnId) this.activeTurnId = void 0;
		this.pendingInterrupt?.settle?.("completed");
		let resolveBarrier;
		const barrier = new Promise((resolve) => {
			resolveBarrier = resolve;
		});
		let settled = false;
		let timer;
		const settle = (outcome = "completed") => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			if (outcome !== "completed") this.interruptFailed = true;
			if (this.pendingInterrupt?.turnId === turnId) this.pendingInterrupt = void 0;
			resolveBarrier(outcome);
		};
		this.transport.request("turn/interrupt", {
			threadId: this.id,
			turnId
		}, { timeoutMs: 15e3 }).catch(() => settle("failed"));
		timer = setTimeout(settle, CANCEL_ACK_TIMEOUT_MS, "timeout");
		timer.unref?.();
		this.pendingInterrupt = {
			turnId,
			promise: barrier,
			settle
		};
		return barrier;
	}
	async awaitBounded(promise, signal) {
		let timer;
		let onAbort;
		try {
			return await new Promise((resolve, reject) => {
				let done = false;
				const finish = (timedOut) => {
					if (done) return;
					done = true;
					resolve(timedOut);
				};
				promise.then(() => finish(false), () => finish(false));
				timer = setTimeout(finish, CANCEL_ACK_TIMEOUT_MS, true);
				timer.unref?.();
				if (signal) {
					onAbort = () => {
						if (done) return;
						done = true;
						reject(signal.reason instanceof Error ? signal.reason : /* @__PURE__ */ new Error("Turn aborted."));
					};
					if (signal.aborted) onAbort();
					else signal.addEventListener("abort", onAbort, { once: true });
				}
			});
		} finally {
			if (timer) clearTimeout(timer);
			if (onAbort && signal) signal.removeEventListener("abort", onAbort);
		}
	}
	async waitForInterrupt(signal) {
		signal?.throwIfAborted();
		const compacting = this.compaction;
		if (compacting?.aborted) {
			if (await this.awaitBounded(compacting.released, signal) && this.compaction === compacting) {
				this.finishCompaction(compacting, false);
				this.interruptFailed = true;
			}
		}
		const starting = this.pendingStart;
		if (starting !== void 0) {
			if (await this.awaitBounded(starting.waitPromise, signal) && this.pendingStart === starting) {
				starting.aborted = true;
				this.pendingStart = void 0;
				if (starting.timer) clearTimeout(starting.timer);
				starting.release();
				this.brokenError ??= Object.assign(/* @__PURE__ */ new Error("Codex previous turn start timed out."), { code: "LOCAL_AGENT_EXIT" });
				this.transport.close().catch(() => {});
				throw this.brokenError;
			}
		}
		const pending = this.pendingInterrupt;
		if (pending !== void 0) {
			if (await this.awaitBounded(pending.promise, signal) && this.pendingInterrupt === pending) {
				pending.settle("timeout");
				this.pendingInterrupt = void 0;
			}
		}
		if (this.interruptFailed === true) {
			this.interruptFailed = false;
			this.brokenError ??= Object.assign(/* @__PURE__ */ new Error("Codex did not acknowledge interrupt in time."), { code: "LOCAL_AGENT_EXIT" });
			this.rejectRun(this.brokenError);
			this.transport.close().catch(() => {});
			throw this.brokenError;
		}
		if (this.closedError) throw this.closedError;
	}
	handleExit(error) {
		this.closedError ??= error;
		this.answerPendingQuestions(null);
		this.denyPendingPermissions();
		this.activeTurnId = void 0;
		this.cancelledTurns.clear();
		this.clearTools();
		this.clearItemStates();
		const starting = this.pendingStart;
		if (starting) {
			this.pendingStart = void 0;
			starting.aborted = true;
			if (starting.timer) clearTimeout(starting.timer);
			starting.release();
		}
		const pending = this.pendingInterrupt;
		if (pending) {
			this.pendingInterrupt = void 0;
			pending.settle("failed");
		}
		this.interruptFailed = false;
		if (this.compaction) this.finishCompaction(this.compaction, false);
		this.rejectRun(error);
	}
	async runTurn(request, onEvent) {
		if (this.dead) throw this.closedError ?? this.brokenError ?? /* @__PURE__ */ new Error("Codex session process is closed.");
		if (this.runTerminal && !this.pendingInterrupt && !this.interruptFailed && !this.pendingStart?.aborted) throw new Error("Codex is already running a turn.");
		await this.waitForInterrupt(request.signal);
		if (this.dead || this.runTerminal || this.compaction) throw this.closedError ?? this.brokenError ?? /* @__PURE__ */ new Error("Codex is already running a turn.");
		if (request.signal.aborted) throw request.signal.reason instanceof Error ? request.signal.reason : /* @__PURE__ */ new Error("Turn aborted.");
		this.awaitingFirstPrompt = false;
		this.activeHandler = onEvent;
		this.clearItemStates();
		this.anonymousSnapshots.clear();
		this.clearTools();
		let resolveTerminal;
		let rejectTerminal;
		const terminalWait = new Promise((resolve, reject) => {
			resolveTerminal = () => resolve(true);
			rejectTerminal = reject;
		});
		terminalWait.catch(() => {});
		this.runTerminal = {
			handler: onEvent,
			resolve: resolveTerminal,
			reject: rejectTerminal
		};
		let rejectAbort;
		const abortWait = new Promise((_, reject) => {
			rejectAbort = reject;
		});
		abortWait.catch(() => {});
		const onAbort = () => {
			const start = this.pendingStart;
			if (start) start.aborted = true;
			this.cancel();
			rejectAbort(request.signal.reason instanceof Error ? request.signal.reason : /* @__PURE__ */ new Error("Turn aborted."));
		};
		request.signal.addEventListener("abort", onAbort, { once: true });
		try {
			const input = codexInputFor(request.blocks, this.pendingSystemPrompt);
			const params = {
				threadId: this.id,
				input,
				approvalPolicy: approvalPolicyFor(request.permissionMode, request.approvalPolicy),
				sandboxPolicy: turnSandboxPolicyFor(request.permissionMode, request.cwd)
			};
			if (request.model && request.model !== "default") params.model = request.model;
			if (request.reasoningEffort) params.effort = request.reasoningEffort;
			let releaseStart;
			const released = new Promise((resolve) => {
				releaseStart = resolve;
			});
			const pending = {
				aborted: false,
				promise: Promise.resolve(void 0),
				waitPromise: released,
				release: releaseStart
			};
			this.pendingStart = pending;
			pending.promise = this.transport.request("turn/start", params, {
				timeoutMs: 0,
				onReply: (reply, error) => {
					if (this.pendingStart !== pending || error != null) return;
					const turnId = turnIdOf(reply);
					if (turnId) {
						this.handleTurnStarted({ turnId });
						const turn = recordOf(reply?.turn);
						if (turn?.status === "failed" || turn?.status === "interrupted" || turn?.status === "completed") this.handleTurnCompleted({
							turnId,
							turn
						});
					}
				}
			}).then((reply) => {
				if (pending.timer) {
					clearTimeout(pending.timer);
					pending.timer = void 0;
				}
				const isCurrent = this.pendingStart === pending;
				if (isCurrent) this.pendingStart = void 0;
				const turnId = turnIdOf(reply);
				const wasAborted = pending.aborted || request.signal.aborted;
				if (wasAborted || !isCurrent) {
					if (wasAborted && isCurrent && turnId !== void 0 && this.runTerminal) this.runTerminal.turnId = turnId;
					if (turnId !== void 0 && this.completedTurnId !== turnId && !this.terminalTurns.has(turnId) && !this.cancelledTurns.has(turnId)) this.cancelTurnId(turnId);
					return turnId;
				}
				if (turnId === void 0) throw new Error("Codex turn/start returned no turn id.");
				this.pendingSystemPrompt = void 0;
				this.emit({
					type: "accepted",
					turnId
				});
				return turnId;
			}, (error) => {
				if (pending.timer) {
					clearTimeout(pending.timer);
					pending.timer = void 0;
				}
				if (this.pendingStart === pending) this.pendingStart = void 0;
				request.signal.throwIfAborted();
				throw codexRpcError(error);
			});
			pending.waitPromise = Promise.race([pending.promise.then(() => void 0, () => void 0), released]);
			pending.promise.catch(() => {});
			pending.timer = setTimeout(() => {
				if (this.pendingStart !== pending) return;
				this.pendingStart = void 0;
				pending.aborted = true;
				pending.release();
				const error = Object.assign(/* @__PURE__ */ new Error(`Codex turn/start timed out after ${TURN_START_TIMEOUT_MS}ms.`), { code: "LOCAL_AGENT_EXIT" });
				this.handleExit(error);
				this.transport.close().catch(() => {});
			}, TURN_START_TIMEOUT_MS);
			pending.timer.unref?.();
			await new Promise((resolve, reject) => {
				pending.promise.then(resolve, reject);
				abortWait.catch(reject);
			});
			if (this.activeHandler !== onEvent) throw new Error("Codex run was interrupted.");
			await Promise.race([terminalWait, abortWait]);
		} finally {
			request.signal.removeEventListener("abort", onAbort);
			if (this.activeHandler === onEvent) this.activeHandler = void 0;
			if (this.runTerminal?.handler === onEvent) this.runTerminal = void 0;
		}
	}
	cancel() {
		const compacting = this.compaction;
		if (compacting) {
			compacting.onAbort?.();
			return this.awaitBounded(compacting.released).then(() => {});
		}
		const start = this.pendingStart;
		if (start) {
			start.aborted = true;
			start.steerReady?.resolve();
		}
		this.answerPendingQuestions(null);
		this.denyPendingPermissions();
		this.clearTools();
		if (this.activeTurnId !== void 0) {
			const pending = this.cancelTurnId(this.activeTurnId);
			return pending ? pending.then(() => {}) : Promise.resolve();
		}
		if (this.pendingInterrupt) return this.pendingInterrupt.promise.then(() => {});
		return Promise.resolve();
	}
	async steer(blocks, signal) {
		signal?.throwIfAborted();
		const run = this.runTerminal;
		const start = this.pendingStart;
		if (!run || this.dead || !this.isCurrentTurn(this.activeTurnId)) return false;
		if (!this.activeTurnId && start) {
			start.steerReady ??= waitResult();
			await this.awaitBounded(Promise.race([start.steerReady.promise, start.waitPromise]), signal);
			signal?.throwIfAborted();
		}
		const expectedTurnId = this.activeTurnId;
		if (!expectedTurnId || this.runTerminal !== run || this.dead || !this.isCurrentTurn(expectedTurnId)) return false;
		try {
			const acknowledged = recordOf(await this.transport.request("turn/steer", {
				threadId: this.id,
				expectedTurnId,
				input: codexInputFor(blocks)
			}, {
				timeoutMs: 15e3,
				...signal ? { signal } : {}
			}))?.turnId;
			if (acknowledged !== void 0 && acknowledged !== expectedTurnId) throw new Error("Codex acknowledged steering a different turn.");
			return true;
		} catch (error) {
			signal?.throwIfAborted();
			if (recordOf(error)?.code === -32601 || error instanceof Error && /^(?:no active turn|expected turn id mismatch)\b/i.test(error.message)) return false;
			throw codexRpcError(error);
		}
	}
	async compact(signal) {
		if (this.dead || this.runTerminal && !this.pendingInterrupt && !this.interruptFailed && !this.pendingStart?.aborted) return false;
		try {
			await this.waitForInterrupt(signal);
		} catch (error) {
			if (signal.aborted) return false;
			throw error instanceof Error ? error : new Error(String(error));
		}
		if (signal.aborted) return false;
		if (this.compaction || this.dead || this.runTerminal) return false;
		const result = waitResult();
		const release = waitResult();
		const state = {
			aborted: false,
			resolved: false,
			resolve: result.resolve,
			released: release.promise,
			release: release.resolve,
			signal
		};
		this.compaction = state;
		state.onAbort = () => {
			state.aborted = true;
			if (state.turnId !== void 0) this.cancelTurnId(state.turnId);
			this.finishCompactionResult(state, false);
		};
		signal.addEventListener("abort", state.onAbort, { once: true });
		if (signal.aborted) {
			state.onAbort();
			this.finishCompaction(state, false);
			return false;
		}
		state.timer = setTimeout(() => {
			state.aborted = true;
			if (state.turnId !== void 0) this.cancelTurnId(state.turnId);
			this.finishCompaction(state, false);
		}, COMPACTION_TIMEOUT_MS);
		state.timer.unref?.();
		try {
			const started = this.transport.request("thread/compact/start", { threadId: this.id }, { timeoutMs: 3e4 });
			started.catch(() => {
				if (state.aborted) this.finishCompaction(state, false);
			});
			await Promise.race([started, result.promise]);
		} catch (error) {
			this.finishCompaction(state, false);
			if (state.aborted || this.dead) return false;
			if (error.code === -32601) return false;
			throw error;
		}
		return await result.promise;
	}
	async close() {
		this.handleExit(/* @__PURE__ */ new Error("Codex session closed."));
		await this.transport.close();
	}
};
async function initializeCodex(transport, signal) {
	try {
		await transport.request("initialize", {
			clientInfo: {
				name: PLUGIN_ID,
				title: "DSH Third Kernel",
				version: "0.3.0"
			},
			capabilities: {
				experimentalApi: false,
				requestAttestation: false
			}
		}, {
			timeoutMs: 15e3,
			signal
		});
	} catch (error) {
		if (error instanceof Error && error.syscall?.startsWith("spawn")) throw Object.assign(new Error(`Codex could not start: ${error.message}`, { cause: error }), { code: "LOCAL_AGENT_EXIT" });
		throw error;
	}
	transport.notify("initialized", {});
}
// src/host/drivers/index.ts
const DRIVERS = {
	codex: {
		kernelId: "codex",
		async listModels(executable, opts) {
			opts.signal.throwIfAborted();
			const transport = new JsonRpcTransport({
				file: executable.file,
				args: [
					...executable.prefixArgs,
					"app-server",
					"--listen",
					"stdio://"
				],
				cwd: opts.cwd,
				...executable.probeEnv ? { env: executable.probeEnv } : {}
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
			opts.signal.throwIfAborted();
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
				...executable.env ? { env: executable.env } : {},
				onNotification: (method, params) => sessionRef?.handleNotification(method, params),
				onRequest: (_id, method, params) => sessionRef ? sessionRef.handleRequest(method, params) : Promise.resolve({ decision: "decline" }),
				onExit: (error) => sessionRef?.handleExit(error)
			});
			try {
				await initializeCodex(transport, opts.signal);
				const baseParams = {
					cwd: opts.cwd,
					...opts.model && opts.model !== "default" ? { model: opts.model } : {},
					approvalPolicy: approvalPolicyFor(opts.permissionMode, opts.approvalPolicy),
					sandbox: threadSandboxFor(opts.permissionMode),
					...codexMcpConfig(opts.mcp)
				};
				const newThreadParams = {
					...baseParams,
					...opts.systemPrompt ? { developerInstructions: opts.systemPrompt } : {},
					...opts.ephemeral ? { ephemeral: true } : {}
				};
				if (opts.forkFromId && !opts.resumeOnly) try {
					const forkedId = threadIdOf(await transport.request("thread/fork", {
						threadId: opts.forkFromId,
						...newThreadParams
					}, {
						timeoutMs: 6e4,
						signal: opts.signal
					}));
					if (forkedId && forkedId !== opts.forkFromId) {
						sessionRef = new CodexDriverSession(transport, forkedId, opts.cwd, {
							forked: true,
							mcpServerName: opts.mcp?.name
						});
						return sessionRef;
					}
				} catch (error) {
					opts.signal.throwIfAborted();
					if (recordOf(error)?.code !== -32601 && codexRpcError(error).code !== "LOCAL_AGENT_SESSION_LOST") throw error;
				}
				if (opts.resumeId) {
					const resumed = new CodexDriverSession(transport, opts.resumeId, opts.cwd, {
						resumed: true,
						mcpServerName: opts.mcp?.name
					});
					sessionRef = resumed;
					let recovered = false;
					try {
						if (threadIdOf(await transport.request("thread/resume", {
							threadId: opts.resumeId,
							...baseParams
						}, {
							timeoutMs: 3e4,
							signal: opts.signal
						})) !== opts.resumeId) throw Object.assign(/* @__PURE__ */ new Error("Codex did not confirm the original thread."), { code: "LOCAL_AGENT_SESSION_LOST" });
						recovered = true;
					} catch (error) {
						sessionRef = void 0;
						opts.signal.throwIfAborted();
						if (opts.resumeOnly || codexFailure(error, "").code !== "LOCAL_AGENT_SESSION_LOST") throw error;
					}
					if (recovered) {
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
						} catch (error) {
							opts.signal.throwIfAborted();
							if (recordOf(error)?.code !== -32601) throw error;
							resumed.queueSystemPrompt(opts.systemPrompt);
						}
						return resumed;
					}
				}
				if (opts.resumeOnly) throw Object.assign(/* @__PURE__ */ new Error("The saved Codex thread could not be resumed."), { code: "LOCAL_AGENT_SESSION_LOST" });
				const threadId = threadIdOf(await transport.request("thread/start", newThreadParams, {
					timeoutMs: 12e4,
					signal: opts.signal
				}));
				if (!threadId) throw new Error("Codex thread/start returned no thread id.");
				sessionRef = new CodexDriverSession(transport, threadId, opts.cwd, { mcpServerName: opts.mcp?.name });
				return sessionRef;
			} catch (error) {
				await transport.close();
				opts.signal.throwIfAborted();
				throw codexRpcError(error);
			}
		}
	},
	claude: claudeDriver,
	agy: agyDriver
};
function driverFor(kernelId) {
	return DRIVERS[kernelId];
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
// src/host/mcp/server.ts
const PROTOCOL_VERSION = "2025-03-26";
const SERVER_NAME = "dsh-third-kernel";
const SERVER_VERSION = "0.3.3";
const KEEPALIVE_MS = 2e4;
const DEFAULT_MAX_BODY_BYTES = 16777216;
const DEFAULT_BODY_TIMEOUT_MS = 3e4;
const BODY_SLAB_BYTES = 65536;
const MAX_TIMEOUT_MS = 2147483647;
const MAX_BODY_LIMIT_BYTES = 268435456;
const DEFAULT_DEDUPE_OPEN_TOOLS = ["ask_user_question"];
const HOST_HEADER_RE = /^(?:\[([^\]]+)\]|([^:\s/\\?#@]+))(?::(\d+))?$/;
function isLoopbackHostHeader(host, exactPort) {
	const clean = String(host ?? "").toLowerCase();
	if (clean === "::1") return true;
	const match = HOST_HEADER_RE.exec(clean);
	if (!match || match[3] !== void 0 && Number(match[3]) > 65535) return false;
	if (exactPort !== void 0 && match[3] !== void 0 && Number(match[3]) !== exactPort) return false;
	const hostname = match[1] ?? match[2];
	if (match[1] !== void 0) return hostname === "::1";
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
function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isJsonRpcId(value) {
	return value === null || typeof value === "string" || typeof value === "number";
}
function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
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
function toolSignature(tools) {
	return tools.map((tool) => String(tool.name ?? "")).filter(Boolean).sort().join("\0");
}
function stableCallArgs(value) {
	const canonical = (node, seen) => {
		if (node === null || typeof node !== "object") return node;
		if (seen.has(node)) throw new Error("circular");
		seen.add(node);
		try {
			if (Array.isArray(node)) return node.map((item) => canonical(item, seen));
			const record = node;
			const out = Object.create(null);
			for (const key of Object.keys(record).sort()) if (record[key] !== void 0) out[key] = canonical(record[key], seen);
			return out;
		} finally {
			seen.delete(node);
		}
	};
	try {
		return JSON.stringify(canonical(value ?? {}, /* @__PURE__ */ new Set()));
	} catch {
		return;
	}
}
function bodyReadError(code, message) {
	return Object.assign(new Error(message), { code });
}
function readBody(request, maxBytes, timeoutMs) {
	return new Promise((resolve, reject) => {
		let slabs = null;
		let slab = null;
		let slabOffset = 0;
		let total = 0;
		let ended = false;
		let settled = false;
		let timer;
		function cleanup() {
			clearTimeout(timer);
			request.removeListener("data", onData);
			request.removeListener("end", onEnd);
			request.removeListener("error", onError);
			request.removeListener("close", onClose);
			slabs = null;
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
			const buffer = Buffer$1.isBuffer(chunk) ? chunk : Buffer$1.from(chunk);
			const length = buffer.length;
			if (length === 0) return;
			if (length > maxBytes - total) {
				fail(bodyReadError("BODY_TOO_LARGE", `request body exceeds the ${maxBytes} byte limit`));
				return;
			}
			let sourceOffset = 0;
			while (sourceOffset < length) {
				if (slab === null || slabOffset === slab.length) {
					const remainingCap = maxBytes - total;
					slab = Buffer$1.allocUnsafe(Math.min(BODY_SLAB_BYTES, remainingCap));
					slabOffset = 0;
					slabs.push(slab);
				}
				const copyLength = Math.min(length - sourceOffset, slab.length - slabOffset);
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
				if (byteCount === 0 || filledSlabs === null || filledSlabs.length === 0) {
					resolve("");
					return;
				}
				if (filledSlabs.length === 1) {
					resolve(filledSlabs[0].toString("utf8", 0, lastOffset));
					return;
				}
				filledSlabs[filledSlabs.length - 1] = filledSlabs[filledSlabs.length - 1].subarray(0, lastOffset);
				resolve(Buffer$1.concat(filledSlabs, byteCount).toString("utf8"));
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
function closeHttpServer(server) {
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
var LoopbackMcp = class {
	token = randomBytes(32).toString("hex");
	options;
	server = createServer((request, response) => {
		this.handle(request, response).catch(() => {
			respondJson(response, 500, errorResponse(null, -32603, "Internal error"));
		});
	});
	calls = /* @__PURE__ */ new Map();
	uploads = /* @__PURE__ */ new Set();
	streams = /* @__PURE__ */ new Set();
	maxBodyBytes;
	bodyTimeoutMs;
	progressIntervalMs;
	dedupeOpenTools;
	port = 0;
	closed = false;
	admissionEpoch = 0;
	admissionClosedReason;
	starting;
	closing;
	lastServedToolSig;
	constructor(options) {
		this.options = options;
		this.maxBodyBytes = Number.isSafeInteger(options.maxBodyBytes) && (options.maxBodyBytes ?? 0) > 0 && (options.maxBodyBytes ?? 0) <= MAX_BODY_LIMIT_BYTES ? options.maxBodyBytes : DEFAULT_MAX_BODY_BYTES;
		this.bodyTimeoutMs = Number.isSafeInteger(options.bodyTimeoutMs) && (options.bodyTimeoutMs ?? 0) > 0 && (options.bodyTimeoutMs ?? 0) <= MAX_TIMEOUT_MS ? options.bodyTimeoutMs : DEFAULT_BODY_TIMEOUT_MS;
		this.progressIntervalMs = Number.isSafeInteger(options.progressIntervalMs) && (options.progressIntervalMs ?? 0) > 0 && (options.progressIntervalMs ?? 0) <= MAX_TIMEOUT_MS ? options.progressIntervalMs : KEEPALIVE_MS;
		this.dedupeOpenTools = new Set(options.dedupeOpenTools ?? DEFAULT_DEDUPE_OPEN_TOOLS);
	}
	get url() {
		return `http://127.0.0.1:${this.port}/mcp`;
	}
	listen() {
		if (this.closed) return Promise.reject(/* @__PURE__ */ new Error("MCP server is closed."));
		if (this.starting) return this.starting;
		const promise = new Promise((resolve, reject) => {
			this.server.once("error", reject);
			this.server.listen(0, "127.0.0.1", () => {
				this.server.off("error", reject);
				if (this.closed) {
					closeHttpServer(this.server);
					reject(/* @__PURE__ */ new Error("MCP server is closed."));
					return;
				}
				const address = this.server.address();
				if (address === null || typeof address === "string") {
					closeHttpServer(this.server);
					reject(/* @__PURE__ */ new Error("MCP server did not expose a TCP port."));
					return;
				}
				this.port = address.port;
				resolve(this.url);
			});
		});
		this.starting = promise.catch((error) => {
			this.starting = void 0;
			throw error;
		});
		return this.starting;
	}
	notifyToolsChanged() {
		if (this.closed) return 0;
		const payload = `data: ${JSON.stringify({
			jsonrpc: "2.0",
			method: "notifications/tools/list_changed"
		})}\n\n`;
		let notified = 0;
		for (const stream of [...this.streams]) {
			const response = stream.response;
			if (response.writableEnded || response.destroyed) {
				stream.close();
				continue;
			}
			try {
				response.write(payload);
				notified += 1;
			} catch {
				stream.close();
			}
		}
		return notified;
	}
	closeAdmission(reason = "The turn was stopped.") {
		this.admissionClosedReason = reason;
		return ++this.admissionEpoch;
	}
	openAdmission() {
		this.admissionClosedReason = void 0;
		return ++this.admissionEpoch;
	}
	isAdmitted(epoch) {
		return !this.closed && this.admissionClosedReason === void 0 && epoch === this.admissionEpoch;
	}
	failAll(error) {
		this.admissionEpoch += 1;
		const message = error.message || String(error);
		for (const entry of [...this.calls.values()]) {
			if (entry.settled) continue;
			entry.settled = true;
			try {
				entry.controller.abort(error);
			} catch {}
			this.calls.delete(entry.callId);
			for (const waiter of [...entry.waiters]) this.finishWaiter(waiter, {
				content: [{
					type: "text",
					text: message
				}],
				isError: true
			});
			entry.waiters.clear();
		}
	}
	close() {
		if (this.closing) return this.closing;
		this.closed = true;
		this.failAll(/* @__PURE__ */ new Error("MCP server closed."));
		for (const stream of [...this.streams]) stream.close();
		this.closing = (async () => {
			if (this.starting) try {
				await this.starting;
			} catch {}
			await closeHttpServer(this.server);
		})();
		return this.closing;
	}
	async handle(request, response) {
		const hostHeader = request.headers.host;
		const origin = typeof request.headers.origin === "string" ? request.headers.origin : void 0;
		if (hostHeader !== void 0 && hostHeader !== "" && !isLoopbackHostHeader(hostHeader, this.port) || !isLoopbackOrigin(origin)) {
			respondJson(response, 403, errorResponse(null, -32003, "forbidden"));
			return;
		}
		if (request.headers.authorization !== `Bearer ${this.token}`) {
			respondJson(response, 401, errorResponse(null, -32001, "unauthorized"));
			return;
		}
		if (this.closed) {
			respondJson(response, 503, errorResponse(null, -32e3, "MCP server is closed."));
			return;
		}
		if (request.url !== "/mcp") {
			respondJson(response, 404, errorResponse(null, -32e3, "Not found"));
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
		const epoch = this.admissionEpoch;
		const client = request.headers["x-third-kernel-client"];
		const upload = {
			epoch,
			client: typeof client === "string" ? client : void 0,
			cancelled: /* @__PURE__ */ new Set(),
			cancelledBytes: 0
		};
		this.uploads.add(upload);
		let body;
		try {
			body = await readBody(request, this.maxBodyBytes, this.bodyTimeoutMs);
		} catch (error) {
			this.rejectBody(request, response, error);
			return;
		} finally {
			this.uploads.delete(upload);
		}
		if (this.closed || response.destroyed || response.writableEnded) {
			respondJson(response, 503, errorResponse(null, -32e3, "MCP server is closed."));
			return;
		}
		let parsed;
		try {
			parsed = JSON.parse(body);
		} catch {
			respondJson(response, 400, errorResponse(null, -32700, "Parse error"));
			return;
		}
		this.respond(parsed, response, upload);
	}
	rejectBody(request, response, error) {
		if (response.destroyed || response.writableEnded) return;
		const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : void 0;
		const status = code === "BODY_TOO_LARGE" ? 413 : code === "BODY_TIMEOUT" ? 408 : 400;
		const message = status === 413 ? "request body too large" : status === 408 ? "request body timeout" : "request body read failed";
		const incomplete = !request.closed && !request.destroyed && !request.readableEnded;
		respondJson(response, status, errorResponse(null, -32e3, message), incomplete ? { connection: "close" } : void 0);
		if (!incomplete) return;
		const socket = request.socket;
		let drainTimer;
		const clearDrain = () => {
			if (drainTimer !== void 0) clearTimeout(drainTimer);
			request.removeListener("end", clearDrain);
			request.removeListener("close", clearDrain);
			socket?.removeListener("close", clearDrain);
		};
		drainTimer = setTimeout(() => {
			clearDrain();
			socket?.destroy();
		}, this.bodyTimeoutMs);
		drainTimer.unref?.();
		request.once("end", clearDrain);
		request.once("close", clearDrain);
		socket?.once("close", clearDrain);
	}
	liveTools() {
		try {
			const listed = this.options.tools();
			return Array.isArray(listed) ? listed : [];
		} catch {
			return [];
		}
	}
	respond(parsed, response, upload) {
		const { epoch, client } = upload;
		const batch = Array.isArray(parsed);
		const messages = batch ? parsed : [parsed];
		if (messages.length === 0) {
			respondJson(response, 400, errorResponse(null, -32600, "Invalid Request"));
			return;
		}
		const replies = [];
		const toolCalls = [];
		for (const raw of messages) {
			if (!isRecord(raw)) {
				replies.push(errorResponse(null, -32600, "Invalid Request"));
				continue;
			}
			const method = raw.method;
			if (typeof method !== "string") {
				if (Object.hasOwn(raw, "result") || Object.hasOwn(raw, "error")) continue;
				replies.push(errorResponse(Object.hasOwn(raw, "id") && isJsonRpcId(raw.id) ? raw.id : null, -32600, "Invalid Request"));
				continue;
			}
			if (!Object.hasOwn(raw, "id")) {
				if (method === "notifications/cancelled" && isRecord(raw.params) && epoch === this.admissionEpoch) this.cancelRequest(raw.params.requestId, client, epoch);
				continue;
			}
			if (!isJsonRpcId(raw.id)) {
				replies.push(errorResponse(null, -32600, "Invalid Request"));
				continue;
			}
			if (method === "tools/call") {
				toolCalls.push({
					id: raw.id,
					params: raw.params
				});
				continue;
			}
			replies.push(this.answer(raw.id, method, raw.params));
		}
		if (toolCalls.length > 0) {
			if (batch && messages.length > 1) {
				for (const call of toolCalls) replies.push(errorResponse(call.id, -32600, "tools/call is not supported in a batch request"));
				respondJson(response, 200, replies);
				return;
			}
			const call = toolCalls[0];
			if (upload.cancelled.has(call.id) || upload.cancelledBytes > BODY_SLAB_BYTES) {
				respondJson(response, 200, {
					jsonrpc: "2.0",
					id: call.id,
					result: {
						content: [{
							type: "text",
							text: "The tool call was cancelled during upload."
						}],
						isError: true
					}
				});
				return;
			}
			this.serveCall(call, response, epoch, client);
			return;
		}
		if (replies.length === 0) {
			response.writeHead(202);
			response.end();
			return;
		}
		respondJson(response, 200, batch ? replies : replies[0]);
	}
	answer(id, method, params) {
		try {
			switch (method) {
				case "initialize": {
					const requested = isRecord(params) ? params.protocolVersion : void 0;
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
					const listed = this.liveTools();
					this.lastServedToolSig = toolSignature(listed);
					this.options.onToolsListed?.(listed);
					return {
						jsonrpc: "2.0",
						id,
						result: { tools: listed.map((tool) => ({
							name: tool.name,
							description: tool.description ?? "",
							inputSchema: flattenToolSchema(tool.inputSchema ?? {
								type: "object",
								properties: {}
							})
						})) }
					};
				}
				default: return errorResponse(id, -32601, `Method not found: ${method}`);
			}
		} catch (error) {
			return errorResponse(id, -32603, errorMessage(error));
		}
	}
	serveStream(response) {
		if (this.closed) {
			response.writeHead(503);
			response.end();
			return;
		}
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
				if (this.streams.size === 0 && !this.closed) try {
					this.options.onStreamsEmpty?.();
				} catch {}
			}
		};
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
		}, this.progressIntervalMs);
		timer.unref?.();
		response.on("close", stream.close);
		this.streams.add(stream);
	}
	serveCall(call, response, epoch, client) {
		if (!this.isAdmitted(epoch)) {
			const text = this.admissionClosedReason ?? "The turn changed. This tool call was not run.";
			respondJson(response, 200, {
				jsonrpc: "2.0",
				id: call.id,
				result: {
					content: [{
						type: "text",
						text
					}],
					isError: true
				}
			});
			return;
		}
		const params = isRecord(call.params) ? call.params : {};
		const name = typeof params.name === "string" ? params.name : "";
		if (name === "") {
			respondJson(response, 200, errorResponse(call.id, -32602, "tools/call requires a tool name."));
			return;
		}
		if (!this.liveTools().some((tool) => tool.name === name)) {
			respondJson(response, 200, errorResponse(call.id, -32602, `Unknown tool: ${name}`));
			return;
		}
		const rawArguments = params.arguments;
		let args = {};
		if (rawArguments !== void 0 && rawArguments !== null) {
			if (!isRecord(rawArguments)) {
				respondJson(response, 200, errorResponse(call.id, -32602, "tools/call arguments must be a JSON object."));
				return;
			}
			args = rawArguments;
		}
		const argsKey = stableCallArgs(args);
		let reusable;
		const sameRequest = (identity) => identity.id === call.id && identity.client === client;
		for (const entry of this.calls.values()) {
			if (entry.admissionEpoch !== epoch || entry.settled) continue;
			const sameTool = argsKey !== void 0 && entry.name === name && entry.argsKey === argsKey;
			if (call.id !== null && (entry.detached ? sameRequest(entry.detached) : [...entry.waiters].some(sameRequest))) {
				if (!sameTool) {
					respondJson(response, 200, errorResponse(call.id, -32600, "Request ID is already in use."));
					return;
				}
				reusable = entry;
				break;
			}
			if (!reusable && sameTool && (entry.detached || this.dedupeOpenTools.has(name))) reusable = entry;
		}
		const rawProgressToken = (isRecord(params._meta) ? params._meta : void 0)?.progressToken;
		const progressToken = typeof rawProgressToken === "string" || typeof rawProgressToken === "number" ? rawProgressToken : `mcp-${randomUUID()}`;
		if (reusable !== void 0) {
			this.attachWaiter(reusable, call.id, response, progressToken, client);
			return;
		}
		const callId = `mcp-${randomUUID()}`;
		const entry = {
			callId,
			admissionEpoch: epoch,
			name,
			argsKey,
			controller: new AbortController(),
			waiters: /* @__PURE__ */ new Set(),
			settled: false
		};
		this.calls.set(callId, entry);
		this.attachWaiter(entry, call.id, response, progressToken, client);
		if (entry.detached || entry.settled) {
			this.calls.delete(callId);
			return;
		}
		let onCall;
		try {
			onCall = Promise.resolve(this.options.onCall({
				name,
				arguments: args,
				callId,
				signal: entry.controller.signal,
				admissionEpoch: epoch
			}));
		} catch (error) {
			onCall = Promise.reject(error);
		}
		onCall.then((result) => {
			this.settleCall(entry, result);
		}, (error) => {
			this.settleCall(entry, {
				content: [{
					type: "text",
					text: errorMessage(error)
				}],
				isError: true
			});
		});
	}
	cancelRequest(id, client, epoch) {
		if (typeof id !== "string" && typeof id !== "number") return;
		for (const upload of this.uploads) {
			if (upload.epoch !== epoch || upload.client !== client || upload.cancelledBytes > BODY_SLAB_BYTES || upload.cancelled.has(id)) continue;
			upload.cancelledBytes += 64 + (typeof id === "string" ? 2 * id.length : 0);
			if (upload.cancelledBytes <= BODY_SLAB_BYTES) upload.cancelled.add(id);
		}
		for (const entry of this.calls.values()) {
			if (entry.admissionEpoch !== epoch || entry.settled) continue;
			let matched = entry.detached?.id === id && entry.detached.client === client;
			for (const waiter of entry.waiters) {
				if (waiter.id !== id || waiter.client !== client) continue;
				entry.waiters.delete(waiter);
				matched = true;
				this.finishWaiter(waiter, {
					content: [{
						type: "text",
						text: "The tool call was cancelled."
					}],
					isError: true
				});
			}
			if (!matched) continue;
			if (entry.waiters.size === 0) {
				entry.settled = true;
				this.calls.delete(entry.callId);
				entry.controller.abort(/* @__PURE__ */ new Error("The tool call was cancelled."));
			}
			return;
		}
	}
	attachWaiter(entry, id, response, progressToken, client) {
		const waiter = {
			id,
			client,
			response,
			progressToken,
			progress: 0,
			closed: false
		};
		if (response.destroyed || response.writableEnded) {
			this.markDetached(entry, waiter);
			return;
		}
		try {
			response.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				"connection": "keep-alive"
			});
			response.flushHeaders?.();
		} catch {
			this.markDetached(entry, waiter);
			return;
		}
		entry.detached = void 0;
		entry.waiters.add(waiter);
		waiter.timer = setInterval(() => {
			if (waiter.closed) return;
			waiter.progress += 1;
			this.writeSse(waiter, {
				jsonrpc: "2.0",
				method: "notifications/progress",
				params: {
					progressToken: waiter.progressToken,
					progress: waiter.progress * this.progressIntervalMs,
					message: "waiting for the tool result"
				}
			});
		}, this.progressIntervalMs);
		waiter.timer.unref?.();
		response.once("close", () => {
			if (waiter.closed) return;
			waiter.closed = true;
			if (waiter.timer !== void 0) clearInterval(waiter.timer);
			entry.waiters.delete(waiter);
			if (entry.waiters.size === 0 && !entry.settled) this.markDetached(entry, waiter);
		});
	}
	markDetached(entry, { id, client }) {
		if (entry.detached || entry.settled || entry.waiters.size > 0) return;
		entry.detached = {
			id,
			client
		};
		try {
			this.options.onCallClosed?.(entry.callId);
		} catch {}
	}
	writeSse(waiter, message) {
		if (waiter.closed || waiter.response.writableEnded || waiter.response.destroyed) return;
		try {
			waiter.response.write(`data: ${JSON.stringify(message)}\n\n`);
		} catch {}
	}
	finishWaiter(waiter, result) {
		if (waiter.closed) return;
		if (waiter.timer !== void 0) clearInterval(waiter.timer);
		if (!waiter.response.writableEnded && !waiter.response.destroyed) try {
			waiter.response.write(`data: ${JSON.stringify({
				jsonrpc: "2.0",
				id: waiter.id,
				result: {
					content: result.content,
					isError: result.isError === true
				}
			})}\n\n`);
		} catch {}
		waiter.closed = true;
		try {
			waiter.response.end();
		} catch {}
	}
	settleCall(entry, result) {
		if (entry.settled) return;
		entry.settled = true;
		this.calls.delete(entry.callId);
		for (const waiter of [...entry.waiters]) this.finishWaiter(waiter, result);
		entry.waiters.clear();
	}
};
// src/host/adapter/index.ts
const DEFAULT_CONTEXT_WINDOW = 2e5;
const IDLE_CLOSE_MS = 6e5;
const WARM_SESSION_MS = 27e5;
const ACTIVE_TOOL_CLOSE_MS = 36e5;
const TOOL_CALL_BATCH_WINDOW_MS = 10;
const REPLAY_MAX_MESSAGES = 12;
const REPLAY_TOTAL_MAX = 36;
const REPLAY_MAX_TEXT_BYTES = 24576;
const REPLAY_MAX_LINE_BYTES = 2e3;
const MCP_SERVER_NAME = "dsh_third_kernel";
const DEFAULT_MCP_TOOLS = ["ask_user_question"];
const TITLE_ARRAY_PREFIX = "Generate the session title from this JSON array of human messages:";
const TITLE_OBJECT_PREFIX = "Update the session title from this JSON object:";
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
function isHumanUserMessage(message) {
	return message.role === "user" && !isContextOnlyMessage(message);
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
function latestUnansweredUserTurn(messages, after = -1) {
	let current;
	for (let index = messages.length - 1; index > after; index--) {
		const message = messages[index];
		if (message.role === "assistant" || message.role === "tool") break;
		if (!isHumanUserMessage(message)) continue;
		if (rawTurnBlocks(message.content).some((part) => part.type === "image" || part.text.trim() !== "")) current = {
			index: current?.index ?? index,
			start: index
		};
	}
	return current;
}
function assistantAnsweredMessages(messages, includeOrphanReceipts = false) {
	const lookup = /* @__PURE__ */ new WeakMap();
	let seen = false;
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message && typeof message === "object") lookup.set(message, seen);
		if (message?.role === "assistant" || includeOrphanReceipts && message?.role === "tool") seen = true;
	}
	return lookup;
}
const OFFLOADED_IMAGE_EXTENSIONS = /* @__PURE__ */ new Map([
	["image/png", ".png"],
	["image/jpeg", ".jpg"],
	["image/webp", ".webp"],
	["image/gif", ".gif"]
]);
function formatOffloadedImageBlock(block, deliveredEarlier, readonlyPath) {
	const attachment = block.attachment;
	const id = String(attachment.attachmentId ?? "unknown");
	const identity = typeof attachment.name === "string" && attachment.name !== "" ? `${JSON.stringify(attachment.name)} (${id})` : id;
	const { width, height, mediaType } = attachment;
	const detail = typeof width === "number" && Number.isFinite(width) && width > 0 && typeof height === "number" && Number.isFinite(height) && height > 0 && typeof mediaType === "string" ? ` (${width}x${height}px, ${mediaType})` : "";
	const path = typeof readonlyPath === "string" && readonlyPath !== "" ? readonlyPath : void 0;
	let access = " No readable copy of it is available here, so ask the user to attach the image again if it is needed.";
	if (path !== void 0) {
		const extension = mediaType === void 0 ? void 0 : OFFLOADED_IMAGE_EXTENSIONS.get(mediaType);
		const copy = extension !== void 0 ? ` Copy it to a writable path ending in ${extension} before editing.` : " Copy it to a writable path before editing.";
		access = ` A normalized copy (read-only; it may have been resized or re-encoded, so its dimensions, format, and byte size may differ from the source) is saved at ${JSON.stringify(path)}${detail}.${copy} To inspect it again, read that copy with your file or image reading tools.`;
	}
	return deliveredEarlier ? `[Image ${identity} was delivered to you as an image on its original turn of this conversation — anything you already observed or answered from it was really seen and stays valid. It was later removed from the replayed history to save context, so it is not visible in this request.${access}]` : `[Image ${identity} is not included in this request: it was removed to fit request image limits.${access}]`;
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
		text: `${textOnlyImageText(ref)}${readonlyPath ? ` (file: ${readonlyPath})` : ""}`
	};
	try {
		const stored = await context.readImage(ref, context.signal);
		return {
			type: "image",
			mediaType: stored.mediaType || ref.mediaType || "image/png",
			base64: Buffer$1.from(stored.data).toString("base64")
		};
	} catch (error) {
		if (context.signal?.aborted) throw error;
		return {
			type: "text",
			text: `${textOnlyImageText(ref)}${readonlyPath ? ` (file: ${readonlyPath})` : ""}`
		};
	}
}
function truncateUtf8Bytes(text, maxBytes) {
	if (maxBytes <= 0) return "";
	if (Buffer$1.byteLength(text, "utf8") <= maxBytes) return text;
	let out = "";
	let used = 0;
	for (const char of text) {
		const size = Buffer$1.byteLength(char, "utf8");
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
		if (remaining !== Number.POSITIVE_INFINITY) remaining = Math.max(0, remaining - Buffer$1.byteLength(text, "utf8"));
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
	return blocks.reduce((sum, block) => sum + (block.type === "text" ? Buffer$1.byteLength(block.text, "utf8") : 0), 0);
}
function observerToolCallIds(messages) {
	const ids = /* @__PURE__ */ new Set();
	for (const message of messages) {
		if (message.role !== "assistant") continue;
		for (const block of message.content) {
			const record = block;
			if (record?.type === "tool-call" && record.name === "third_kernel_activity" && typeof record.id === "string") ids.add(record.id);
		}
	}
	return ids;
}
async function buildReplayBlocks(history, context, repliedMessages) {
	const picked = [];
	let usedBytes = 0;
	let conversationCount = 0;
	let pickedCount = 0;
	const activityCallIds = observerToolCallIds(history);
	for (let i = history.length - 1; i >= 0; i--) {
		if (conversationCount >= REPLAY_MAX_MESSAGES) break;
		if (pickedCount >= REPLAY_TOTAL_MAX) break;
		const message = history[i];
		if (!message) continue;
		if (message.role === "tool" && activityCallIds.has(String(message.toolCallId ?? ""))) continue;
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
		pickedCount += 1;
		if (message.role === "assistant" || isHumanUserMessage(message)) conversationCount += 1;
	}
	if (picked.length === 0) return void 0;
	return [
		{
			type: "text",
			text: "[Previous conversation context]\nReference only, oldest first. Do not repeat actions already performed:"
		},
		...picked.flat(),
		{
			type: "text",
			text: "[End previous context]"
		}
	];
}
async function buildTurnBlocks(messages, current, fresh, context, staged) {
	const repliedMessages = assistantAnsweredMessages(messages);
	const blocks = [];
	if (fresh && current.start > 0) {
		const stagedIds = new Set(staged.map((item) => item.id).filter(Boolean));
		const replay = await buildReplayBlocks(messages.slice(0, current.start).filter((message) => message.role !== "system" && message.role !== "developer" && !isDshOnlyContext(message) && !stagedIds.has(messageIdOf(message))), context, repliedMessages);
		if (replay) blocks.push(...replay);
	}
	for (const message of messages.slice(current.start, current.index + 1)) if (isHumanUserMessage(message)) blocks.push(...await resolveMessageBlocks(message, context, repliedMessages));
	return mergeDriverTextBlocks(blocks);
}
function stagePendingContext(entry, message) {
	if (isDshOnlyContext(message)) return;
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
function permissionOptionOf(options, kind) {
	return options.find((option) => option.kind === `${kind}_once`)?.optionId ?? options.find((option) => option.kind.startsWith(kind))?.optionId;
}
function presetPermissionAnswer(mode, event) {
	if (mode === "full-access") return permissionOptionOf(event.options, "allow") ?? null;
	if (mode === "read-only" && event.changes === true) return permissionOptionOf(event.options, "reject") ?? null;
}
function grantAllowOption(options) {
	return options.find((option) => option.kind === "allow_once")?.optionId ?? null;
}
function mergeTokenUsage(previous, more) {
	const total = (key) => {
		const before = previous?.[key];
		const after = more[key];
		return before === void 0 && after === void 0 ? void 0 : (before ?? 0) + (after ?? 0);
	};
	return {
		inputTokens: total("inputTokens") ?? 0,
		outputTokens: total("outputTokens") ?? 0,
		...total("cacheReadTokens") !== void 0 ? { cacheReadTokens: total("cacheReadTokens") } : {},
		...total("cacheWriteTokens") !== void 0 ? { cacheWriteTokens: total("cacheWriteTokens") } : {},
		...total("reasoningTokens") !== void 0 ? { reasoningTokens: total("reasoningTokens") } : {},
		...total("totalTokens") !== void 0 ? { totalTokens: total("totalTokens") } : {}
	};
}
function failureOfError(error) {
	if (error instanceof LlmError) return error.failure;
	if (error && typeof error === "object") {
		const record = error;
		const message = typeof record.message === "string" && record.message !== "" ? record.message : String(error);
		return {
			code: typeof record.code === "string" && record.code !== "" ? record.code : "LOCAL_AGENT_ERROR",
			message,
			...typeof record.status === "number" ? { status: record.status } : {}
		};
	}
	return {
		code: "LOCAL_AGENT_ERROR",
		message: String(error) || "Local kernel request failed."
	};
}
function stableArgsKey(value) {
	const seen = /* @__PURE__ */ new Set();
	const canonical = (node) => {
		if (node === null || typeof node !== "object") return node;
		if (seen.has(node)) return node;
		seen.add(node);
		if (Array.isArray(node)) return node.map(canonical);
		const output = Object.create(null);
		for (const key of Object.keys(node).sort()) {
			const entry = node[key];
			if (entry !== void 0) output[key] = canonical(entry);
		}
		return output;
	};
	try {
		return JSON.stringify(canonical(value ?? {}));
	} catch {
		return JSON.stringify(value ?? {});
	}
}
function eventTurnId(event) {
	return "turnId" in event ? event.turnId : void 0;
}
function clipActivityText(text, max) {
	if (text === void 0) return void 0;
	if (text.length <= max) return text;
	const head = Math.ceil(max * .65);
	const tail = Math.max(0, max - head - 28);
	return `${text.slice(0, head)}\n… [truncated] …\n${tail > 0 ? text.slice(-tail) : ""}`;
}
function schemaHasProperty(schema, name) {
	if (!schema || typeof schema !== "object") return false;
	const properties = schema.properties;
	return Boolean(properties && typeof properties === "object" && Object.hasOwn(properties, name));
}
function askUserQuestionAnswers(result, ids) {
	if (result.isError) return null;
	const texts = result.content.filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text);
	let parsed;
	try {
		parsed = JSON.parse(texts[0] ?? "");
	} catch {
		try {
			parsed = JSON.parse(texts.join(""));
		} catch {
			return null;
		}
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
	const value = parsed;
	if (value.pending === true || value.cancelled === true || !Array.isArray(value.answers) || value.answers.length !== ids.size) return null;
	const answers = [];
	const remaining = new Set(ids);
	for (const raw of value.answers) {
		if (!raw || typeof raw !== "object") return null;
		const answer = raw;
		if (typeof answer.id !== "string" || !remaining.delete(answer.id) || !Array.isArray(answer.selected) || !answer.selected.every((label) => typeof label === "string") || answer.custom !== void 0 && typeof answer.custom !== "string") return null;
		answers.push({
			id: answer.id,
			selected: answer.selected,
			...typeof answer.custom === "string" && answer.custom !== "" ? { custom: answer.custom } : {}
		});
	}
	return answers;
}
function wrapToolCallForPtc(toolEvent, declaredTools, timeoutMs, functionBody = false) {
	if (!declaredTools.has("run_code") || declaredTools.has(toolEvent.name)) return {
		name: toolEvent.name,
		argsJson: toolEvent.arguments
	};
	const encodedArgs = JSON.stringify(toolEvent.arguments || "{}").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
	const body = `const __dshThirdKernelResult = await tools[${JSON.stringify(toolEvent.name)}](JSON.parse(${encodedArgs}));\nif (typeof inspect === 'function') inspect(__dshThirdKernelResult);
return __dshThirdKernelResult;`;
	const code = functionBody ? body : `await (async () => {\n${body}\n})()`;
	return {
		name: "run_code",
		argsJson: JSON.stringify({
			description: `Run bridged tool ${toolEvent.name}`,
			code,
			...timeoutMs !== void 0 ? { timeoutMs } : {}
		})
	};
}
var LocalKernelAdapter = class extends LlmAdapter {
	deps;
	liveSessions = /* @__PURE__ */ new Map();
	streams = /* @__PURE__ */ new Map();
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
		if (!matched && models.length === 0) {
			models = await this.deps.probeModels(kernelId, signal).catch(() => []);
			matched = models.find((entry) => entry.id === model);
		}
		const efforts = matched?.reasoningEfforts?.map((e) => ({
			id: e.id,
			name: e.name,
			...e.description ? { description: e.description } : {}
		}));
		const validDefaultEffort = matched?.defaultReasoningEffort && efforts?.some((e) => e.id === matched.defaultReasoningEffort) ? matched.defaultReasoningEffort : void 0;
		const overrideFor = (modelId) => this.deps.contextWindowOverrides?.get(contextWindowOverrideKey(kernelId, modelId));
		const contextWindow = driverFor(kernelId).effectiveContextWindow?.({
			model,
			...matched ? { matched } : {},
			models,
			overrideFor
		}) ?? overrideFor(model) ?? matched?.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
		return {
			provider,
			id: model,
			name: model === "default" ? `${KERNEL_META[kernelId].shortName} Default` : matched?.name ?? model,
			...matched?.description ? { description: matched.description } : {},
			inputModalities: inputModalitiesFor(matched, models, this.imageCapabilities.get(kernelId)),
			context: { contextWindow },
			...efforts && efforts.length > 0 ? { reasoning: {
				efforts,
				...validDefaultEffort ? { defaultEffort: validDefaultEffort } : {}
			} } : {}
		};
	}
	updateRecord(entry, patch) {
		if (Object.hasOwn(patch, "handedId")) entry.handedId = patch.handedId;
		if (Object.hasOwn(patch, "context")) entry.context = patch.context;
		if (Object.hasOwn(patch, "compactions")) entry.compactions = patch.compactions;
		if (!this.deps.sessionStore || entry.sessionId.startsWith("ephemeral-")) return;
		try {
			entry.record = this.deps.sessionStore.patch(entry.sessionId, entry.kernelId, patch);
		} catch {}
	}
	consumePendingContext(entry) {
		if (entry.pendingContext.length === 0) return [];
		const text = entry.pendingContext.map((item) => item.text).join("\n");
		entry.pendingContext = [];
		this.updateRecord(entry, { pendingContext: [] });
		return [{
			type: "text",
			text
		}];
	}
	mcpToolsFor(sessionId, options) {
		if (this.deps.disableMcpBridge || !this.deps.resolveMcpTools) return void 0;
		const allow = new Set(this.deps.mcpToolAllowlist ?? DEFAULT_MCP_TOOLS);
		if (allow.size === 0) return [];
		return (this.deps.resolveMcpTools(sessionId, options) ?? []).filter((tool) => allow.has(tool.name));
	}
	currentMcpToolSignature(sessionId, options) {
		const tools = this.mcpToolsFor(sessionId, options);
		return tools && this.mcpSignature(tools);
	}
	mcpSignature(tools) {
		if (!tools.length) return "";
		return promptHashOf(JSON.stringify(tools.map((tool) => stableArgsKey(tool)).sort()));
	}
	async prepareMcp(sessionId, options, getEntry) {
		const initial = this.mcpToolsFor(sessionId, options);
		if (!initial?.length || !this.deps.resolveMcpBridgePath) return {};
		const bridgePath = this.deps.resolveMcpBridgePath();
		let current = options;
		const signature = this.mcpSignature(initial);
		let advertised = signature;
		const server = new LoopbackMcp({
			tools: () => this.mcpToolsFor(sessionId, current) ?? [],
			onCall: (request) => this.handleMcpCall(getEntry(), request)
		});
		await server.listen();
		return {
			server,
			config: {
				name: MCP_SERVER_NAME,
				url: server.url,
				token: server.token,
				bridgePath
			},
			signature,
			refresh: (next) => {
				current = next;
				const updated = this.currentMcpToolSignature(sessionId, next) ?? "";
				if (advertised !== updated) {
					advertised = updated;
					server.notifyToolsChanged();
				}
			}
		};
	}
	handleMcpCall(entry, request) {
		const turn = entry.turn;
		if (!turn || turn.finished || turn.controller.signal.aborted || entry.state === "idle" || request.signal.aborted || entry.mcp && !entry.mcp.isAdmitted(request.admissionEpoch)) return Promise.resolve({
			content: [{
				type: "text",
				text: "The local kernel is not waiting for a tool call."
			}],
			isError: true
		});
		const argsJson = JSON.stringify(request.arguments ?? {});
		const argsKey = stableArgsKey(request.arguments ?? {});
		if (request.name === "ask_user_question") {
			for (const pending of entry.pendingToolCalls.values()) if (pending.kind === "mcp" && pending.owner === turn && pending.admissionEpoch === request.admissionEpoch && !pending.settled && pending.name === request.name && pending.argsKey === argsKey) return this.waitForMcpResult(entry, pending, request.signal);
		}
		turn.confirmDelivery?.();
		const dshCallId = `tk-${randomUUID()}`;
		const pending = {
			dshCallId,
			name: request.name,
			arguments: argsJson,
			argsKey,
			waiters: /* @__PURE__ */ new Set(),
			kind: "mcp",
			owner: turn,
			admissionEpoch: request.admissionEpoch,
			settled: false
		};
		entry.pendingToolCalls.set(dshCallId, pending);
		const first = this.waitForMcpResult(entry, pending, request.signal);
		turn.queue.push({
			type: "tool-call",
			id: dshCallId,
			name: request.name,
			arguments: argsJson,
			origin: "mcp"
		});
		turn.wake?.();
		return first;
	}
	waitForMcpResult(entry, pending, signal) {
		return new Promise((resolve) => {
			function finish(result) {
				signal.removeEventListener("abort", abort);
				pending.waiters.delete(finish);
				resolve(result);
			}
			function abort() {
				finish({
					content: [{
						type: "text",
						text: "The tool call was cancelled."
					}],
					isError: true
				});
				if (pending.waiters.size || pending.settled) return;
				pending.settled = true;
				entry.pendingToolCalls.delete(pending.dshCallId);
				const queue = pending.owner?.queue;
				const index = queue?.findIndex((event) => event.type === "tool-call" && event.id === pending.dshCallId);
				if (queue && index !== void 0 && index >= 0) queue.splice(index, 1);
			}
			pending.waiters.add(finish);
			if (entry.mcp) signal.addEventListener("abort", abort, { once: true });
		});
	}
	async settleToolResults(entry, messages, context) {
		if (entry.pendingToolCalls.size === 0 && entry.observerAcks.size === 0) return {
			handled: false,
			settled: [],
			acknowledgedActivities: 0
		};
		let handled = false;
		let lastMessageId;
		const settled = [];
		let acknowledgedActivities = 0;
		for (const message of messages) {
			if (message.role !== "tool") continue;
			const callId = message.toolCallId;
			if (typeof callId !== "string") continue;
			if (entry.observerAcks.delete(callId)) {
				acknowledgedActivities += 1;
				this.deps.forgetActivityCall?.(callId);
				continue;
			}
			const pending = entry.pendingToolCalls.get(callId);
			if (!pending) continue;
			const content = [];
			const textParts = [];
			for (const block of message.content) if (block.type === "text" && block.text !== "") {
				content.push({
					type: "text",
					text: block.text
				});
				textParts.push(block.text);
			} else if (block.type === "image") {
				let resolved;
				try {
					resolved = await resolveImageBlock(block, context, false);
					context.signal?.throwIfAborted();
				} catch (error) {
					if (entry.pendingToolCalls.get(callId) === pending) this.failPendingToolCalls(entry, error instanceof Error ? error : /* @__PURE__ */ new Error("Tool result interrupted."));
					throw error;
				}
				if (pending.settled) break;
				if (resolved.type === "image") content.push({
					type: "image",
					data: resolved.base64,
					mimeType: resolved.mediaType
				});
				else if (resolved.text !== "") {
					content.push({
						type: "text",
						text: resolved.text
					});
					textParts.push(resolved.text);
				}
			}
			if (pending.settled || entry.pendingToolCalls.get(callId) !== pending) continue;
			entry.pendingToolCalls.delete(callId);
			pending.settled = true;
			if (content.length === 0) content.push({
				type: "text",
				text: message.isError === true ? "the call failed" : ""
			});
			const result = {
				content,
				isError: message.isError === true
			};
			const needsContinuation = pending.kind === "mcp" || !entry.turn || entry.turn.finished || entry.turn.queue.some((event) => event.type === "done");
			for (const resolve of pending.waiters) resolve(result);
			pending.waiters.clear();
			pending.deliver?.(result);
			if (pending.promptQuestions) {
				const questions = pending.promptQuestions;
				const answers = askUserQuestionAnswers(result, new Set(questions.map((item) => item.id)));
				const responses = questions.flatMap(({ id, question }) => {
					const answer = answers?.find((item) => item.id === id);
					if (!answer || !answer.selected.length && !answer.custom?.trim()) return [];
					return [{
						question,
						...answer
					}];
				});
				if (responses.length) settled.push({
					name: pending.name,
					text: JSON.stringify({ answers: responses }),
					isError: false
				});
			} else if (needsContinuation) settled.push({
				name: pending.name,
				text: textParts.join("\n") || (message.isError === true ? "the call failed" : ""),
				isError: message.isError === true
			});
			handled = true;
			lastMessageId = messageIdOf(message) ?? lastMessageId;
		}
		return {
			handled,
			...lastMessageId ? { lastMessageId } : {},
			settled,
			acknowledgedActivities
		};
	}
	findForkSource(sessionId, kernelId, cwd, messages) {
		const parentId = sessionId && this.deps.resolveParentSessionId?.(sessionId);
		const parent = parentId ? this.deps.sessionStore?.get(parentId, kernelId) : void 0;
		if (!parent?.cliSessionId || parent.cwd !== cwd || !parent.handedId) return void 0;
		return messages.some((message) => messageIdOf(message) === parent.handedId) ? parent.cliSessionId : void 0;
	}
	failPendingToolCalls(entry, error) {
		const result = {
			content: [{
				type: "text",
				text: error.message
			}],
			isError: true
		};
		for (const pending of [...entry.pendingToolCalls.values()]) {
			if (pending.settled) continue;
			entry.pendingToolCalls.delete(pending.dshCallId);
			pending.settled = true;
			for (const resolve of pending.waiters) resolve(result);
			pending.waiters.clear();
			try {
				pending.deliver?.(result);
			} catch {}
		}
	}
	failActivityCalls(turn, error) {
		if (!turn) return;
		for (const pending of turn.activityCalls.values()) pending.handle.fail(error);
		turn.activityCalls.clear();
	}
	forgetObservers(entry) {
		for (const id of entry.observerAcks) this.deps.forgetActivityCall?.(id);
		entry.observerAcks.clear();
	}
	releaseObservers(turn) {
		for (const [id, pending] of turn.activityCalls) {
			pending.handle.complete({
				...pending.view,
				status: "running",
				output: "工具仍在运行，正在处理插话。"
			});
			turn.activityCalls.delete(id);
		}
	}
	settleTurnActivities(turn, failed) {
		if (!turn) return;
		for (const pending of turn.activityCalls.values()) {
			pending.handle.complete({
				status: failed ? "failed" : "completed",
				kernel: pending.view.kernel,
				kind: pending.view.kind,
				name: pending.view.name,
				title: pending.view.title,
				...pending.view.detail !== void 0 ? { detail: pending.view.detail } : {},
				...pending.view.command !== void 0 ? { command: pending.view.command } : {},
				...pending.view.cwd !== void 0 ? { cwd: pending.view.cwd } : {}
			});
			turn.completedActivityIds.add(pending.driverId);
		}
		turn.activityCalls.clear();
	}
	async disposeEntry(entry, error = /* @__PURE__ */ new Error("Local kernel session closed.")) {
		if (this.liveSessions.get(entry.sessionKey) !== entry) return;
		this.liveSessions.delete(entry.sessionKey);
		if (entry.idleTimer) {
			clearTimeout(entry.idleTimer);
			entry.idleTimer = void 0;
		}
		entry.compaction = void 0;
		entry.mcp?.closeAdmission(error.message);
		entry.suspension = void 0;
		this.cleanupTurnAborts(entry.turn);
		if (entry.turn) {
			if (error && !entry.turn.error) entry.turn.error = error;
			entry.turn.finished = true;
			entry.turn.controller.abort(error);
			entry.turn.wake?.();
		}
		this.failPendingToolCalls(entry, error);
		this.failActivityCalls(entry.turn, error);
		this.forgetObservers(entry);
		try {
			entry.mcp?.failAll(error);
		} catch {}
		await entry.mcp?.close().catch(() => {});
		await entry.driverSession.close().catch(() => {});
	}
	cleanupTurnAborts(turn) {
		if (!turn) return;
		for (const cleanup of turn.abortCleanups.splice(0)) try {
			cleanup();
		} catch {}
	}
	attachTurnAbort(entry, turn, signal) {
		const onAbort = () => {
			this.cancelActiveTurn(entry, turn, /* @__PURE__ */ new Error("Turn cancelled."));
		};
		if (signal?.aborted) onAbort();
		else if (signal) {
			signal.addEventListener("abort", onAbort, { once: true });
			turn.abortCleanups.push(() => signal.removeEventListener("abort", onAbort));
		}
	}
	cancelActiveTurn(entry, turn, error, replacing = false) {
		if (entry.turn !== turn || turn.controller.signal.aborted) return;
		entry.mcp?.closeAdmission(error.message);
		turn.controller.abort(error);
		entry.driverSession.cancel();
		entry.mcp?.failAll(error);
		this.failPendingToolCalls(entry, error);
		this.failActivityCalls(turn, error);
		this.forgetObservers(entry);
		turn.wake?.();
		if (!replacing && entry.state === "suspended") this.disposeEntry(entry, error);
	}
	requestSteerBoundary(sessionId, kernelId) {
		const turn = this.liveSessions.get(`${sessionId}\0${kernelId}`)?.turn;
		if (!turn || turn.finished || turn.controller.signal.aborted || turn.queue.some((event) => event.type === "done" || event.type === "error")) return;
		turn.requestBoundary?.();
	}
	async trySteer(entry, turn, blocks, signal) {
		const driver = entry.driverSession;
		if (!driver.steer || turn.finished || turn.controller.signal.aborted || turn.queue.some((event) => event.type === "done" || event.type === "error")) return false;
		signal?.throwIfAborted();
		const busy = driver.toolRunning?.() === true;
		try {
			const delivered = await driver.steer(blocks, signal);
			turn.retrySteerOnIdle = !delivered && busy;
			return delivered;
		} catch (error) {
			await this.disposeEntry(entry);
			signal?.throwIfAborted();
			throw LlmError.fromFailure(failureOfError(error));
		}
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
		options.signal?.throwIfAborted();
		const parentSessionId = this.deps.resolveRequestSession?.(options) ?? (options.sessionId || void 0);
		const sessionId = parentSessionId ?? `ephemeral-${randomUUID()}`;
		const sessionKey = `${sessionId}\0${kernelId}`;
		if (this.streams.has(sessionKey)) throw new LlmError(`${KERNEL_META[kernelId].name} already has a turn running in this session.`, "INVALID_REQUEST");
		const controller = new AbortController();
		this.streams.set(sessionKey, {
			kernelId,
			controller
		});
		const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
		try {
			const request = {
				...options,
				signal
			};
			const retryCwd = yield* this.streamKernel(request, kernelId, parentSessionId, sessionId, sessionKey);
			if (retryCwd !== void 0) {
				signal.throwIfAborted();
				yield* this.streamKernel(request, kernelId, parentSessionId, sessionId, sessionKey, retryCwd);
			}
		} finally {
			this.streams.delete(sessionKey);
			const remaining = this.liveSessions.get(sessionKey);
			const orphaned = remaining?.state === "running" || remaining?.state === "suspended" && (!remaining.turn || remaining.turn.controller.signal.aborted);
			if (remaining && (!parentSessionId || signal.aborted && orphaned)) await this.disposeEntry(remaining);
		}
	}
	async *streamKernel(options, kernelId, parentSessionId, sessionId, sessionKey, retryCwd) {
		const owner = this.liveSessions.get(sessionKey);
		const latest = options.messages.at(-1);
		const current = this.deps.discovery.current?.(kernelId);
		const handedIndex = owner?.handedId ? options.messages.findLastIndex((m) => messageIdOf(m) === owner.handedId) : -1;
		const receipt = owner?.state === "suspended" && !owner.driverSession.dead && owner.cwd === this.deps.resolveCwd(parentSessionId) && latest?.role === "tool" && (owner.pendingToolCalls.has(latest.toolCallId) || owner.observerAcks.has(latest.toolCallId)) && current?.installed && canUseKernel(current) && current.executable === owner.openedWith.executable && current.authViaProvider === owner.openedWith.authViaProvider && !options.messages.slice(handedIndex + 1).some(isHumanUserMessage);
		const detected = receipt ? current : await this.deps.discovery.recheckAuth(kernelId, options.signal);
		options.signal?.throwIfAborted();
		if (!receipt && this.deps.discovery.current?.(kernelId) === detected) this.deps.onAuthChecked?.(detected);
		if (!detected.installed || !detected.executable) {
			if (owner) await this.disposeEntry(owner);
			throw new LlmError(`${KERNEL_META[kernelId].name} CLI is not installed. Choose it from Select kernel in a new conversation to install it automatically.`, "NO_ADAPTER");
		}
		if (detected.auth === "missing") {
			if (owner) await this.disposeEntry(owner);
			throw new LlmError(`${KERNEL_META[kernelId].name} 未登录，请在插件设置中重新登录后重试。`, "MISSING_CREDENTIAL");
		}
		if (!canUseKernel(detected)) {
			if (detected.authError === "network") throw new LlmError(`无法连接 ${KERNEL_META[kernelId].name} 服务，请检查网络或代理设置后重试，无需重新登录。`, "TRANSPORT");
			throw new LlmError(`无法确认 ${KERNEL_META[kernelId].name} 的登录状态，请在插件设置中重新检测后重试。`, "DISCOVERY_FAILED");
		}
		const cwd = this.deps.resolveCwd(parentSessionId);
		if (retryCwd !== void 0 && retryCwd !== cwd) throw LlmError.fromFailure({
			code: "LOCAL_AGENT_SESSION_LOST",
			message: "Working directory changed while recovering the conversation."
		});
		const systemPrompt = systemPromptOf(options.messages, options.system);
		const promptHash = promptHashOf(systemPrompt);
		const existing = this.liveSessions.get(sessionKey);
		let entry;
		let turn;
		let startNewTurn = true;
		let initialBlocks;
		let lastSentMessageId;
		let recoverSessionId;
		const wasSuspended = existing && (existing.state === "suspended" || existing.state === "idle" && existing.pendingToolCalls.size > 0);
		if (existing && wasSuspended && existing.cwd !== cwd) {
			if (options.messages.some((message) => message.role === "tool" && (existing.pendingToolCalls.has(message.toolCallId) || existing.observerAcks.has(message.toolCallId)))) {
				await this.disposeEntry(existing);
				throw LlmError.fromFailure({
					code: "LOCAL_AGENT_SESSION_LOST",
					message: "The working directory changed while waiting for a tool result."
				});
			}
		}
		if (existing && existing.cwd === cwd && (!existing.driverSession.dead || wasSuspended)) {
			if (existing.state === "running") throw new LlmError(`${KERNEL_META[kernelId].name} already has a turn running in this session.`, "INVALID_REQUEST");
			if (wasSuspended) {
				existing.refreshMcp?.(options);
				const active = existing.turn;
				const suspendedByActivity = existing.state === "suspended" && existing.suspension?.activity === true;
				const hasQueuedDone = () => active?.queue.some((event) => event.type === "done") === true;
				const imageContext = {
					supportsImages: existing.driverSession.supportsImages !== false,
					readImage: this.deps.readImage,
					resolveImagePath: this.deps.resolveImagePath,
					signal: options.signal
				};
				const baseId = active?.lastSentMessageId ?? existing.handedId ?? existing.record?.handedId;
				const baseIndex = baseId ? options.messages.findLastIndex((message) => messageIdOf(message) === baseId) : -1;
				let inputIndex = baseIndex;
				if (inputIndex < 0) inputIndex = options.messages.findLastIndex((message) => message.role === "assistant" || message.role === "tool" && (existing.observerAcks.has(message.toolCallId) || existing.pendingToolCalls.has(message.toolCallId)));
				const continuationUserMessages = [];
				const repliedMessages = assistantAnsweredMessages(options.messages);
				if (inputIndex >= 0) for (const message of options.messages.slice(inputIndex + 1)) {
					if (message.role !== "user" || isDshOnlyContext(message)) continue;
					if (isContextOnlyMessage(message)) stagePendingContext(existing, message);
					else if (!repliedMessages.get(message)) continuationUserMessages.push(message);
				}
				const dead = existing.driverSession.dead;
				const receipts = dead ? options.messages.slice(baseIndex + 1).filter((message) => !repliedMessages.get(message)) : options.messages;
				if (dead && existing.pendingToolCalls.size > 0) {
					const ids = new Set(receipts.flatMap((message) => message.role === "tool" ? [message.toolCallId] : []));
					if ([...existing.pendingToolCalls.keys()].some((id) => !ids.has(id))) throw new LlmError(`${KERNEL_META[kernelId].name} is waiting for a tool result.`, "INVALID_REQUEST");
				}
				const interrupt = !dead && existing.driverSession.interruptOnSteer === true && active !== void 0 && !active.finished && !active.error && !active.queue.some((event) => event.type === "done" || event.type === "error") && !active.controller.signal.aborted && continuationUserMessages.some((message) => sourceOf(message)?.kind === "user" && rawTurnBlocks(message.content).some((block) => block.type === "image" || block.text.trim() !== ""));
				let recipient = existing;
				if (dead || interrupt) {
					const pendingToolCalls = /* @__PURE__ */ new Map();
					for (const [id, call] of existing.pendingToolCalls) {
						const promptQuestions = call.kind === "question" ? call.promptQuestions ?? JSON.parse(call.arguments).questions : void 0;
						pendingToolCalls.set(id, {
							...call,
							promptQuestions,
							deliver: void 0,
							waiters: /* @__PURE__ */ new Set()
						});
					}
					recipient = {
						...existing,
						turn: void 0,
						pendingToolCalls,
						observerAcks: new Set(existing.observerAcks)
					};
				}
				if (interrupt) {
					this.cleanupTurnAborts(active);
					this.cancelActiveTurn(existing, active, /* @__PURE__ */ new Error("Interrupted by user input."), true);
					await active.promise;
					if (active.error && !existing.driverSession.dead) {
						await this.disposeEntry(existing);
						throw LlmError.fromFailure(failureOfError(active.error));
					}
					if (options.signal?.aborted || this.liveSessions.get(sessionKey) !== existing) {
						await this.disposeEntry(existing);
						throw new LlmError("Interrupted session closed before dispatch.", "ABORTED");
					}
				}
				const settled = await this.settleToolResults(recipient, receipts, imageContext);
				if (!settled.handled && settled.acknowledgedActivities === 0 && continuationUserMessages.length === 0) throw new LlmError(`${KERNEL_META[kernelId].name} is waiting for a tool result.`, "INVALID_REQUEST");
				const oldAlive = !existing.driverSession.dead && active !== void 0 && !active.finished && !hasQueuedDone();
				const settledLines = settled.settled.map((item) => `${item.name} → ${item.text === "" ? item.isError ? "failed" : "no result" : item.text}`);
				const settledText = settledLines.length > 0 ? `The calls that were waiting on the user are settled:\n\n${settledLines.join("\n")}\n\nContinue from where the turn stopped.` : void 0;
				const drainObserver = !interrupt && suspendedByActivity && settled.acknowledgedActivities > 0;
				const drainOnly = (drainObserver || settled.handled) && settledText === void 0 && continuationUserMessages.length === 0;
				const lastContinuationId = continuationUserMessages.length > 0 ? messageIdOf(continuationUserMessages.at(-1)) : settled.lastMessageId;
				if (dead && drainOnly && settled.handled) {
					await this.disposeEntry(existing);
					yield {
						type: "finish",
						reason: { kind: "stop" }
					};
					return;
				}
				if (existing.driverSession.dead && !drainOnly) {
					const id = existing.driverSession.id;
					const binding = this.deps.sessionStore?.get(sessionId, kernelId);
					await this.disposeEntry(existing);
					if (!id || existing.driverSession.idConfirmed === false || binding?.cliSessionId !== id || binding.cwd !== cwd) throw LlmError.fromFailure({
						code: "LOCAL_AGENT_SESSION_LOST",
						message: "Cannot recover the original local kernel session."
					});
					recoverSessionId = id;
					initialBlocks = active?.pendingBlocks.flat() ?? [];
					if (settledText !== void 0) initialBlocks.push({
						type: "text",
						text: settledText
					});
					for (const message of continuationUserMessages) initialBlocks.push(...await resolveMessageBlocks(message, imageContext, repliedMessages));
					lastSentMessageId = lastContinuationId;
				} else if (active !== void 0 && (oldAlive || drainOnly)) {
					this.attachTurnAbort(existing, active, options.signal);
					existing.state = "running";
					existing.suspension = void 0;
					this.scheduleIdleClose(existing);
					entry = existing;
					turn = active;
					startNewTurn = false;
					const markHanded = (id) => {
						if (!id) return;
						active.lastSentMessageId = id;
						if (!active.pendingBlocks.length) this.updateRecord(existing, { handedId: id });
					};
					if (continuationUserMessages.length > 0) {
						const steerBlocks = [];
						if (settledText !== void 0) {
							active.continuation = settledText;
							active.continuationHadOutput = false;
						}
						steerBlocks.push(...this.consumePendingContext(existing));
						for (const message of continuationUserMessages) {
							const resolved = await resolveMessageBlocks(message, imageContext, repliedMessages);
							if (resolved.length > 0) steerBlocks.push(...resolved);
						}
						const merged = mergeDriverTextBlocks(steerBlocks);
						if (merged.length > 0) {
							if (!active.pendingBlocks.length && await this.trySteer(existing, active, merged, options.signal)) markHanded(lastContinuationId);
							else {
								active.pendingBlocks.push(merged);
								if (lastContinuationId) active.lastSentMessageId = lastContinuationId;
							}
						} else if (settledText !== void 0) {
							markHanded(lastContinuationId);
							active.continuation = settledText;
							active.continuationHadOutput = false;
						}
					} else if (settledText !== void 0) {
						markHanded(lastContinuationId);
						active.continuation = settledText;
						active.continuationHadOutput = false;
					}
				} else if (active !== void 0 && (drainObserver || !active.finished)) {
					if (!drainObserver) active.queue.splice(0, active.queue.findIndex((event) => event.type === "done"));
					this.attachTurnAbort(existing, active, options.signal);
					existing.state = "running";
					existing.suspension = void 0;
					this.scheduleIdleClose(existing);
					entry = existing;
					turn = active;
					startNewTurn = false;
					const replacementBlocks = [];
					if (settledText !== void 0) replacementBlocks.push({
						type: "text",
						text: settledText
					});
					replacementBlocks.push(...this.consumePendingContext(existing));
					for (const message of continuationUserMessages) {
						const resolved = await resolveMessageBlocks(message, imageContext, repliedMessages);
						if (resolved.length > 0) replacementBlocks.push(...resolved);
					}
					const merged = mergeDriverTextBlocks(replacementBlocks);
					if (merged.length > 0) {
						active.replacementBlocks = mergeDriverTextBlocks([...active.replacementBlocks ?? [], ...merged]);
						if (lastContinuationId) {
							active.replacementHandedId = lastContinuationId;
							active.lastSentMessageId = lastContinuationId;
						}
					}
				} else {
					const detachedBlocks = [];
					if (active !== void 0) {
						this.cleanupTurnAborts(active);
						active.queue.length = 0;
						active.continuation = void 0;
						detachedBlocks.push(...active.pendingBlocks.splice(0).flat());
						detachedBlocks.push(...active.replacementBlocks ?? []);
						existing.turn = void 0;
					}
					const blocks = [];
					if (settledText !== void 0) blocks.push({
						type: "text",
						text: settledText
					});
					blocks.push(...detachedBlocks);
					if (settled.handled || continuationUserMessages.length > 0 || detachedBlocks.length > 0) {
						blocks.push(...this.consumePendingContext(existing));
						for (const message of continuationUserMessages) {
							const resolved = await resolveMessageBlocks(message, imageContext, repliedMessages);
							if (resolved.length > 0) blocks.push(...resolved);
						}
					}
					const merged = mergeDriverTextBlocks(blocks);
					if (merged.length === 0) {
						const lastMessage = options.messages.at(-1);
						const lastId = lastMessage ? messageIdOf(lastMessage) : void 0;
						this.updateRecord(existing, {
							pendingContext: existing.pendingContext,
							...lastId ? { handedId: lastId } : {}
						});
						existing.state = "idle";
						this.scheduleIdleClose(existing);
						yield {
							type: "finish",
							reason: { kind: "stop" }
						};
						return;
					}
					if (lastContinuationId) lastSentMessageId = lastContinuationId;
					entry = existing;
					initialBlocks = merged;
				}
			} else {
				if (existing.idleTimer) clearTimeout(existing.idleTimer);
				existing.idleTimer = void 0;
				const nextToolsSig = this.currentMcpToolSignature(sessionId, options);
				const promptChanged = existing.systemPrompt !== systemPrompt;
				const toolsChanged = nextToolsSig !== void 0 && nextToolsSig !== (existing.mcpToolsSig ?? "") && (nextToolsSig !== "" || existing.mcp !== void 0);
				if (promptChanged || toolsChanged) await this.disposeEntry(existing);
				else {
					existing.refreshMcp?.(options);
					entry = existing;
				}
			}
		} else if (existing) await this.disposeEntry(existing);
		let needsReplay = false;
		let previousCursor;
		let openedResume;
		if (!entry) {
			const binding = parentSessionId ? this.deps.sessionStore?.get(sessionId, kernelId) : void 0;
			const moved = Boolean(binding?.cwd && binding.cwd !== cwd);
			const stored = moved ? void 0 : binding;
			previousCursor = stored?.handedId;
			const resumeId = stored?.cliSessionId;
			if (retryCwd !== void 0 && resumeId) throw LlmError.fromFailure({
				code: "LOCAL_AGENT_SESSION_LOST",
				message: "Session binding changed during recovery."
			});
			const forkFromId = resumeId || moved || retryCwd !== void 0 ? void 0 : this.findForkSource(parentSessionId, kernelId, cwd, options.messages);
			let createdEntry;
			const mcpPrep = await this.prepareMcp(sessionId, options, () => {
				if (!createdEntry) throw new Error("MCP tool call arrived before the local kernel session was ready.");
				return createdEntry;
			});
			const driver = driverFor(kernelId);
			try {
				options.signal?.throwIfAborted();
				mcpPrep.server?.closeAdmission();
				const driverSession = await driver.openSession(detected.executable, {
					cwd,
					...options.model && options.model !== "default" ? { model: options.model } : {},
					...!parentSessionId ? { ephemeral: true } : {},
					...resumeId ? { resumeId } : {},
					...recoverSessionId ? { resumeOnly: true } : {},
					...forkFromId ? { forkFromId } : {},
					permissionMode: this.deps.resolvePermissionMode(parentSessionId),
					approvalPolicy: this.deps.resolveApprovalPolicy(parentSessionId),
					signal: options.signal ?? new AbortController().signal,
					...systemPrompt ? { systemPrompt } : {},
					systemPromptChanged: Boolean(resumeId && systemPrompt && stored?.promptHash !== promptHash),
					...mcpPrep.config ? { mcp: mcpPrep.config } : {}
				});
				if (options.signal?.aborted) {
					await driverSession.close().catch(() => {});
					options.signal.throwIfAborted();
				}
				createdEntry = {
					sessionKey,
					sessionId,
					kernelId,
					cwd,
					driverSession,
					openedWith: detected,
					record: stored,
					...mcpPrep.server ? { mcp: mcpPrep.server } : {},
					...mcpPrep.refresh ? { refreshMcp: mcpPrep.refresh } : {},
					...mcpPrep.signature ? { mcpToolsSig: mcpPrep.signature } : {},
					systemPrompt,
					state: "idle",
					pendingToolCalls: /* @__PURE__ */ new Map(),
					observerAcks: /* @__PURE__ */ new Set(),
					pendingContext: stored?.pendingContext?.filter((item) => item.kind !== "runtime-context" && item.kind !== "skill-catalog") ?? [],
					...stored?.handedId ? { handedId: stored.handedId } : {},
					...stored?.context !== void 0 ? { context: stored.context } : {},
					...stored?.compactions !== void 0 ? { compactions: stored.compactions } : {}
				};
				if (moved) this.deps.sessionStore?.delete(sessionId, kernelId);
				this.liveSessions.set(sessionKey, createdEntry);
				entry = createdEntry;
				const resumeMismatch = Boolean(resumeId && driverSession.id !== resumeId);
				const resumeDropped = Boolean(resumeId) && (driverSession.resumed !== true || resumeMismatch);
				if (!resumeDropped && driverSession.resumed && !driverSession.forked) openedResume = resumeId;
				needsReplay = resumeDropped || driverSession.resumed !== true && driverSession.forked !== true;
				const idConfirmed = driverSession.idConfirmed !== false;
				const priorSize = stored?.context?.size;
				this.updateRecord(entry, {
					route: kernelId,
					cwd,
					...idConfirmed ? { cliSessionId: driverSession.id } : resumeDropped ? { cliSessionId: void 0 } : {},
					...resumeDropped ? {
						handedId: void 0,
						compactions: 0,
						context: priorSize !== void 0 ? { size: priorSize } : void 0,
						promptHash: void 0
					} : needsReplay ? { handedId: void 0 } : stored?.handedId ? { handedId: stored.handedId } : {},
					...resumeDropped ? { effort: void 0 } : {}
				});
			} catch (error) {
				await mcpPrep.server?.close().catch(() => {});
				throw error;
			}
		}
		if (!entry) throw new LlmError(`${KERNEL_META[kernelId].name} session could not be opened.`, "NO_ADAPTER");
		if (recoverSessionId && existing && initialBlocks) {
			const resumed = entry.driverSession;
			if (resumed.resumed !== true || resumed.idConfirmed === false || resumed.id !== recoverSessionId || resumed.kernelId !== kernelId || resumed.cwd !== cwd || this.deps.resolveCwd(parentSessionId) !== cwd) {
				await this.disposeEntry(entry);
				throw LlmError.fromFailure({
					code: "LOCAL_AGENT_SESSION_LOST",
					message: "The original local kernel session could not be resumed."
				});
			}
			entry.pendingContext = existing.pendingContext;
			initialBlocks = mergeDriverTextBlocks([...this.consumePendingContext(entry), ...initialBlocks]);
		}
		if (typeof entry.driverSession.supportsImages === "boolean") this.imageCapabilities.set(kernelId, entry.driverSession.supportsImages);
		const replyContext = {
			supportsImages: entry.driverSession.supportsImages !== false,
			readImage: this.deps.readImage,
			resolveImagePath: this.deps.resolveImagePath,
			signal: options.signal
		};
		const declaredTools = new Set((options.tools ?? []).map((tool) => tool.name));
		const activityDeclared = this.deps.activityToolAvailable?.(sessionId) === true && (declaredTools.has("third_kernel_activity") || declaredTools.has("run_code"));
		const declaredAskTool = options.tools?.find((tool) => tool.name === "ask_user_question");
		const bridgedAskTool = !declaredAskTool && declaredTools.has("run_code") ? this.mcpToolsFor(sessionId, options)?.find((tool) => tool.name === "ask_user_question") : void 0;
		const questionTimeoutSupported = schemaHasProperty(declaredAskTool?.parameters ?? bridgedAskTool?.inputSchema, "timeout");
		const startActiveTurn = (target, blocks, handed, staged) => {
			options.signal?.throwIfAborted();
			if (this.liveSessions.get(sessionKey) !== target) throw new LlmError("Local kernel session closed before dispatch.", "ABORTED");
			target.mcp?.openAdmission();
			const controller = new AbortController();
			const activeTurn = {
				queue: [],
				finished: false,
				promise: Promise.resolve(),
				controller,
				abortCleanups: [],
				pendingBlocks: [],
				activityCalls: /* @__PURE__ */ new Map(),
				completedActivityIds: /* @__PURE__ */ new Set(),
				...handed ? { lastSentMessageId: handed } : {},
				...promptHash ? { promptHash } : {},
				...options.model ? { model: options.model } : {},
				...options.reasoningEffort ? { effort: String(options.reasoningEffort) } : {}
			};
			const notice = (text) => {
				if (target.turn === activeTurn && !activeTurn.finished) {
					activeTurn.queue.push({
						type: "notice",
						text
					});
					activeTurn.wake?.();
				}
			};
			const rejectPermission = (event) => permissionOptionOf(event.options, "reject") ?? null;
			const activityView = (event) => ({
				kernel: kernelId,
				kind: event.kind,
				name: event.name,
				title: clipActivityText(event.title, 300) ?? event.name,
				...event.detail !== void 0 ? { detail: clipActivityText(event.detail, 4e3) } : {},
				...event.command !== void 0 ? { command: clipActivityText(event.command, 4e3) } : {},
				...event.cwd !== void 0 ? { cwd: event.cwd } : {}
			});
			const startActivity = (event) => {
				const existing = activeTurn.activityCalls.get(event.id);
				if (existing) return existing;
				if (activeTurn.completedActivityIds.has(event.id)) return void 0;
				const begin = this.deps.beginActivityCall;
				if (!begin || !activityDeclared) return void 0;
				const dshCallId = `tk-${randomUUID()}`;
				let handle;
				try {
					handle = begin(sessionId, dshCallId, () => {
						this.cancelActiveTurn(target, activeTurn, /* @__PURE__ */ new Error("DSH cancelled the kernel activity card."));
					});
				} catch {
					return;
				}
				const view = activityView(event);
				const pending = {
					driverId: event.id,
					dshCallId,
					handle,
					view
				};
				activeTurn.activityCalls.set(event.id, pending);
				target.observerAcks.add(dshCallId);
				activeTurn.queue.push({
					type: "tool-call",
					id: dshCallId,
					name: KERNEL_ACTIVITY_TOOL_NAME,
					arguments: JSON.stringify({
						activityId: dshCallId,
						kernel: kernelId,
						kind: view.kind,
						name: view.name,
						title: view.title,
						...view.detail !== void 0 ? { detail: view.detail } : {},
						...view.command !== void 0 ? { command: view.command } : {},
						...view.cwd !== void 0 ? { cwd: view.cwd } : {}
					}),
					origin: "activity"
				});
				activeTurn.wake?.();
				return pending;
			};
			const pushActivity = (event) => {
				if (event.team) return;
				if (event.phase === "started") {
					startActivity(event);
					return;
				}
				if (activeTurn.completedActivityIds.has(event.id)) return;
				const pending = activeTurn.activityCalls.get(event.id) ?? startActivity(event);
				if (!pending) return;
				const view = activityView(event);
				pending.handle.complete({
					status: event.failed === true ? "failed" : "completed",
					kernel: kernelId,
					kind: pending.view.kind,
					name: pending.view.name,
					title: view.title,
					...view.detail !== void 0 ? { detail: view.detail } : {},
					...view.command !== void 0 ? { command: view.command } : {},
					...view.cwd !== void 0 ? { cwd: view.cwd } : {},
					...event.output !== void 0 ? { output: clipActivityText(event.output, 6e3) } : {},
					...event.exitCode !== void 0 ? { exitCode: event.exitCode } : {},
					...event.durationMs !== void 0 ? { durationMs: event.durationMs } : {}
				});
				activeTurn.completedActivityIds.add(event.id);
				activeTurn.activityCalls.delete(event.id);
			};
			let dispatched = false;
			activeTurn.requestBoundary = () => {
				if (target.state === "suspended") {
					this.releaseObservers(activeTurn);
					return;
				}
				activeTurn.boundaryPending = true;
				if (!dispatched || target.state !== "running" || target.observerAcks.size || target.pendingToolCalls.size) return;
				pushActivity({
					type: "tool",
					id: randomUUID(),
					phase: "completed",
					kind: "other",
					name: "steer_checkpoint",
					title: "收到插话，交由下一步处理"
				});
			};
			const queueQuestion = (event) => {
				if (event.questions.length === 0 || activeTurn.controller.signal.aborted || target.turn !== activeTurn) {
					event.reply(null);
					return;
				}
				if (event.questions.some((question) => question.isSecret)) {
					notice("此问题需要保密输入，无法通过普通对话安全收集。请在对应 CLI 中完成。");
					event.reply(null);
					return;
				}
				const ids = new Set(event.questions.map((question) => question.id));
				if (!declaredAskTool && !bridgedAskTool || ids.size !== event.questions.length || ids.has("") || event.questions.some((question) => !question.question.trim())) {
					const lines = event.questions.flatMap((question) => [question.question || question.header || event.title || "请补充信息", ...(question.options ?? []).map((option) => `- ${option.label}${option.description ? `：${option.description}` : ""}`)]);
					notice(`当前无法显示提问卡片，请在对话中直接回复：\n${lines.join("\n")}`);
					event.reply(null);
					return;
				}
				const args = {
					questions: event.questions.map((question) => ({
						id: question.id,
						question: question.question,
						...question.header !== void 0 ? { header: question.header } : {},
						...question.options !== void 0 ? { options: question.options.map((option) => ({
							label: option.label,
							...option.description !== void 0 ? { description: option.description } : {}
						})) } : {},
						...question.multiSelect !== void 0 ? { multi_select: question.multiSelect } : {}
					})),
					...questionTimeoutSupported ? { timeout: -1 } : {}
				};
				const argsJson = JSON.stringify(args);
				const dshCallId = `tk-${randomUUID()}`;
				const pending = {
					dshCallId,
					name: "ask_user_question",
					arguments: argsJson,
					argsKey: stableArgsKey(args),
					waiters: /* @__PURE__ */ new Set(),
					kind: "question",
					...event.continuation === "prompt" ? { promptQuestions: event.questions } : {},
					deliver: (result) => event.reply(askUserQuestionAnswers(result, ids)),
					settled: false
				};
				target.pendingToolCalls.set(dshCallId, pending);
				activeTurn.queue.push({
					type: "tool-call",
					id: dshCallId,
					name: "ask_user_question",
					arguments: argsJson,
					origin: "question"
				});
				activeTurn.wake?.();
			};
			const push = (event) => {
				if (target.turn !== activeTurn || activeTurn.finished || controller.signal.aborted) {
					if (event.type === "permission" || event.type === "question") event.reply(null);
					return;
				}
				if (event.type === "models") {
					this.deps.onModelsDiscovered?.(kernelId, event.models, event);
					return;
				}
				if (event.type === "accepted") {
					dispatched = true;
					if (activeTurn.boundaryPending) activeTurn.requestBoundary?.();
					if (event.turnId !== void 0 && activeTurn.turnTag !== void 0 && event.turnId !== activeTurn.turnTag) for (let i = activeTurn.queue.length - 1; i >= 0; i--) {
						const queuedTag = activeTurn.queue[i] ? eventTurnId(activeTurn.queue[i]) : void 0;
						if (queuedTag !== void 0 && queuedTag !== event.turnId) activeTurn.queue.splice(i, 1);
					}
					activeTurn.turnTag = event.turnId;
					if (event.turnId) activeTurn.confirmDelivery?.();
					this.scheduleIdleClose(target);
					return;
				}
				if (event.type === "session-id") {
					activeTurn.confirmDelivery?.();
					this.updateRecord(target, { cliSessionId: event.id });
					this.scheduleIdleClose(target);
					return;
				}
				const eventTag = eventTurnId(event);
				if (eventTag !== void 0) {
					if (activeTurn.turnTag === void 0) activeTurn.turnTag = eventTag;
					else if (eventTag !== activeTurn.turnTag) {
						if (event.type === "permission" || event.type === "question") event.reply(null);
						return;
					}
				}
				if (event.type === "idle" || event.type === "status") {
					if (event.type === "idle" && activeTurn.retrySteerOnIdle) {
						activeTurn.queue.push(event);
						activeTurn.wake?.();
					}
					if (event.type === "status" && event.warning && event.text.trim()) notice(event.text);
					this.scheduleIdleClose(target);
					return;
				}
				if (event.type === "text" || event.type === "thought" || event.type === "tool" || event.type === "question" || event.type === "permission" || event.type === "usage" || event.type === "done") {
					if (!dispatched && activeTurn.boundaryPending && (event.type === "text" || event.type === "thought")) {
						dispatched = true;
						activeTurn.requestBoundary?.();
					}
					dispatched = true;
					activeTurn.confirmDelivery?.();
				}
				if (event.type === "context") {
					const previous = target.context ?? target.record?.context;
					const size = event.size ?? previous?.size;
					const next = {
						...event.used !== void 0 ? { used: event.used } : previous?.used !== void 0 ? { used: previous.used } : {},
						...size !== void 0 ? { size } : {},
						...event.stale !== void 0 ? { stale: event.stale } : {}
					};
					if (target.compaction && (event.used !== void 0 || event.size !== void 0)) target.compaction.reportedDuring = true;
					this.updateRecord(target, { context: next });
					this.scheduleIdleClose(target);
					return;
				}
				if (event.type === "compaction") {
					if (event.status === "failed") {
						const during = target.compaction;
						target.compaction = void 0;
						if (during && !during.reportedDuring) this.updateRecord(target, { context: during.before });
					} else if (event.status === "started" && !target.compaction) {
						const prior = target.context ?? target.record?.context;
						target.compaction = {
							...prior !== void 0 ? { before: { ...prior } } : {},
							reportedDuring: false
						};
						this.updateRecord(target, { context: {
							...prior ?? {},
							stale: true
						} });
					} else if (event.status === "completed") {
						const during = target.compaction;
						target.compaction = void 0;
						const reportedDuring = during?.reportedDuring === true;
						const currentContext = target.context ?? target.record?.context;
						this.updateRecord(target, {
							compactions: (target.compactions ?? target.record?.compactions ?? 0) + 1,
							...reportedDuring ? {} : { context: {
								...currentContext ?? {},
								stale: true
							} }
						});
						if (target.pendingContext.length > 0) {
							target.pendingContext = target.pendingContext.filter((entry) => ![
								"context-snapshot",
								"snapshot",
								"bot-memory",
								"memory-update",
								"memory-recall"
							].includes(entry.kind ?? entry.key ?? ""));
							this.updateRecord(target, { pendingContext: target.pendingContext });
						}
					}
					this.scheduleIdleClose(target);
					return;
				}
				if (event.type === "permission") {
					const presetDecision = () => {
						const modeNow = this.deps.resolvePermissionMode(parentSessionId);
						const preset = presetPermissionAnswer(modeNow, event);
						if (preset === void 0) return void 0;
						return {
							reply: preset,
							...modeNow === "read-only" && event.changes === true ? { notice: `▸ Blocked in read-only mode: ${event.title}` } : {}
						};
					};
					const decision = presetDecision();
					if (decision !== void 0) {
						if (decision.notice !== void 0) notice(decision.notice);
						event.reply(decision.reply);
						this.scheduleIdleClose(target);
						return;
					}
					if (this.deps.resolveApprovalPolicy(parentSessionId) === "never") {
						notice(`▸ Blocked by approval policy (never): ${event.title}`);
						event.reply(rejectPermission(event));
						this.scheduleIdleClose(target);
						return;
					}
					if (!event.options.some((option) => option.kind === "allow_once")) {
						event.reply(rejectPermission(event));
						this.scheduleIdleClose(target);
						return;
					}
					if (!this.deps.requestApproval) {
						notice(`▸ Approval service unavailable: ${event.title}`);
						event.reply(rejectPermission(event));
						this.scheduleIdleClose(target);
						return;
					}
					const requestedTurn = activeTurn.turnTag;
					this.deps.requestApproval({
						sessionId,
						title: event.title,
						detail: event.detail,
						signal: controller.signal
					}).then((outcome) => {
						if (controller.signal.aborted || target.turn !== activeTurn || activeTurn.finished || requestedTurn !== activeTurn.turnTag) {
							event.reply(null);
							return;
						}
						if (this.deps.resolvePermissionMode(parentSessionId) === "read-only" && event.changes === true) {
							notice(`▸ Blocked in read-only mode: ${event.title}`);
							event.reply(rejectPermission(event));
							return;
						}
						if (this.deps.resolveApprovalPolicy(parentSessionId) === "never") {
							notice(`▸ Blocked by approval policy (never): ${event.title}`);
							event.reply(rejectPermission(event));
							return;
						}
						if (outcome === "allowed-once") {
							const allow = grantAllowOption(event.options);
							if (allow === null) {
								notice(`▸ Approval service unavailable: ${event.title}`);
								event.reply(rejectPermission(event));
							} else event.reply(allow);
							return;
						}
						if (outcome === "rejected") notice(`▸ Declined by user: ${event.title}`);
						else if (outcome === "cancelled") notice(`▸ Approval cancelled: ${event.title}`);
						else notice(`▸ Approval service unavailable: ${event.title}`);
						event.reply(rejectPermission(event));
					}).catch((error) => {
						const message = error instanceof Error ? error.message : String(error);
						notice(`▸ Approval request failed: ${event.title}: ${message}`);
						event.reply(rejectPermission(event));
					});
					this.scheduleIdleClose(target);
					return;
				}
				if (event.type === "tool") {
					pushActivity(event);
					this.scheduleIdleClose(target);
					return;
				}
				if (event.type === "question") {
					queueQuestion(event);
					this.scheduleIdleClose(target);
					return;
				}
				if (event.type === "done") this.settleTurnActivities(activeTurn, event.stopReason === "cancelled");
				else if (event.type === "error") this.settleTurnActivities(activeTurn, true);
				activeTurn.queue.push(event);
				this.scheduleIdleClose(target);
				activeTurn.wake?.();
			};
			target.turn = activeTurn;
			target.state = "running";
			this.scheduleIdleClose(target);
			this.attachTurnAbort(target, activeTurn, options.signal);
			const run = async () => {
				const deliveryId = activeTurn.lastSentMessageId;
				activeTurn.confirmDelivery = () => {
					if (target.turn !== activeTurn || activeTurn.finished) return;
					activeTurn.confirmDelivery = void 0;
					if (staged?.size) target.pendingContext = target.pendingContext.filter((item) => !staged.has(item));
					this.updateRecord(target, {
						...deliveryId ? { handedId: deliveryId } : {},
						...staged?.size ? { pendingContext: target.pendingContext } : {},
						promptHash: activeTurn.promptHash,
						...activeTurn.model ? { model: activeTurn.model } : {},
						...activeTurn.effort ? { effort: activeTurn.effort } : {}
					});
				};
				await target.driverSession.runTurn({
					blocks,
					systemPrompt,
					model: options.model,
					reasoningEffort: options.reasoningEffort ? String(options.reasoningEffort) : void 0,
					cwd,
					permissionMode: this.deps.resolvePermissionMode(parentSessionId),
					approvalPolicy: this.deps.resolveApprovalPolicy(parentSessionId),
					signal: controller.signal
				}, push);
			};
			activeTurn.promise = run().catch((error) => {
				if (!activeTurn.error) activeTurn.error = error instanceof Error ? error : new Error(String(error));
				this.settleTurnActivities(activeTurn, true);
			}).finally(() => {
				activeTurn.finished = true;
				this.settleTurnActivities(activeTurn, false);
				activeTurn.wake?.();
			});
			return activeTurn;
		};
		if (startNewTurn) {
			let blocks = initialBlocks ?? [];
			let staged;
			if (initialBlocks === void 0) {
				const handedId = entry.handedId ?? entry.record?.handedId;
				const handedIndex = handedId ? options.messages.findIndex((message) => messageIdOf(message) === handedId) : -1;
				if (needsReplay || handedIndex < 0) {
					const previousIndex = previousCursor ? options.messages.findLastIndex((message) => messageIdOf(message) === previousCursor) : -1;
					const current = latestUnansweredUserTurn(options.messages, previousIndex);
					for (const message of options.messages.slice(current ? current.start + 1 : previousIndex + 1)) if (isContextOnlyMessage(message)) stagePendingContext(entry, message);
					if (current) {
						const replay = needsReplay || entry.driverSession.forked !== true || handedId !== void 0;
						blocks = await buildTurnBlocks(options.messages, current, replay, replyContext, entry.pendingContext);
						lastSentMessageId = messageIdOf(options.messages[current.index]);
					}
				} else {
					const repliedMessages = assistantAnsweredMessages(options.messages, true);
					for (const message of options.messages.slice(handedIndex + 1)) {
						if (message.role !== "user" || isDshOnlyContext(message)) continue;
						if (isContextOnlyMessage(message)) {
							stagePendingContext(entry, message);
							continue;
						}
						if (repliedMessages.get(message)) continue;
						const resolved = await resolveMessageBlocks(message, replyContext, repliedMessages);
						if (resolved.length > 0) {
							blocks.push(...resolved);
							lastSentMessageId = messageIdOf(message) ?? lastSentMessageId;
						}
					}
				}
				if (blocks.length > 0 && entry.pendingContext.length > 0) {
					staged = new Set(entry.pendingContext);
					this.updateRecord(entry, { pendingContext: [...staged] });
					blocks.unshift({
						type: "text",
						text: entry.pendingContext.map((item) => item.text).join("\n")
					});
				}
				blocks = mergeDriverTextBlocks(blocks);
			}
			if (blocks.length === 0) {
				const lastMessage = options.messages.at(-1);
				const lastId = lastMessage && messageIdOf(lastMessage);
				this.updateRecord(entry, {
					pendingContext: entry.pendingContext,
					...lastId ? { handedId: lastId } : {}
				});
				this.scheduleIdleClose(entry);
				yield {
					type: "finish",
					reason: { kind: "stop" }
				};
				return;
			}
			turn = startActiveTurn(entry, blocks, lastSentMessageId, staged);
		}
		if (!turn) throw new LlmError(`${KERNEL_META[kernelId].name} has no active turn.`, "INVALID_REQUEST");
		let activeTurn = turn;
		let blockIndex = 0;
		let textIdx = -1;
		let textBuf = "";
		let textBlockId;
		let thinkIdx = -1;
		let thinkBuf = "";
		let thinkBlockId;
		let emittedFinish = false;
		let suspended = false;
		let mergedUsage;
		const runCodeTool = options.tools?.find((tool) => tool.name === "run_code");
		const runCodeParameters = runCodeTool?.parameters;
		const runCodeProperties = runCodeParameters && typeof runCodeParameters === "object" ? runCodeParameters.properties : void 0;
		const runCodeTimeoutMs = runCodeProperties?.timeoutMs !== void 0 ? 6e5 : void 0;
		const codeDescription = (runCodeProperties?.code)?.description;
		const functionBody = /body of an async/i.test(codeDescription ?? runCodeTool?.description ?? "");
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
			textBlockId = void 0;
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
			thinkBlockId = void 0;
			return chunk;
		};
		try {
			if (this.deps.hasPendingSteer?.(sessionId)) this.requestSteerBoundary(sessionId, kernelId);
			while (true) {
				if (activeTurn.controller.signal.aborted && !activeTurn.error) {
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
					if (activeTurn.finished) {
						if (activeTurn.error || !activeTurn.pendingBlocks.length || activeTurn.controller.signal.aborted) break;
						activeTurn.queue.push({ type: "done" });
						continue;
					}
					await new Promise((resolve) => {
						activeTurn.wake = resolve;
					});
					activeTurn.wake = void 0;
					continue;
				}
				const event = activeTurn.queue.shift();
				if (event.type === "idle" && activeTurn.retrySteerOnIdle && activeTurn.pendingBlocks.length) {
					activeTurn.retrySteerOnIdle = false;
					const queued = mergeDriverTextBlocks(activeTurn.pendingBlocks.flat());
					if (await this.trySteer(entry, activeTurn, queued, options.signal)) {
						activeTurn.pendingBlocks.length = 0;
						if (activeTurn.lastSentMessageId) this.updateRecord(entry, { handedId: activeTurn.lastSentMessageId });
					}
				} else if (event.type === "text") {
					if (activeTurn.continuation !== void 0) activeTurn.continuationHadOutput = true;
					if (textIdx !== -1 && event.blockId !== textBlockId) {
						const closedText = closeText();
						if (closedText) yield closedText;
					}
					const closedThink = closeThink();
					if (closedThink) yield closedThink;
					if (textIdx === -1) {
						textIdx = blockIndex++;
						textBlockId = event.blockId;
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
				} else if (event.type === "notice") {
					const closedThink = closeThink();
					if (closedThink) yield closedThink;
					const closedText = closeText();
					if (closedText) yield closedText;
					const index = blockIndex++;
					const text = event.text.endsWith("\n") ? event.text : `${event.text}\n`;
					yield {
						type: "block-start",
						index,
						blockType: "text"
					};
					yield {
						type: "text-delta",
						index,
						text
					};
					yield {
						type: "block-end",
						index,
						block: {
							type: "text",
							text
						}
					};
				} else if (event.type === "thought") {
					if (activeTurn.continuation !== void 0) activeTurn.continuationHadOutput = true;
					if (thinkIdx !== -1 && event.blockId !== thinkBlockId) {
						const closedThought = closeThink();
						if (closedThought) yield closedThought;
					}
					const closedText = closeText();
					if (closedText) yield closedText;
					if (thinkIdx === -1) {
						thinkIdx = blockIndex++;
						thinkBlockId = event.blockId;
						yield {
							type: "block-start",
							index: thinkIdx,
							blockType: "reasoning"
						};
					}
					thinkBuf += event.text;
					yield {
						type: "reasoning-delta",
						index: thinkIdx,
						text: event.text
					};
				} else if (event.type === "usage") {
					mergedUsage = mergeTokenUsage(mergedUsage, event.usage);
					yield {
						type: "usage",
						usage: mergedUsage
					};
				} else if (event.type === "tool-call") {
					if (activeTurn.continuation !== void 0) activeTurn.continuationHadOutput = true;
					let toolEvents = [event];
					await new Promise((resolve) => {
						let done = false;
						let timer;
						const finish = () => {
							if (done) return;
							done = true;
							clearTimeout(timer);
							activeTurn.controller.signal.removeEventListener("abort", finish);
							resolve();
						};
						timer = setTimeout(finish, TOOL_CALL_BATCH_WINDOW_MS);
						if (activeTurn.controller.signal.aborted) finish();
						else activeTurn.controller.signal.addEventListener("abort", finish, { once: true });
					});
					if (activeTurn.controller.signal.aborted) {
						for (let i = activeTurn.queue.length - 1; i >= 0; i--) if (activeTurn.queue[i]?.type === "tool-call") activeTurn.queue.splice(i, 1);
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
					toolEvents = toolEvents.filter((tool) => tool.origin !== "mcp" || entry.pendingToolCalls.has(tool.id));
					if (!toolEvents.length) continue;
					for (const toolEvent of toolEvents) {
						const index = blockIndex++;
						const id = toolEvent.id;
						const wrapped = wrapToolCallForPtc(toolEvent, declaredTools, runCodeTimeoutMs, functionBody);
						yield {
							type: "block-start",
							index,
							blockType: "tool-call"
						};
						yield {
							type: "tool-call-delta",
							index,
							id,
							name: wrapped.name,
							argumentsDelta: wrapped.argsJson
						};
						yield {
							type: "block-end",
							index,
							block: {
								type: "tool-call",
								id,
								name: wrapped.name,
								arguments: wrapped.argsJson
							}
						};
					}
					entry.state = "suspended";
					if (activeTurn.boundaryPending) {
						activeTurn.boundaryPending = false;
						this.releaseObservers(activeTurn);
					}
					entry.suspension = {
						host: toolEvents.some((tool) => tool.origin !== "activity"),
						activity: toolEvents.some((tool) => tool.origin === "activity")
					};
					suspended = true;
					emittedFinish = true;
					yield {
						type: "finish",
						reason: { kind: "tool-calls" }
					};
					return;
				} else if (event.type === "error") {
					this.settleTurnActivities(activeTurn, true);
					const closedThink = closeThink();
					if (closedThink) yield closedThink;
					const closedText = closeText();
					if (closedText) yield closedText;
					emittedFinish = true;
					yield {
						type: "finish",
						reason: event.code === "ABORTED" ? {
							kind: "aborted",
							failure: {
								code: "ABORTED",
								message: event.message
							}
						} : {
							kind: "error",
							failure: failureOfError({
								...event,
								code: event.code ?? "LOCAL_AGENT_ERROR"
							})
						}
					};
					return;
				} else if (event.type === "done") {
					this.settleTurnActivities(activeTurn, event.stopReason === "cancelled");
					if (event.stopReason !== "cancelled" && activeTurn.pendingBlocks.length > 0) {
						const queued = activeTurn.pendingBlocks.splice(0).flat();
						if (activeTurn.continuation !== void 0 && !activeTurn.continuationHadOutput) queued.unshift({
							type: "text",
							text: activeTurn.continuation
						});
						activeTurn.replacementBlocks = mergeDriverTextBlocks([...queued, ...activeTurn.replacementBlocks ?? []]);
						activeTurn.continuation = void 0;
					}
					if (event.stopReason !== "cancelled" && activeTurn.replacementBlocks !== void 0) {
						const nextBlocks = activeTurn.replacementBlocks;
						const handed = activeTurn.replacementHandedId ?? activeTurn.lastSentMessageId;
						activeTurn.replacementBlocks = void 0;
						activeTurn.replacementHandedId = void 0;
						await activeTurn.promise.catch(() => void 0);
						this.cleanupTurnAborts(activeTurn);
						const closedThink = closeThink();
						if (closedThink) yield closedThink;
						const closedText = closeText();
						if (closedText) yield closedText;
						const replacement = startActiveTurn(entry, nextBlocks, handed);
						activeTurn = replacement;
						turn = replacement;
						continue;
					}
					if (event.stopReason !== "cancelled" && activeTurn.continuation !== void 0 && activeTurn.continuationHadOutput !== true) {
						const continuation = activeTurn.continuation;
						activeTurn.continuation = void 0;
						await activeTurn.promise.catch(() => void 0);
						this.cleanupTurnAborts(activeTurn);
						const nextBlocks = mergeDriverTextBlocks([{
							type: "text",
							text: continuation
						}, ...this.consumePendingContext(entry)]);
						const replacement = startActiveTurn(entry, nextBlocks, activeTurn.lastSentMessageId);
						activeTurn = replacement;
						turn = replacement;
						continue;
					}
					activeTurn.continuation = void 0;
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
				if (activeTurn.error) {
					const failure = failureOfError(activeTurn.error);
					if (failure.code === "LOCAL_AGENT_SESSION_LOST" && kernelId === "claude" && openedResume && retryCwd === void 0 && !recoverSessionId && initialBlocks === void 0 && activeTurn.confirmDelivery && !activeTurn.controller.signal.aborted && !options.signal?.aborted && !entry.pendingToolCalls.size && !activeTurn.pendingBlocks.length && blockIndex === 0 && this.liveSessions.get(sessionKey) === entry && this.deps.resolveCwd(parentSessionId) === cwd && this.deps.sessionStore?.get(sessionId, kernelId)?.cliSessionId === openedResume && latestUnansweredUserTurn(options.messages)) {
						this.updateRecord(entry, {
							cliSessionId: void 0,
							handedId: void 0,
							context: void 0,
							compactions: 0,
							promptHash: void 0,
							effort: void 0,
							pendingContext: entry.pendingContext
						});
						await this.disposeEntry(entry);
						return cwd;
					}
					yield {
						type: "finish",
						reason: failure.code === "ABORTED" ? {
							kind: "aborted",
							failure: {
								code: "ABORTED",
								message: failure.message
							}
						} : {
							kind: "error",
							failure
						}
					};
				} else yield {
					type: "finish",
					reason: { kind: "stop" }
				};
			}
		} finally {
			this.cleanupTurnAborts(activeTurn);
			if (!suspended) {
				if (!emittedFinish && !activeTurn.finished) this.cancelActiveTurn(entry, activeTurn, /* @__PURE__ */ new Error("Stream closed early."));
				let timer;
				const settled = await Promise.race([activeTurn.promise.then(() => true, () => true), new Promise((resolve) => {
					timer = setTimeout(resolve, 3e3, false);
				})]);
				clearTimeout(timer);
				if (!settled) await this.disposeEntry(entry);
				else if (entry.turn === activeTurn) {
					entry.turn = void 0;
					entry.state = entry.pendingToolCalls.size > 0 ? "suspended" : "idle";
					if (entry.driverSession.dead) await this.disposeEntry(entry);
					else this.scheduleIdleClose(entry);
				}
			}
		}
	}
	async withMaintenance(sessionId, kernelId, signal, work) {
		if (this.disposed) throw new LlmError("Local kernel adapter is disposed.", "ABORTED");
		signal?.throwIfAborted();
		const key = `${sessionId ?? `ephemeral-${randomUUID()}`}\0${kernelId}`;
		const live = this.liveSessions.get(key);
		if (this.streams.has(key) || live && (live.state !== "idle" || live.turn || live.pendingToolCalls.size > 0)) throw LlmError.fromFailure({
			code: "LOCAL_AGENT_BUSY",
			message: "The local kernel is in the middle of a turn."
		});
		const record = sessionId === void 0 ? void 0 : this.deps.sessionStore?.get(sessionId, kernelId);
		const resumeId = live ? live.driverSession.idConfirmed === false ? void 0 : live.driverSession.id : record?.cliSessionId;
		if (sessionId !== void 0 && !resumeId) throw LlmError.fromFailure({
			code: "LOCAL_AGENT_SESSION_LOST",
			message: "This conversation has no confirmed local kernel session."
		});
		const controller = new AbortController();
		const effective = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
		this.streams.set(key, {
			kernelId,
			controller
		});
		try {
			if (live) await this.disposeEntry(live);
			effective.throwIfAborted();
			return await work(effective, resumeId, live?.cwd ?? record?.cwd);
		} finally {
			this.streams.delete(key);
		}
	}
	async closeSession(sessionId) {
		const prefix = `${sessionId}\0`;
		for (const [key, stream] of this.streams) if (key.startsWith(prefix)) stream.controller.abort();
		const toClose = [];
		for (const [key, entry] of this.liveSessions) if (key.startsWith(prefix)) toClose.push(entry);
		await Promise.all(toClose.map((entry) => this.disposeEntry(entry)));
	}
	async closeKernel(kernelId) {
		for (const stream of this.streams.values()) if (stream.kernelId === kernelId) stream.controller.abort();
		this.imageCapabilities.delete(kernelId);
		const toClose = [];
		for (const [, entry] of this.liveSessions) if (entry.kernelId === kernelId) toClose.push(entry);
		await Promise.all(toClose.map((entry) => this.disposeEntry(entry)));
	}
	async dispose() {
		this.disposed = true;
		for (const stream of this.streams.values()) stream.controller.abort();
		this.imageCapabilities.clear();
		const all = [...this.liveSessions.values()];
		await Promise.all(all.map((entry) => this.disposeEntry(entry)));
	}
	armIdleTimer(entry, delay) {
		if (entry.idleTimer) clearTimeout(entry.idleTimer);
		entry.idleTimer = setTimeout(() => {
			entry.idleTimer = void 0;
			this.handleIdleTimeout(entry);
		}, delay);
		entry.idleTimer.unref?.();
	}
	scheduleIdleClose(entry) {
		if (this.liveSessions.get(entry.sessionKey) !== entry) return;
		entry.lastActivityAt = Date.now();
		entry.watchdogToolWasRunning = false;
		const timeout = entry.state === "idle" ? WARM_SESSION_MS : entry.kernelId === "agy" ? 72e4 : IDLE_CLOSE_MS;
		this.armIdleTimer(entry, timeout);
	}
	handleIdleTimeout(entry) {
		if (this.liveSessions.get(entry.sessionKey) !== entry) return;
		if (entry.state === "suspended" || entry.pendingToolCalls.size > 0 || entry.turn !== void 0 && !entry.turn.finished) {
			if (entry.state === "suspended" || entry.pendingToolCalls.size > 0) {
				this.scheduleIdleClose(entry);
				return;
			}
		}
		if (entry.state === "running") {
			const elapsed = Math.max(0, Date.now() - (entry.lastActivityAt ?? Date.now()));
			const toolRunning = entry.driverSession.toolRunning?.() === true;
			if (toolRunning && elapsed < ACTIVE_TOOL_CLOSE_MS) {
				entry.watchdogToolWasRunning = true;
				this.armIdleTimer(entry, Math.min(IDLE_CLOSE_MS, ACTIVE_TOOL_CLOSE_MS - elapsed));
				return;
			}
			if (!toolRunning && entry.watchdogToolWasRunning === true) {
				entry.watchdogToolWasRunning = false;
				this.scheduleIdleClose(entry);
				return;
			}
			const error = LlmError.fromFailure({
				code: "LOCAL_AGENT_EXIT",
				message: `${KERNEL_META[entry.kernelId].name} stalled: no activity before the local-agent idle timeout.`
			});
			this.disposeEntry(entry, error);
			return;
		}
		if (entry.state === "idle" && !entry.turn) this.disposeEntry(entry);
	}
};
function defaultCwd() {
	return process$1.cwd();
}
// src/host/utils/browser.ts
/** Pick the platform opener without going through a shell. */
function browserOpenCommand(url, platform = process$1.platform) {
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
	const { https_proxy, HTTPS_PROXY, http_proxy, HTTP_PROXY, no_proxy, NO_PROXY } = process$1.env;
	const proxy = https_proxy || HTTPS_PROXY || http_proxy || HTTP_PROXY;
	if (proxy) return {
		HTTPS_PROXY: proxy,
		NO_PROXY: no_proxy ?? NO_PROXY ?? ""
	};
	if (process$1.platform !== "win32" || !process$1.env.SystemRoot || process$1.env.ALL_PROXY || process$1.env.all_proxy) return {};
	const result = await runBoundedCommand(join(process$1.env.SystemRoot, "System32", "reg.exe"), ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"], {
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
	const env = options.env ?? process$1.env;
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
	if (isNetworkError(message)) return "auth-network";
	if (/\b(?:403|forbidden|unauthorized|401)\b|device.*disabled/i.test(message)) return "auth-denied";
	if (/\b429\b|too many requests/i.test(message)) return "auth-limit";
	if (/timed? out|dns|connect|proxy|network|sending request|fetch failed|ECONN|ENOTFOUND/i.test(message)) return "auth-network";
	if (/config\.toml|configuration|invalid config/i.test(message)) return "auth-config";
	return "auth-failed";
}
const LOGIN_TIMEOUT_MS = 9e5;
const MAX_OUTPUT_BYTES = 65536;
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
const CREDENTIAL_PARAM_KEYS = /* @__PURE__ */ new Set([
	"code",
	"access_token",
	"refresh_token",
	"id_token",
	"token",
	"auth_code",
	"authorization_code"
]);
function isLoopbackHost(hostname) {
	const host = hostname.toLowerCase();
	if (host === "localhost" || host === "[::1]" || host === "::1") return true;
	return /^127(?:\.\d{1,3}){3}$/.test(host);
}
function isLinkLocalOrWildcard(hostname) {
	const host = hostname.toLowerCase();
	if (/^169\.254(?:\.\d{1,3}){2}$/.test(host)) return true;
	if (host === "0.0.0.0") return true;
	if (/^\[(?:0{0,4}:){2,7}0{0,4}\]$/.test(host) || host === "[::]") return true;
	if (host.startsWith("[fe80:")) return true;
	return false;
}
function isAllowedAuthHost(hostname, hosts) {
	if (!Array.isArray(hosts)) return false;
	const host = hostname.toLowerCase();
	return hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}
function urlCarriesCredentialParams(parsed) {
	const scan = (params) => {
		if (params === null) return false;
		for (const key of params.keys()) if (CREDENTIAL_PARAM_KEYS.has(key.toLowerCase())) return true;
		return false;
	};
	if (scan(parsed.searchParams)) return true;
	const fragment = parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash;
	if (fragment === "") return false;
	try {
		return scan(new URLSearchParams(fragment));
	} catch {
		return true;
	}
}
/**
* DS Bot's sanitizeLoginUrl: an HTTPS page on the CLI's documented auth host
* (or a subdomain), or plain HTTP on loopback only. A URL whose query or
* fragment already carries a callback code/token is a leaked credential, not
* a challenge. Userinfo and link-local/wildcard hosts fail closed.
*/
function sanitizeLoginUrl(raw, hosts) {
	if (typeof raw !== "string") return void 0;
	let parsed;
	try {
		parsed = new URL(raw.trim());
	} catch {
		return;
	}
	if (parsed.username !== "" || parsed.password !== "") return void 0;
	if (isLinkLocalOrWildcard(parsed.hostname)) return void 0;
	if (parsed.protocol === "https:") {
		if (isLoopbackHost(parsed.hostname)) return void 0;
		if (!isAllowedAuthHost(parsed.hostname, hosts)) return void 0;
	} else if (parsed.protocol === "http:") {
		if (!isLoopbackHost(parsed.hostname)) return void 0;
	} else return;
	if (urlCarriesCredentialParams(parsed)) return void 0;
	return parsed.href;
}
/** Every validated http(s) URL in a line; invalid links are simply skipped. */
function scanLoginUrls(line, hosts) {
	const matches = String(line ?? "").match(/https?:\/\/[^\s"'<>\]}{()]+/gi) ?? [];
	const urls = [];
	for (const match of matches) {
		const url = sanitizeLoginUrl(match.replace(/[.,;:!?]+$/, ""), hosts);
		if (url !== void 0) urls.push({
			url,
			loopback: isLoopbackHost(new URL(url).hostname)
		});
	}
	return urls;
}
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
		let externalUrl;
		let loopbackUrl;
		for (const line of text.split(/\r?\n/)) for (const found of scanLoginUrls(line, allowedHosts)) if (found.loopback) {
			if (loopbackUrl === void 0) loopbackUrl = found.url;
		} else if (externalUrl === void 0) externalUrl = found.url;
		const url = externalUrl ?? loopbackUrl;
		return url === void 0 ? void 0 : { url };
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
	loggingOut = /* @__PURE__ */ new Map();
	lifetime = new AbortController();
	disposed = false;
	constructor(options) {
		this.options = options;
	}
	isBusy(kernelId) {
		return this.loggingOut.has(kernelId) || this.starting.has(kernelId) || isUnfinished(this.jobs.get(kernelId));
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
		if (this.loggingOut.has(kernelId)) throw new Error("Sign-out is still in progress.");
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
		if (this.loggingOut.has(kernelId)) throw new Error("Sign-out is still in progress.");
		const current = this.jobs.get(kernelId);
		if (isUnfinished(current)) return toView(current);
		allowCodexChatGptLogin({ path: this.options.codexConfigPath?.() ?? codexConfigPath() });
		return await this.start("codex");
	}
	async begin(kernelId, opts) {
		const current = this.jobs.get(kernelId);
		if (isUnfinished(current)) return toView(current);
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
			controller: new AbortController(),
			cancelled: false,
			timedOut: false,
			submitted: false,
			prompted,
			resolvePrompted,
			done: Promise.resolve()
		};
		this.jobs.set(kernelId, job);
		const { signal } = job.controller;
		try {
			const [detected, proxy] = await Promise.all([this.options.discovery.recheckAuth(kernelId, signal), proxyEnv(signal)]);
			signal.throwIfAborted();
			if (!detected.installed || !detected.executable) throw new Error(`${kernelId} CLI is not installed on this host.`);
			if (kernelId === "codex" && detected.auth === "ok") {
				if (!opts.force) throw new Error("Codex is already signed in. Pass force=true to re-authenticate.");
				await this.signOut(kernelId, detected.executable, signal);
				signal.throwIfAborted();
			}
			this.spawnLogin(job, detected.executable, flow, proxy);
		} catch (error) {
			if (job.cancelled) {
				job.state = "cancelled";
				return toView(job);
			}
			job.controller.abort();
			this.jobs.delete(kernelId);
			throw error;
		}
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
		if (job.state !== "waiting" || job.cancelled || job.timedOut || job.error) return toView(job);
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
			job.controller.abort();
			job.challenge = void 0;
			this.stopChild(job);
		}
		await Promise.all([
			this.starting.get(kernelId),
			job.stopping,
			job.done
		]);
		return toView(job);
	}
	async logout(kernelId) {
		if (this.disposed) throw new Error("Auth manager is disposed.");
		const pending = this.loggingOut.get(kernelId);
		if (pending) return pending;
		const operation = this.beginLogout(kernelId).finally(() => this.loggingOut.delete(kernelId));
		this.loggingOut.set(kernelId, operation);
		return operation;
	}
	async beginLogout(kernelId) {
		const { signal } = this.lifetime;
		await this.cancel(kernelId);
		signal.throwIfAborted();
		const executable = await this.options.discovery.resolveExecutable(kernelId);
		signal.throwIfAborted();
		if (!executable) throw new Error(`${kernelId} CLI is not installed on this host.`);
		await this.signOut(kernelId, executable, signal);
		this.jobs.delete(kernelId);
	}
	async signOut(kernelId, executable, signal) {
		if (kernelId === "codex") {
			const before = await this.options.discovery.probeAuth(kernelId, executable, signal, { raw: true });
			signal.throwIfAborted();
			if (before.auth === "missing") {
				this.options.discovery.invalidate(kernelId);
				await this.options.onAuthChanged?.(kernelId);
				signal.throwIfAborted();
				return;
			}
		}
		const args = kernelId === "claude" ? ["auth", "logout"] : ["logout"];
		const result = await runBoundedCommand(executable.file, [...executable.prefixArgs, ...args], {
			timeoutMs: 1e4,
			maxBytes: 16384,
			env: executable.env ?? envForExecutable(executable.file),
			signal
		});
		this.options.discovery.invalidate(kernelId);
		signal.throwIfAborted();
		if (result.code !== 0 || result.aborted || result.timedOut || result.overflowed || result.spawnError) throw new Error(`${kernelId} logout failed.`);
		const status = await this.options.discovery.probeAuth(kernelId, executable, signal, { raw: true });
		signal.throwIfAborted();
		if (status.auth !== "missing") throw new Error(`${kernelId} logout failed.`);
		await this.options.onAuthChanged?.(kernelId);
		signal.throwIfAborted();
	}
	async dispose() {
		this.disposed = true;
		this.lifetime.abort();
		await Promise.allSettled([
			...Array.from(this.jobs.keys(), (id) => this.cancel(id)),
			...this.starting.values(),
			...this.loggingOut.values()
		]);
		this.jobs.clear();
	}
	stopChild(job) {
		const child = job.child;
		if (child) job.stopping ??= terminateChild(child).finally(() => {
			child.stdout?.destroy();
			child.stderr?.destroy();
		});
	}
	spawnLogin(job, executable, flow, proxy) {
		const baseEnv = executable.env ?? envForExecutable(executable.file);
		const child = spawn(executable.file, [...executable.prefixArgs, ...flow.args], {
			env: withLoopbackNoProxy(withEnvOverrides(baseEnv, proxy)),
			detached: process$1.platform !== "win32",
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
			job.challenge = void 0;
			this.stopChild(job);
		}, timeoutMs);
		job.timer.unref?.();
		let bytes = 0;
		const output = {
			stdout: "",
			stderr: ""
		};
		const onData = (stream, chunk) => {
			if (job.cancelled || job.timedOut || job.error) return;
			bytes += Buffer$1.byteLength(chunk);
			if (bytes > MAX_OUTPUT_BYTES) {
				job.error = "auth-output-unsupported";
				job.challenge = void 0;
				this.stopChild(job);
				return;
			}
			output[stream] += chunk;
			if (job.state !== "starting" || !chunk.includes("\n")) return;
			const complete = (value) => value.slice(0, value.lastIndexOf("\n") + 1);
			const parsed = flow.parseChallenge(complete(output.stdout) + complete(output.stderr));
			if (parsed === null) {
				job.error = "auth-output-unsupported";
				this.stopChild(job);
			} else if (parsed) {
				job.challenge = parsed;
				job.state = "waiting";
				if (flow.autoOpenBrowser) this.openChallengeUrl(parsed.url);
				job.resolvePrompted();
			}
		};
		child.stdout?.setEncoding("utf8").on("data", (chunk) => onData("stdout", chunk));
		child.stderr?.setEncoding("utf8").on("data", (chunk) => onData("stderr", chunk));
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
				await job.stopping;
				if (job.cancelled) job.state = "cancelled";
				else if (job.timedOut) job.state = "timed-out";
				else if (exitCode !== 0 || job.error) {
					job.state = "failed";
					job.error ??= job.method === "api-key" ? "auth-key-failed" : loginFailure(`${output.stdout}\n${output.stderr}`);
				} else {
					job.state = "submitting";
					try {
						this.options.discovery.invalidate(job.kernelId);
						const { signal } = job.controller;
						signal.throwIfAborted();
						const status = await this.options.discovery.probeAuth(job.kernelId, executable, signal, { raw: true });
						signal.throwIfAborted();
						await this.options.onAuthChanged?.(job.kernelId);
						signal.throwIfAborted();
						if (status.auth !== "ok") {
							job.state = "failed";
							job.error = status.auth === "missing" ? "auth-failed" : status.authError === "network" ? "auth-network" : "auth-refresh";
						} else job.state = "completed";
					} catch {
						job.state = job.cancelled ? "cancelled" : "failed";
						if (!job.cancelled) job.error = "auth-refresh";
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
// src/host/discovery/codex-provider.ts
const MAX_CONFIG_BYTES = 262144;
const MAX_DEPTH = 48;
const BUILTINS = /* @__PURE__ */ new Set([
	"oss",
	"ollama",
	"lmstudio"
]);
const ESCAPES = new Map(Object.entries({
	"b": "\b",
	"t": "	",
	"n": "\n",
	"f": "\f",
	"r": "\r",
	"e": "\x1B",
	"\"": "\"",
	"\\": "\\"
}));
const NUMBER = /^(?:[+-]?(?:(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?|inf|nan)|0x[\da-fA-F](?:_?[\da-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*)$/u;
function invalid() {
	throw new SyntaxError("Unsupported Codex configuration");
}
var Table = class Table extends Map {
	kind;
	constructor(kind) {
		super();
		this.kind = kind;
	}
	child(name) {
		const value = this.get(name);
		if (value === void 0) return void 0;
		if (!(value instanceof Table) || value.kind === "array") invalid();
		return value;
	}
	name(key) {
		const value = this.get(key);
		if (value !== void 0 && typeof value !== "string") invalid();
		return value?.trim() ? value : void 0;
	}
};
/**
* A read-only TOML subset for #4080. Consume the entire document, including
* unrelated arrays/strings, before trusting a provider. Never echo its text.
*/
function parseConfig(text) {
	text = text.replace(/\r\n/g, "\n");
	for (const ch of text) if (ch < " " && ch !== "\n" && ch !== "	" || ch === "") invalid();
	let i = 0;
	function consume(token) {
		if (!text.startsWith(token, i)) return false;
		i += token.length;
		return true;
	}
	function spaces() {
		while (text[i] === " " || text[i] === "	") i++;
	}
	function trivia() {
		do {
			spaces();
			if (consume("#")) while (i < text.length && text[i] !== "\n") i++;
		} while (consume("\n"));
	}
	function quoted(key) {
		const quote = text[i++];
		const multiline = !key && consume(quote.repeat(2));
		if (multiline) consume("\n");
		let result = "";
		while (i < text.length) {
			const ch = text[i++];
			if (ch === quote) {
				if (!multiline) return result;
				if (consume(quote.repeat(2))) {
					for (let n = 0; n < 2 && consume(quote); n++) result += quote;
					return result;
				}
			}
			if (!multiline && ch === "\n") invalid();
			if (quote !== "\"" || ch !== "\\") {
				result += ch;
				continue;
			}
			if (multiline && [
				" ",
				"	",
				"\n"
			].includes(text[i])) {
				spaces();
				if (!consume("\n")) invalid();
				do
					spaces();
				while (consume("\n"));
				continue;
			}
			const escape = text[i++];
			const length = escape === "x" ? 2 : escape === "u" ? 4 : escape === "U" ? 8 : 0;
			if (!length) {
				result += ESCAPES.get(escape) ?? invalid();
				continue;
			}
			const hex = text.slice(i, i + length);
			const point = Number.parseInt(hex, 16);
			if (hex.length !== length || !/^[\da-f]+$/iu.test(hex) || point > 1114111 || point >= 55296 && point <= 57343) invalid();
			result += String.fromCodePoint(point);
			i += length;
		}
		return invalid();
	}
	function key(table, header) {
		for (let depth = 0; depth < MAX_DEPTH; depth++) {
			spaces();
			let name;
			if (text[i] === "\"" || text[i] === "'") name = quoted(true);
			else {
				const start = i;
				while (i < text.length && /[\w-]/u.test(text[i])) i++;
				if (i === start) invalid();
				name = text.slice(start, i);
			}
			spaces();
			if (!consume(".")) return [table, name];
			const child = table.get(name);
			if (child === void 0) {
				const next = new Table(header ? "implicit" : "dotted");
				table.set(name, next);
				table = next;
			} else {
				if (!(child instanceof Table) || child.kind === "inline" || !header && ["array", "explicit"].includes(child.kind)) invalid();
				if (!header) child.kind = "dotted";
				table = child;
			}
		}
		return invalid();
	}
	function assign(parent, depth) {
		const [target, name] = key(parent, false);
		if (target.has(name) || !consume("=")) invalid();
		spaces();
		target.set(name, value(depth));
	}
	function value(depth) {
		if (depth > MAX_DEPTH) invalid();
		if (text[i] === "\"" || text[i] === "'") return quoted(false);
		if (text[i] === "{" || text[i] === "[") {
			const table = text[i++] === "{" ? new Table("inline") : null;
			const close = table ? "}" : "]";
			trivia();
			while (!consume(close)) {
				if (table) assign(table, depth + 1);
				else value(depth + 1);
				trivia();
				if (consume(close)) break;
				if (!consume(",")) invalid();
				trivia();
			}
			return table;
		}
		const start = i;
		while (i < text.length && !" 	\n,#}]".includes(text[i])) i++;
		const token = text.slice(start, i);
		if (token === "true" || token === "false") return token === "true";
		if (!NUMBER.test(token)) invalid();
		return null;
	}
	const root = new Table("explicit");
	let current = root;
	trivia();
	while (i < text.length) {
		if (consume("[")) {
			const array = consume("[");
			const [parent, name] = key(root, true);
			const previous = parent.get(name);
			if (!consume(array ? "]]" : "]")) invalid();
			if (previous !== void 0 && (!(previous instanceof Table) || previous.kind !== (array ? "array" : "implicit"))) invalid();
			current = previous instanceof Table && !array ? previous : new Table(array ? "array" : "explicit");
			if (!array) current.kind = "explicit";
			parent.set(name, current);
		} else assign(current, 0);
		spaces();
		if (i < text.length && text[i] !== "#" && text[i] !== "\n") invalid();
		trivia();
	}
	return root;
}
function skipsOpenAiAuth(root) {
	const profile = root.name("profile");
	const provider = (profile ? root.child("profiles")?.child(profile) : void 0)?.name("model_provider") ?? root.name("model_provider") ?? "openai";
	const config = root.child("model_providers")?.child(provider);
	const requires = config?.get("requires_openai_auth");
	if (requires !== void 0 && typeof requires !== "boolean") return false;
	if (provider === "openai") return requires === false;
	return requires !== true && (BUILTINS.has(provider) || config !== void 0);
}
/**
* A provider choice changes what a negative account status means. It never
* proves successful authentication, and auth.json is not a signal here.
*/
async function codexConfigSkipsOpenAiAuth(env) {
	const variable = (name) => {
		const key = process$1.platform === "win32" ? Object.keys(env).find((k) => k.toUpperCase() === name) : name;
		return key ? env[key]?.trim() ?? "" : "";
	};
	const dir = variable("CODEX_HOME") || join(variable(process$1.platform === "win32" ? "USERPROFILE" : "HOME") || homedir(), ".codex");
	if (!isAbsolute(dir)) return false;
	try {
		const file = await open(join(dir, "config.toml"), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
		try {
			const stat = await file.stat();
			if (!stat.isFile() || !stat.size || stat.size > MAX_CONFIG_BYTES) return false;
			const bytes = Buffer$1.alloc(stat.size + 1);
			const { bytesRead } = await file.read(bytes);
			if (bytesRead !== stat.size) return false;
			return skipsOpenAiAuth(parseConfig(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, bytesRead))));
		} finally {
			await file.close();
		}
	} catch {
		return false;
	}
}
// src/host/discovery/index.ts
function windowsNativeEntries(kernelId) {
	const arch = process$1.arch;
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
	const base = process$1.platform === "win32" ? process$1.env.LOCALAPPDATA || join(homedir(), "AppData", "Local") : homedir();
	return process$1.platform === "win32" ? join(base, "dsh-third-kernel", "npm") : join(base, ".dsh-third-kernel", "npm");
}
function managedAgyBinDir() {
	if (process$1.platform === "win32") {
		const localAppData = process$1.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
		return join(localAppData, "agy", "bin");
	}
	return join(homedir(), ".local", "bin");
}
function agyPlatformKey(platform = process$1.platform, arch = process$1.arch) {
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
		reason: `Unsupported platform (${process$1.platform}/${process$1.arch})`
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
			file: process$1.execPath,
			prefixArgs: [real],
			displayPath: cmdPath
		};
	}
}
function isExecutableFile(filePath) {
	try {
		if (!statSync(filePath).isFile()) return false;
		accessSync(filePath, process$1.platform === "win32" ? constants.F_OK : constants.X_OK);
		return true;
	} catch {
		return false;
	}
}
function resolveCandidateFile(filePath, kernelId) {
	if (!isExecutableFile(filePath)) return void 0;
	if (process$1.platform === "win32" && filePath.toLowerCase().endsWith(".cmd")) return resolveWindowsCmdShim(filePath, kernelId);
	try {
		const real = realpathSync(filePath);
		if (/\.[cm]?js$/i.test(real)) return {
			file: process$1.execPath,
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
function directoryNames(dir) {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u;
function parseBundledSemver(value) {
	const match = SEMVER_RE.exec(value.trim());
	if (!match) return null;
	const pre = match[4] === void 0 ? null : match[4].split(".");
	if (pre !== null && pre.includes("")) return null;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		pre
	};
}
function compareBundledSemver(a, b) {
	const left = parseBundledSemver(a);
	const right = parseBundledSemver(b);
	if (!left || !right) return 0;
	if (left.major !== right.major) return left.major > right.major ? 1 : -1;
	if (left.minor !== right.minor) return left.minor > right.minor ? 1 : -1;
	if (left.patch !== right.patch) return left.patch > right.patch ? 1 : -1;
	if (left.pre === null && right.pre === null) return 0;
	if (left.pre === null) return 1;
	if (right.pre === null) return -1;
	const len = Math.max(left.pre.length, right.pre.length);
	for (let i = 0; i < len; i++) {
		const l = left.pre[i];
		const r = right.pre[i];
		if (l === void 0) return -1;
		if (r === void 0) return 1;
		if (l === r) continue;
		const lNum = /^\d+$/u.test(l);
		const rNum = /^\d+$/u.test(r);
		if (lNum && rNum) {
			const diff = Number(l) - Number(r);
			if (diff !== 0) return diff > 0 ? 1 : -1;
			continue;
		}
		if (lNum !== rNum) return lNum ? -1 : 1;
		return l > r ? 1 : -1;
	}
	return 0;
}
/**
* Claude desktop keeps account/version/build/claude.exe under
* LOCALAPPDATA\Claude-Data. DS Bot only accepts the highest semver directory
* that carries both claude.exe and its .verified marker (a half-downloaded
* build can leave a runnable-looking exe behind).
*/
function bundledClaudeExecutable(localAppData, readDirs = directoryNames, fileExists = isExecutableFile) {
	const base = win32.join(localAppData, "Claude-Data");
	let newest;
	let executable;
	for (const pkg of readDirs(base)) {
		const versions = win32.join(base, pkg, "claude-code");
		for (const version of readDirs(versions)) {
			if (!parseBundledSemver(version) || newest !== void 0 && compareBundledSemver(version, newest) <= 0) continue;
			const dir = win32.join(versions, version);
			for (const build of readDirs(dir)) {
				const root = win32.join(dir, build);
				const cli = win32.join(root, "claude.exe");
				if (!fileExists(win32.join(root, ".verified")) || !fileExists(cli)) continue;
				newest = version;
				executable = cli;
				break;
			}
		}
	}
	return executable;
}
const WINDOWS_CODEX_PACKAGES_KEY = "HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages";
/** Parse `reg query ... /f OpenAI.Codex_ /d` output (testable without spawning reg.exe). */
function bundledCodexExecutableFromRegistry(output, fileExists = isExecutableFile) {
	const roots = [];
	for (const line of String(output ?? "").split(/\r?\n/)) {
		const prefix = /^[ \t]*PackageRootFolder[ \t]+REG_SZ[ \t]+/i.exec(line);
		if (prefix) roots.push(line.slice(prefix[0].length).trim());
	}
	const filtered = roots.filter((root) => win32.isAbsolute(root) && /^OpenAI\.Codex_/iu.test(win32.basename(root)));
	filtered.sort((a, b) => win32.basename(b).localeCompare(win32.basename(a), "en", { numeric: true }));
	return filtered.map((root) => win32.join(root, "app", "resources", "codex.exe")).find(fileExists);
}
async function findWindowsBundledCodex() {
	if (process$1.platform !== "win32") return void 0;
	const systemRoot = process$1.env.SystemRoot;
	if (!systemRoot || !win32.isAbsolute(systemRoot)) return void 0;
	const result = await runBoundedCommand(win32.join(systemRoot, "System32", "reg.exe"), [
		"query",
		WINDOWS_CODEX_PACKAGES_KEY,
		"/s",
		"/f",
		"OpenAI.Codex_",
		"/d"
	], {
		timeoutMs: 3e3,
		maxBytes: 131072
	});
	if (result.code !== 0 || result.spawnError || result.timedOut || result.aborted || result.overflowed) return void 0;
	const file = bundledCodexExecutableFromRegistry(result.stdout);
	return file ? {
		file,
		prefixArgs: [],
		displayPath: file
	} : void 0;
}
function findWindowsBundledExecutable(kernelId) {
	if (process$1.platform !== "win32") return void 0;
	const localAppData = process$1.env.LOCALAPPDATA;
	if (!localAppData) return void 0;
	if (kernelId === "claude") {
		const file = bundledClaudeExecutable(localAppData);
		return file ? {
			file,
			prefixArgs: [],
			displayPath: file
		} : void 0;
	}
}
/**
* DS Bot probeVersion semantics: ANSI-free line selection rather than the
* first number anywhere. A keychain/TLS warning printed before the real
* version line must not become the reported version.
*/
function parseVersion(text) {
	const lines = stripVTControlCharacters(String(text ?? "")).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	const noise = (line) => /^(?:error|warn(?:ing)?):/iu.test(line);
	const usable = lines.filter((line) => !noise(line));
	const selected = usable.find((line) => /\d+\.\d+/.test(line)) ?? usable[0];
	if (!selected) return void 0;
	return /\d+\.\d+(?:\.\d+)?(?:-[0-9A-Z.-]+)?/i.exec(selected)?.[0];
}
function parseJsonSignIn(stdout) {
	const trimmed = String(stdout ?? "").trim();
	if (trimmed === "") return null;
	const candidate = trimmed.startsWith("{") ? trimmed : trimmed.match(/\{[\s\S]*\}$/u)?.[0];
	if (!candidate) return null;
	try {
		const parsed = JSON.parse(candidate);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const record = parsed;
		for (const key of [
			"loggedIn",
			"logged_in",
			"authenticated",
			"signedIn",
			"signed_in"
		]) if (typeof record[key] === "boolean") return record[key];
	} catch {}
	return null;
}
/**
* Codex status usually writes a single account line to stderr. A diagnostic
* like "could not determine if logged in" is not evidence of an account.
*/
function statusVerdict(stdout, stderr) {
	if (isNetworkError(`${stdout}\n${stderr}`)) return null;
	const verdicts = /* @__PURE__ */ new Set();
	for (const stream of [stdout, stderr]) {
		const json = parseJsonSignIn(stream);
		if (json !== null) {
			verdicts.add(json);
			continue;
		}
		for (const line of stream.split("\n")) {
			const text = line.trim();
			if (/^(?:(?:logged|signed) in(?: (?:as|using|with|via) .+)?|authenticated(?: (?:as|using|with|via) .+)?)[.!]?$/iu.test(text)) verdicts.add(true);
			else if (/^(?:error:\s*)?(?:you are )?(?:not (?:logged in|signed in|authenticated)|unauthenticated|partially authenticated|no (?:active )?(?:account|credentials|token)|please (?:log ?in|sign ?in|authenticate)|(?:signed|logged) out)\b/iu.test(text)) verdicts.add(false);
		}
	}
	return verdicts.size === 1 ? verdicts.has(true) : null;
}
function containsNonEmptyString(value) {
	if (typeof value === "string") return value.trim() !== "";
	if (Array.isArray(value)) return value.some((item) => containsNonEmptyString(item));
	if (value !== null && typeof value === "object") return Object.values(value).some((item) => containsNonEmptyString(item));
	return false;
}
/**
* DS Bot's Claude credential-file fallback: only reached after a status
* command that actually completed but was inconclusive. A timed-out probe
* must not consult a file that may outlive a sign-out (the plugin's
* no-stale-file rule).
*/
function hasClaudeCredentialFile(env) {
	const configured = typeof env.CLAUDE_CONFIG_DIR === "string" ? env.CLAUDE_CONFIG_DIR.trim() : "";
	const file = configured && isAbsolute(configured) ? join(configured, ".credentials.json") : join(homedir(), ".claude", ".credentials.json");
	try {
		const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim();
		if (!text) return false;
		return containsNonEmptyString(JSON.parse(text));
	} catch {
		return false;
	}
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
	latestProbe = /* @__PURE__ */ new Map();
	constructor(options = {}) {
		this.options = options;
	}
	/** Read-only snapshot for an in-flight tool receipt, not a new prompt. */
	current(kernelId) {
		return this.detectCache.get(kernelId)?.result;
	}
	invalidate(kernelId) {
		this.searchDirCache = void 0;
		if (kernelId) {
			this.latestProbe.delete(kernelId);
			this.detectCache.delete(kernelId);
		} else {
			this.latestProbe.clear();
			this.detectCache.clear();
		}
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
			if (!dir || !isAbsolute(dir)) return;
			const normalized = process$1.platform === "win32" ? dir.toLowerCase() : dir;
			if (seen.has(normalized)) return;
			seen.add(normalized);
			dirs.push(dir);
		};
		for (const part of (process$1.env.PATH ?? "").split(delimiter)) {
			const dir = part.trim();
			add(process$1.platform === "win32" ? dir.replace(/^"(.*)"$/, "$1") : dir);
		}
		if (process$1.platform !== "win32") {
			const shell = process$1.env.SHELL || "/bin/sh";
			if (existsSync(shell)) {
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
		if (this.options.npmPrefix) try {
			const prefix = await this.options.npmPrefix();
			if (prefix && isAbsolute(prefix)) add(process$1.platform === "win32" ? prefix : join(prefix, "bin"));
		} catch {}
		add(managedAgyBinDir());
		const managedNpm = managedNpmPrefixDir();
		add(process$1.platform === "win32" ? managedNpm : join(managedNpm, "bin"));
		add(join(managedNpm, "node_modules", ".bin"));
		const home = homedir();
		if (process$1.platform === "win32") {
			add(dirname(process$1.execPath));
			add(join(process$1.env.APPDATA || join(home, "AppData", "Roaming"), "npm"));
			if (process$1.env.LOCALAPPDATA) {
				add(join(process$1.env.LOCALAPPDATA, "pnpm"));
				add(join(process$1.env.LOCALAPPDATA, "agy", "bin"));
				add(join(process$1.env.LOCALAPPDATA, "Programs", "agy"));
			}
			add(join(home, "scoop", "shims"));
			add(join(home, ".local", "bin"));
			add(join(home, ".bun", "bin"));
			add(join(home, ".cargo", "bin"));
			add(join(home, "bin"));
		} else {
			add(join(home, ".local", "bin"));
			add(join(home, ".npm-global", "bin"));
			add(join(home, ".bun", "bin"));
			add(join(home, ".cargo", "bin"));
			add(join(home, "bin"));
			add(process$1.platform === "darwin" ? join(home, "Library", "pnpm") : join(home, ".local", "share", "pnpm"));
			add("/opt/homebrew/bin");
			add("/usr/local/bin");
		}
		return dirs;
	}
	async resolveExecutable(kernelId, forceRefresh = false) {
		if (this.options.resolveExecutable) return await this.options.resolveExecutable(kernelId);
		const dirs = await this.getSearchDirs(forceRefresh);
		const cmd = KERNEL_META[kernelId].command;
		const attachEnv = (resolved) => {
			const env = envForExecutable(resolved.file, void 0, { pathDirs: dirs });
			return {
				...resolved,
				env,
				probeEnv: withProbeEnv(env)
			};
		};
		for (const dir of dirs) {
			const resolved = process$1.platform === "win32" ? resolveCandidateFile(join(dir, `${cmd}.exe`), kernelId) ?? windowsNativeExecutable(dir, kernelId) ?? (kernelId === "agy" ? void 0 : resolveCandidateFile(join(dir, `${cmd}.cmd`), kernelId)) : resolveCandidateFile(join(dir, cmd), kernelId);
			if (resolved) return attachEnv(resolved);
		}
		if (kernelId === "codex") {
			const bundled = await findWindowsBundledCodex();
			if (bundled) return attachEnv(bundled);
		}
		const bundled = findWindowsBundledExecutable(kernelId);
		return bundled ? attachEnv(bundled) : void 0;
	}
	async detectOne(kernelId, options = {}) {
		options.signal?.throwIfAborted();
		if (!options.refresh) {
			const cached = this.detectCache.get(kernelId);
			if (cached && Date.now() < cached.expiresAt) return cached.result;
		}
		const probe = Symbol(kernelId);
		this.latestProbe.set(kernelId, probe);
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
			if (this.latestProbe.get(kernelId) === probe) this.detectCache.set(kernelId, {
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
			...await this.inventoryAuth(kernelId, executable, options.signal)
		};
		if (this.latestProbe.get(kernelId) === probe) this.detectCache.set(kernelId, {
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
		const probe = Symbol(kernelId);
		this.latestProbe.set(kernelId, probe);
		const auth = await this.inventoryAuth(kernelId, executable, signal);
		const published = this.detectCache.get(kernelId);
		if (published !== cached) {
			if (published) return published.result;
			return {
				id: kernelId,
				installed: true,
				executable,
				auth: "unknown",
				authDetail: "Sign-in check invalidated"
			};
		}
		const { id, installed, version } = cached.result;
		const result = {
			id,
			installed,
			executable,
			version,
			...auth
		};
		if (this.latestProbe.get(kernelId) === probe && this.detectCache.get(kernelId) === cached) this.detectCache.set(kernelId, {
			result,
			expiresAt: cached.expiresAt
		});
		return result;
	}
	async detect(kernelIds = KERNEL_IDS, options = {}) {
		return await Promise.all(kernelIds.map((id) => this.detectOne(id, options)));
	}
	async probeVersion(executable, timeoutMs, signal) {
		const env = executable.probeEnv ?? withProbeEnv(executable.env ?? envForExecutable(executable.file));
		const res = await runBoundedCommand(executable.file, [...executable.prefixArgs, "--version"], {
			timeoutMs,
			maxBytes: 16384,
			signal,
			env
		});
		if (res.code === 0 && !res.spawnError && !res.aborted && !res.timedOut && !res.overflowed) return parseVersion(`${res.stdout}\n${res.stderr}`);
	}
	async inventoryAuth(kernelId, executable, signal) {
		const deadline = Date.now() + (this.options.probeTimeoutMs ?? 8e3);
		const previous = this.detectCache.get(kernelId)?.result;
		const first = await this.probeAuth(kernelId, executable, signal);
		if (first.auth === "ok" || first.authViaProvider || first.auth === "missing" && previous?.auth !== "ok") return first;
		if (deadline - Date.now() < 300) return first.auth === "unknown" ? first : {
			auth: "unknown",
			authDetail: "Could not verify sign-in"
		};
		await setTimeout$1(100, void 0, { signal });
		signal?.throwIfAborted();
		const second = await this.probeAuth(kernelId, executable, signal, { timeoutMs: Math.max(1, deadline - Date.now()) });
		if (second.auth === "unknown" && !second.authError && first.authError) return first;
		return second;
	}
	async probeAuth(kernelId, executable, signal, options = {}) {
		const env = executable.probeEnv ?? withProbeEnv(executable.env ?? envForExecutable(executable.file));
		const res = await runBoundedCommand(executable.file, [...executable.prefixArgs, ...AUTH_STATUS_ARGS[kernelId]], {
			timeoutMs: options.timeoutMs ?? this.options.probeTimeoutMs ?? 8e3,
			maxBytes: 16384,
			signal,
			env
		});
		signal?.throwIfAborted();
		const output = stripVTControlCharacters(res.stdout).trim();
		const diagnostic = stripVTControlCharacters(res.stderr).trim();
		const networkError = isNetworkError(`${output}\n${diagnostic}`);
		if (res.spawnError || res.timedOut || res.aborted || res.overflowed || res.code === null) {
			if (networkError || res.timedOut && kernelId === "agy") return {
				auth: "unknown",
				authError: "network",
				authDetail: "Network error while verifying sign-in"
			};
			return {
				auth: "unknown",
				authDetail: "Could not verify sign-in"
			};
		}
		const verdict = statusVerdict(output, diagnostic);
		const empty = !output && !diagnostic;
		if (res.code === 0 && verdict === true && !networkError) return {
			auth: "ok",
			authDetail: "Signed in"
		};
		if (networkError) return {
			auth: "unknown",
			authError: "network",
			authDetail: "Network error while verifying sign-in"
		};
		if (kernelId === "codex") {
			if (verdict === null || verdict && res.code !== 0) return {
				auth: "unknown",
				authDetail: "Could not verify sign-in"
			};
			if (!verdict && !options.raw) {
				const viaProvider = await codexConfigSkipsOpenAiAuth(env);
				signal?.throwIfAborted();
				if (viaProvider) return {
					auth: "unknown",
					authViaProvider: true,
					authDetail: "Provider does not require OpenAI sign-in"
				};
			}
		}
		if (verdict === false) return {
			auth: "missing",
			authDetail: "Not signed in"
		};
		const legacyStatus = !options.raw && (kernelId === "claude" && empty || kernelId === "agy" && output === "ok" && !diagnostic);
		if (res.code === 0 && legacyStatus) return {
			auth: "ok",
			authDetail: "Signed in"
		};
		if (kernelId === "claude" && !options.raw && empty && res.code === 1 && hasClaudeCredentialFile(executable.env ?? process$1.env)) return {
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
	const modules = join(prefix, global && process$1.platform !== "win32" ? "lib" : "", "node_modules");
	const bin = global ? join(prefix, process$1.platform === "win32" ? "" : "bin") : join(modules, ".bin");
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
function agyFileIdentity(path) {
	const file = lstatSync(path, {
		bigint: true,
		throwIfNoEntry: false
	});
	if (!file) return void 0;
	if (!file.isFile()) throw new Error("The Antigravity installation path is not a regular file.");
	return [
		file.dev,
		file.ino,
		file.size,
		file.mtimeNs
	].join(":");
}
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
/** Candidate npm-cli.js locations relative to one PATH search dir. */
function npmCliJsCandidates(dir) {
	return [
		join(dir, "npm-cli.js"),
		join(dir, "node_modules", "npm", "bin", "npm-cli.js"),
		join(dir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")
	];
}
function locateNpmCliJsInDirs(dirs) {
	for (const dir of dirs) {
		if (!isAbsolute(dir)) continue;
		for (const candidate of npmCliJsCandidates(dir)) if (existsSync(candidate)) return candidate;
	}
}
function locateNpmCliJs(extraSearchDirs = []) {
	const nodeDir = dirname(process$1.execPath);
	const directCandidates = [
		join(nodeDir, "npm-cli.js"),
		join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
		join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
		join(nodeDir, "..", "node_modules", "npm", "bin", "npm-cli.js")
	];
	for (const candidate of directCandidates) if (existsSync(candidate)) return candidate;
	return locateNpmCliJsInDirs([...(process$1.env.PATH ?? "").split(delimiter).filter(Boolean), ...extraSearchDirs]);
}
async function globalNpmPrefix(signal) {
	const cli = locateNpmCliJs();
	if (!cli) return void 0;
	const result = await runBoundedCommand(process$1.execPath, [
		cli,
		"prefix",
		"-g"
	], {
		timeoutMs: 4e3,
		signal
	});
	return result.code === 0 && !result.timedOut && !result.aborted && !result.overflowed ? result.stdout.trim() : void 0;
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
		if (process$1.platform === "win32") for (const runtime of [process$1.execPath, process$1.env.DSH_NODE_EXECUTABLE]) {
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
		let mayHaveChanged = false;
		const beforeChange = async () => {
			mayHaveChanged = true;
			await this.options.onBeforeChange?.(kernelId);
			controller.signal.throwIfAborted();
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
				const original = source?.kind === "agy" ? agyFileIdentity(source.path) : void 0;
				if (source?.kind === "agy" && !original) throw new Error("The Antigravity installation path changed. Refresh and try again.");
				let latest;
				if (operation === "upgrade") {
					latest = await this.latestVersion(kernelId, signal);
					if (!isNewerVersion(latest, current.version)) throw new Error("No newer release could be verified.");
				}
				signal.throwIfAborted();
				if (source && (operation === "uninstall" || source.kind === "npm")) await beforeChange();
				signal.throwIfAborted();
				if (kernelId !== "agy") mayHaveChanged = true;
				const result = operation === "uninstall" && source ? await this.uninstall(kernelId, source, signal, pushLine, original) : kernelId === "agy" ? await this.installAgy(signal, pushLine, setStage, latest, beforeChange, original) : await this.installNpm(kernelId, signal, pushLine, setStage, source?.kind === "npm" ? source : void 0, latest);
				signal.throwIfAborted();
				if (!result.ok) throw new Error(result.error ?? "Installation failed.");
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
				if (operation === "uninstall") {
					if (verified.installed && verified.executable?.displayPath === current.executable?.displayPath) throw new Error("The CLI is still installed at the original location.");
					pushLine(verified.installed ? `Removed ${kernelId}. Another installation was detected.` : `Removed ${kernelId}.`);
				} else if (!verified.installed) throw new Error(verified.hint ?? "Installed CLI was not detected on this host.");
				else if (operation === "upgrade" && releaseVersion(verified.version) !== latest) throw new Error("The installed CLI version does not match the requested upgrade.");
				else if (operation === "upgrade" && verified.executable?.displayPath !== current.executable?.displayPath) throw new Error("The installation path changed during the upgrade. Refresh and check the selected CLI.");
				else pushLine(`Installed ${kernelId}${verified.version ? ` (${verified.version})` : ""}.`);
				await this.options.onInstalled?.(kernelId);
				controller.signal.throwIfAborted();
				setStage("complete", {
					progress: 100,
					finishedAt: Date.now()
				});
				return active.view;
			} catch (error) {
				if (mayHaveChanged) {
					this.options.discovery.invalidate(kernelId);
					if (!this.disposed && this.options.onChangeFailed) {
						setStage("verifying", { progressText: "Checking installation state..." });
						try {
							await this.options.onChangeFailed(kernelId);
						} catch {}
					}
				}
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
		signal.throwIfAborted();
		if (this.options.runNpm) return await this.options.runNpm(args, {
			signal,
			onLine
		});
		const extraDirs = await this.options.discovery.getSearchDirs().catch(() => []);
		const npmCli = locateNpmCliJs(extraDirs);
		if (!npmCli) return {
			code: 1,
			output: "Could not locate npm-cli.js next to Node.js or in PATH."
		};
		const res = await runBoundedCommand(process$1.execPath, [npmCli, ...args], {
			env: envForExecutable(process$1.execPath, void 0, { pathDirs: extraDirs }),
			timeoutMs: 6e5,
			maxBytes: 524288,
			signal,
			onLine
		});
		return {
			code: res.aborted || res.timedOut || res.overflowed ? null : res.code,
			output: res.code === 0 ? res.stdout.trim() : `${res.stdout}\n${res.stderr}`.trim(),
			timedOut: res.timedOut,
			...res.spawnError ? { spawnError: res.spawnError } : {}
		};
	}
	async canUseMirror(pkgSpec, signal) {
		const isPublic = (value) => /^https:\/\/registry\.npmjs\.org\/?$/i.test(value);
		const scopeMatch = /^(@[^/]+)\//.exec(pkgSpec);
		if (scopeMatch?.[1]) {
			const scoped = await this.runNpmCommand([
				"config",
				"get",
				`${scopeMatch[1]}:registry`
			], signal, () => {});
			const val = scoped.output.trim();
			if (scoped.code !== 0 || scoped.timedOut || val && val !== "undefined" && !isPublic(val)) return false;
		}
		const base = await this.runNpmCommand([
			"config",
			"get",
			"registry"
		], signal, () => {});
		return base.code === 0 && !base.timedOut && isPublic(base.output.trim());
	}
	npmTarget(source) {
		return [
			...source.global ? ["--global"] : [],
			"--prefix",
			source.prefix
		];
	}
	async uninstall(id, source, signal, pushLine, original) {
		if (source.kind === "agy") {
			if (!original || agyFileIdentity(source.path) !== original) throw new Error("The Antigravity installation path changed. Refresh and try again.");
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
		if (attempt.code === 0 && !attempt.timedOut) return { ok: true };
		return {
			ok: false,
			error: describeNpmFailure(attempt)
		};
	}
	async installAgy(signal, pushLine, setStage, expectedVersion, beforeChange, original) {
		const platform = this.options.agyPlatform ?? agyPlatformKey();
		if (!platform) return {
			ok: false,
			error: `Unsupported platform for agy (${process$1.platform}/${process$1.arch})`
		};
		const manifestUrl = this.manifestUrl(platform);
		const targetDir = this.options.agyBinDir ?? managedAgyBinDir();
		const env = this.options.agyManifestBaseUrl ? {} : await proxyEnv(signal);
		const tarEnv = envForExecutable("tar", void 0, { pathDirs: await this.options.discovery.getSearchDirs().catch(() => []) });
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
			const payloadUrl = new URL(manifest.url);
			if (!this.options.agyManifestBaseUrl && !payloadUrl.href.startsWith("https://storage.googleapis.com/antigravity-public/antigravity-cli/")) throw new Error("Unexpected Antigravity download location.");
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
					signal,
					env: tarEnv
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
					signal,
					env: tarEnv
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
			const stagedPath = join(targetDir, `.agy-${process$1.pid}-${Date.now()}${isWin ? ".exe" : ""}`);
			const finalPath = join(targetDir, finalName);
			try {
				copyFileSync(binaryPath, stagedPath);
				if (!isWin) chmodSync(stagedPath, 493);
				await beforeChange();
				signal.throwIfAborted();
				if (agyFileIdentity(finalPath) !== original) throw new Error("The Antigravity installation path changed. Refresh and try again.");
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
		process$1.once("exit", () => {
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
function effectiveKernelMode(ctx, session, mode) {
	if (mode !== "full-access") return mode;
	const presets = ctx.get("permissionPresets");
	try {
		const preset = presets?.current?.(session);
		if (preset === "auto" || preset && presets?.resolve?.(preset)?.approval === "ask") return "workspace-write";
	} catch (error) {
		warnFallback(ctx, "permission-preset-failed", "Cannot verify the full-access preset; retaining CLI approvals.", error);
		return "workspace-write";
	}
	return mode;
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
			if (mode) return effectiveKernelMode(ctx, session, mode);
			warnFallback(ctx, "sandboxPolicy-resolve-invalid", `sandboxPolicy.resolve returned unsupported mode ${String(rawMode)}; falling back to session events.`);
		} catch (error) {
			warnFallback(ctx, "sandboxPolicy-resolve-failed", "sandboxPolicy.resolve failed; falling back to session events.", error);
		}
		if (typeof sandboxPolicy.overrideOf === "function") try {
			const rawMode = sandboxPolicy.overrideOf(session);
			const mode = permissionModeFrom(rawMode);
			if (mode) return effectiveKernelMode(ctx, session, mode);
			if (rawMode !== void 0) warnFallback(ctx, "sandboxPolicy-override-invalid", `sandboxPolicy.overrideOf returned unsupported mode ${String(rawMode)}; falling back to session events.`);
		} catch (error) {
			warnFallback(ctx, "sandboxPolicy-override-failed", "sandboxPolicy.overrideOf failed; falling back to session events.", error);
		}
	}
	const eventMode = permissionModeFromEvent(lastEventData(ctx, session, "sandbox/mode"));
	if (eventMode) return effectiveKernelMode(ctx, session, eventMode);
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
const keyOf = (sessionId, kernelId) => `${sessionId}\0${kernelId}`;
function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
function optionalString(value) {
	return typeof value === "string" ? value : void 0;
}
function optionalNonNegativeInteger(value) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : void 0;
}
function sanitizeContext(value) {
	if (!isPlainObject(value)) return void 0;
	const context = {};
	if (typeof value.used === "number" && Number.isFinite(value.used)) context.used = value.used;
	if (typeof value.size === "number" && Number.isFinite(value.size)) context.size = value.size;
	if (typeof value.stale === "boolean") context.stale = value.stale;
	return context.used === void 0 && context.size === void 0 && context.stale === void 0 ? void 0 : context;
}
function sanitizePendingContext(value) {
	if (!Array.isArray(value)) return void 0;
	const entries = [];
	for (const raw of value) {
		if (!isPlainObject(raw) || typeof raw.text !== "string") continue;
		entries.push({
			...optionalString(raw.id) !== void 0 ? { id: optionalString(raw.id) } : {},
			...optionalString(raw.key) !== void 0 ? { key: optionalString(raw.key) } : {},
			...optionalString(raw.kind) !== void 0 ? { kind: optionalString(raw.kind) } : {},
			text: raw.text
		});
	}
	return entries;
}
function sanitizeRecord(value, kernelId) {
	if (!isPlainObject(value) || value.route !== kernelId) return void 0;
	const record = { route: kernelId };
	const cliSessionId = optionalString(value.cliSessionId);
	if (cliSessionId !== void 0 && cliSessionId !== "") record.cliSessionId = cliSessionId;
	const cwd = optionalString(value.cwd);
	if (cwd !== void 0) record.cwd = cwd;
	const handedId = optionalString(value.handedId);
	if (handedId !== void 0) record.handedId = handedId;
	const promptHash = optionalString(value.promptHash);
	if (promptHash !== void 0) record.promptHash = promptHash;
	const model = optionalString(value.model);
	if (model !== void 0) record.model = model;
	const effort = optionalString(value.effort);
	if (effort !== void 0) record.effort = effort;
	const context = sanitizeContext(value.context);
	if (context !== void 0) record.context = context;
	const compactions = optionalNonNegativeInteger(value.compactions);
	if (compactions !== void 0) record.compactions = compactions;
	const pendingContext = sanitizePendingContext(value.pendingContext);
	if (pendingContext !== void 0 && pendingContext.length > 0) record.pendingContext = pendingContext;
	if (typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt)) record.updatedAt = value.updatedAt;
	return record;
}
function sessionOfKey(key) {
	const index = key.indexOf("\0");
	return index > 0 ? key.slice(0, index) : void 0;
}
function kernelOfKey(key) {
	const index = key.indexOf("\0");
	if (index <= 0) return void 0;
	const candidate = key.slice(index + 1);
	return isKernelId(candidate) ? candidate : void 0;
}
var KernelSessionStore = class {
	filePath;
	disabled;
	onError;
	records = /* @__PURE__ */ new Map();
	constructor(options = {}) {
		const home = process$1.env.DSH_HOME?.trim() || join(homedir(), ".dsh");
		this.filePath = options.filePath ?? join(home, "storages", "dsh-third-kernel", "sessions.json");
		this.disabled = options.disabled === true;
		this.onError = options.onError;
		if (this.disabled || !existsSync(this.filePath)) return;
		try {
			const parsed = JSON.parse(readFileSync(this.filePath, "utf8"));
			if (!isPlainObject(parsed) || parsed.version !== 1 || !isPlainObject(parsed.sessions)) return;
			for (const [key, value] of Object.entries(parsed.sessions)) {
				const kernelId = kernelOfKey(key);
				if (kernelId === void 0) continue;
				const record = sanitizeRecord(value, kernelId);
				if (record !== void 0) this.records.set(key, record);
			}
		} catch (error) {
			this.onError?.(error);
		}
	}
	get(sessionId, kernelId) {
		return this.records.get(keyOf(sessionId, kernelId));
	}
	all() {
		return [...this.records.values()];
	}
	entriesForSession(sessionId) {
		const prefix = `${sessionId}\0`;
		const out = [];
		for (const [key, record] of this.records) {
			if (!key.startsWith(prefix)) continue;
			const kernelId = kernelOfKey(key);
			if (kernelId === void 0 || record.route !== kernelId) continue;
			out.push({
				kernelId,
				record
			});
		}
		return out;
	}
	patch(sessionId, kernelId, patch) {
		const key = keyOf(sessionId, kernelId);
		const next = {
			...this.records.get(key),
			...patch,
			route: kernelId,
			updatedAt: Date.now()
		};
		this.records.set(key, next);
		this.persist();
		return next;
	}
	/**
	* Remove the stored binding for a forgotten session. Without a kernelId the
	* bindings of every kernel for that session are removed.
	*/
	delete(sessionId, kernelId) {
		let removed = false;
		if (kernelId !== void 0) removed = this.records.delete(keyOf(sessionId, kernelId));
		else for (const key of [...this.records.keys()]) if (sessionOfKey(key) === sessionId) {
			this.records.delete(key);
			removed = true;
		}
		if (removed) this.persist();
		return removed;
	}
	/**
	* Drop bindings whose DSH session is no longer present in `liveSessionIds`.
	* Callers own the decision of which sessions are restorable (archived
	* sessions must be kept by including them in the set).
	*/
	prune(liveSessionIds) {
		let removed = 0;
		for (const key of [...this.records.keys()]) {
			const sessionId = sessionOfKey(key);
			if (sessionId !== void 0 && liveSessionIds.has(sessionId)) continue;
			this.records.delete(key);
			removed += 1;
		}
		if (removed > 0) this.persist();
		return removed;
	}
	flush() {
		this.persist();
	}
	persist() {
		if (this.disabled) return;
		try {
			mkdirSync(dirname(this.filePath), { recursive: true });
			const temp = `${this.filePath}.${process$1.pid}.tmp`;
			writeFileSync(temp, JSON.stringify({
				version: 1,
				sessions: Object.fromEntries(this.records)
			}), { mode: 384 });
			renameSync(temp, this.filePath);
		} catch (error) {
			this.onError?.(error);
		}
	}
};
// src/host/utils/service.ts
function defineService(service) {
	return service;
}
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
	const local = process$1.env.LOCALAPPDATA;
	if (process$1.platform !== "win32" || !isKernelId(id) || !local || !isAbsolute(local) || /[;%"\r\n]|^\\\\/.test(local)) return void 0;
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
		const roots = [managedNpmPrefixDir(), dirname(process$1.execPath)];
		if (process$1.env.APPDATA) roots.push(join(process$1.env.APPDATA, "npm"));
		if (process$1.env.DSH_NODE_EXECUTABLE) roots.push(dirname(process$1.env.DSH_NODE_EXECUTABLE));
		return roots.some((root) => file.toLowerCase().startsWith(`${root}${sep}`.toLowerCase()) && windowsNativeExecutable(root, id)?.file === file);
	} catch {
		return false;
	}
}
/** Check only our entry: the desktop process PATH is not the user's shell PATH. */
function terminalAvailable(id, executable) {
	if (process$1.platform !== "win32") return true;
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
	const system = process$1.env.SystemRoot;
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
// src/host/service/kernel.ts
var KernelRuntime = class {
	ctx;
	discovery;
	installer;
	auth;
	adapter;
	sessionStore;
	activityCalls = new KernelActivityCalls();
	activityToolDisposers = /* @__PURE__ */ new Map();
	previousModels = /* @__PURE__ */ new WeakMap();
	mcpToolAllowlist;
	contextWindowOverrides;
	detected = /* @__PURE__ */ new Map();
	modelCache = /* @__PURE__ */ new Map();
	modelsLoaded = /* @__PURE__ */ new Set();
	changingIdentity = /* @__PURE__ */ new Set();
	pendingDetections = /* @__PURE__ */ new Map();
	inflightProbes = /* @__PURE__ */ new Map();
	adapterHandle;
	registeredRoutes = [];
	lifetime = new AbortController();
	terminalWork = Promise.resolve();
	disposed = false;
	constructor(ctx, config = {}, resolveRequestSession) {
		this.ctx = ctx;
		this.mcpToolAllowlist = [...config.mcpToolAllowlist ?? ["ask_user_question"]];
		this.contextWindowOverrides = parseContextWindowOverrides(config.contextWindowOverrides, (message) => this.ctx.logger?.warn?.(`[${PLUGIN_ID}] ${message}`));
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
				const probe = this.invalidateKernel(kernelId);
				await this.adapter.closeKernel(kernelId);
				await probe?.catch(() => {});
			},
			onChangeFailed: async (kernelId) => {
				if (this.disposed) return;
				this.invalidateKernel(kernelId);
				await this.detectKernel(kernelId, { refresh: true });
			},
			onInstalled: async (kernelId) => {
				this.invalidateKernel(kernelId);
				await this.detectAll({ kernelIds: [kernelId] });
				await this.syncTerminal(kernelId, this.installer.status(kernelId).operation === "uninstall");
			}
		});
		this.auth = new KernelAuthManager({
			discovery: this.discovery,
			...config.openBrowser ? { openBrowser: config.openBrowser } : {},
			onAuthChanged: async (kernelId) => {
				this.changingIdentity.add(kernelId);
				this.invalidateKernel(kernelId);
				try {
					await this.adapter.closeKernel(kernelId);
					await this.detectKernel(kernelId, { refresh: true });
				} finally {
					this.changingIdentity.delete(kernelId);
				}
				this.probeModels(kernelId).catch(() => {});
			}
		});
		this.adapter = new LocalKernelAdapter({
			discovery: this.discovery,
			resolveRequestSession,
			getModels: (kernelId) => this.modelCache.get(kernelId) ?? [],
			probeModels: (kernelId, signal) => this.probeModels(kernelId, signal),
			onAuthChecked: (item) => this.recordRequestAuth(item),
			onModelsDiscovered: (kernelId, models, update) => {
				if (update?.partial) {
					const current = this.modelCache.get(kernelId);
					const selected = models.find((item) => item.id === update.modelId);
					if (current?.length) {
						if (selected?.reasoningEfforts?.length && current.some((item) => item.id === selected.id)) this.setModels(kernelId, current.map((item) => item.id !== selected.id ? item : {
							...item,
							reasoningEfforts: selected.reasoningEfforts,
							defaultReasoningEffort: selected.defaultReasoningEffort
						}));
						return;
					}
					if (models.length && !this.inflightProbes.has(kernelId)) this.setModels(kernelId, models);
					return;
				}
				this.cancelModelProbe(kernelId);
				this.setModels(kernelId, models);
			},
			resolveCwd: (sessionId) => this.sessionCwd(sessionId) ?? defaultCwd(),
			resolvePermissionMode: (sessionId) => resolveSessionPermissionMode(this.ctx, sessionId),
			resolveApprovalPolicy: (sessionId) => resolveSessionApprovalPolicy(this.ctx, sessionId),
			contextWindowOverrides: this.contextWindowOverrides,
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
			},
			beginActivityCall: (sessionId, dshCallId, onAbort) => this.activityCalls.open(sessionId, dshCallId, onAbort),
			forgetActivityCall: (callId) => this.activityCalls.forget(callId),
			hasPendingSteer: (sessionId) => this.ctx.get("agents")?.get(sessionId)?.inbox?.nextStep?.some((message) => message.source?.kind === "user") === true,
			activityToolAvailable: (sessionId) => {
				const agent = this.ctx.get("agents")?.get(sessionId);
				if (agent === void 0 || !this.activityToolDisposers.has(agent)) return false;
				const presets = this.ctx.get("permissionPresets");
				try {
					if (presets?.current?.(agent.session) === "auto") return false;
				} catch {}
				return true;
			}
		});
	}
	syncActivityTools(agent) {
		if (this.disposed) return;
		if (agent) {
			this.syncActivityTool(agent);
			return;
		}
		for (const current of this.ctx.get("agents")?.list() ?? []) {
			if (current.status === "running") continue;
			this.syncActivityTool(current);
		}
	}
	syncActivityTool(agent) {
		const provider = agent.model?.current?.()?.provider;
		const wanted = typeof provider === "string" && kernelIdFromProvider(provider) !== void 0;
		const existing = this.activityToolDisposers.get(agent);
		if (wanted && existing === void 0) try {
			const dispose = agent.ctx.tools.register(kernelActivityTool(this.activityCalls));
			this.activityToolDisposers.set(agent, dispose);
		} catch (error) {
			this.ctx.logger?.warn?.(`[${PLUGIN_ID}] kernel activity tool could not be registered for this agent`, error);
		}
		else if (!wanted && existing !== void 0) {
			try {
				existing();
			} catch {}
			this.activityToolDisposers.delete(agent);
		}
	}
	releaseAgent(agent) {
		const dispose = this.activityToolDisposers.get(agent);
		if (dispose === void 0) return;
		try {
			dispose();
		} catch {}
		this.activityToolDisposers.delete(agent);
	}
	resolveMcpTools(sessionId, options) {
		const allow = new Set(this.mcpToolAllowlist);
		if (allow.size === 0) return [];
		const agent = sessionId ? this.ctx.get("agents")?.get(sessionId) : void 0;
		const tools = this.ctx.get("tools");
		let listed = [];
		try {
			listed = tools?.getAll?.(agent) ?? [];
		} catch {}
		if (listed.length === 1 && listed[0]?.name === "run_code" && !allow.has("run_code")) listed = [];
		const entries = /* @__PURE__ */ new Map();
		for (const entry of listed) {
			const name = entry?.name;
			if (typeof name === "string") entries.set(name, entry);
		}
		for (const name of allow) {
			if (entries.has(name)) continue;
			try {
				entries.set(name, typeof tools?.registered === "function" ? tools.registered(name, agent) : tools?.get?.(name, agent));
			} catch {}
		}
		for (const tool of options.tools ?? []) if (!entries.has(tool.name)) entries.set(tool.name, tool);
		return [...entries.values()].flatMap((raw) => {
			if (!raw || typeof raw !== "object") return [];
			const entry = raw;
			if (typeof entry.name !== "string" || !allow.has(entry.name)) return [];
			return [{
				name: entry.name,
				description: typeof entry.description === "string" ? entry.description : "",
				inputSchema: flattenToolSchema(entry.parameters ?? {
					type: "object",
					properties: {}
				})
			}];
		});
	}
	hostApi() {
		return defineService({
			context: (sessionId) => this.sessionStore.entriesForSession(sessionId).map(({ kernelId, record }) => ({
				...record,
				kernelId
			})),
			ask: (request) => this.askKernel(request),
			note: (request) => this.noteKernel(request),
			compact: (request) => this.compactKernel(request)
		});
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
		const agent = this.ctx.get("agents")?.get(sessionId);
		if (!agent) return void 0;
		return this.ctx.get("workingDirectory")?.get?.(agent.session) ?? agent.session.header.cwd;
	}
	async resolveExecutable(kernelId, signal) {
		const detected = await this.discovery.recheckAuth(kernelId, signal);
		this.recordRequestAuth(detected);
		if (!detected.installed || !detected.executable) throw new Error(`${KERNEL_META[kernelId].name} CLI is not installed.`);
		if (detected.auth === "missing") throw new Error(`${KERNEL_META[kernelId].name} is not signed in.`);
		if (!canUseKernel(detected)) {
			if (detected.authError === "network") throw new Error(`Cannot reach ${KERNEL_META[kernelId].name}. Check your network or proxy settings and retry.`);
			throw new Error(`Could not verify the ${KERNEL_META[kernelId].name} sign-in state.`);
		}
		return detected.executable;
	}
	async withMaintenanceSession(kernelId, sessionId, options, work) {
		return this.adapter.withMaintenance(sessionId, kernelId, options.signal, async (signal, resumeId, boundCwd) => {
			const cwd = boundCwd ?? options.cwd ?? this.sessionCwd(sessionId) ?? process$1.cwd();
			const executable = await this.resolveExecutable(kernelId, signal);
			signal.throwIfAborted();
			const session = await driverFor(kernelId).openSession(executable, {
				cwd,
				...resumeId ? {
					resumeId,
					resumeOnly: true
				} : { ephemeral: true },
				permissionMode: "read-only",
				approvalPolicy: "never",
				signal,
				...options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}
			});
			const validate = () => {
				signal.throwIfAborted();
				if (resumeId && (session.resumed !== true || session.id !== resumeId || session.idConfirmed === false)) throw Object.assign(/* @__PURE__ */ new Error("The saved local kernel session could not be resumed for maintenance."), { code: "LOCAL_AGENT_SESSION_LOST" });
			};
			try {
				validate();
				const result = await work(session, signal);
				validate();
				return result;
			} finally {
				await session.close().catch(() => {});
			}
		});
	}
	async runOneShot(kernelId, sessionId, request) {
		return this.withMaintenanceSession(kernelId, sessionId, request, async (session, signal) => {
			let text = "";
			let errorMessage;
			await session.runTurn({
				blocks: [{
					type: "text",
					text: request.prompt
				}],
				...request.systemPrompt ? { systemPrompt: request.systemPrompt } : {},
				cwd: session.cwd,
				permissionMode: "read-only",
				approvalPolicy: "never",
				signal
			}, (event) => {
				if (event.type === "text") text += event.text;
				else if (event.type === "error") errorMessage = event.message;
				else if (event.type === "permission") {
					const reject = event.options.find((option) => option.kind === "reject_once");
					event.reply(reject?.optionId ?? null);
				} else if (event.type === "question") event.reply(null);
			});
			if (errorMessage) throw new Error(errorMessage);
			return text;
		});
	}
	async askKernel(request) {
		const kernelId = this.resolveKernelId(request.sessionId, request.kernelId);
		const cwd = request.cwd ?? this.sessionCwd(request.sessionId) ?? process$1.cwd();
		return this.runOneShot(kernelId, void 0, {
			...request,
			cwd
		});
	}
	async noteKernel(request) {
		const kernelId = this.resolveKernelId(request.sessionId, request.kernelId);
		return this.runOneShot(kernelId, request.sessionId, request);
	}
	async compactKernel(request) {
		const kernelId = this.resolveKernelId(request.sessionId, request.kernelId);
		const compacted = await this.withMaintenanceSession(kernelId, request.sessionId, request, async (session, signal) => {
			return session.compact ? session.compact(signal) : false;
		});
		if (compacted) recordCompaction(this.sessionStore, request.sessionId, kernelId);
		return compacted;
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
	cancelModelProbe(id) {
		const active = this.inflightProbes.get(id);
		this.inflightProbes.delete(id);
		active?.controller.abort();
		return active?.promise;
	}
	invalidateKernel(id) {
		this.pendingDetections.delete(id);
		this.modelCache.delete(id);
		this.modelsLoaded.delete(id);
		return this.cancelModelProbe(id);
	}
	recordRequestAuth(item) {
		const id = item.id;
		if (this.disposed || this.changingIdentity.has(id) || this.discovery.current(id) !== item) return;
		const previous = this.detected.get(id);
		if (!previous?.installed || !item.installed || previous.executable?.displayPath !== item.executable?.displayPath || previous.version !== item.version) return;
		this.detected.set(id, item);
		if (item.auth === "missing" && previous.auth !== "missing" || previous.authViaProvider !== item.authViaProvider) {
			this.cancelModelProbe(id);
			this.modelCache.delete(id);
			this.modelsLoaded.delete(id);
			if (this.registeredRoutes.includes(providerFromKernelId(id))) this.ctx.emit("llm/models-updated", providerFromKernelId(id));
		}
	}
	detectKernel(id, opts) {
		const pending = this.pendingDetections.get(id);
		if (pending && !opts.refresh && !opts.authOnly) return pending;
		const signal = this.lifetime.signal;
		const run = (opts.authOnly ? this.discovery.recheckAuth(id, signal) : this.discovery.detectOne(id, {
			refresh: opts.refresh,
			signal
		})).then(async (item) => {
			signal.throwIfAborted();
			if (this.pendingDetections.get(id) !== run) return false;
			const previous = this.detected.get(id);
			this.detected.set(id, item);
			const changedCli = !item.installed || previous?.executable?.displayPath !== item.executable?.displayPath || previous?.version !== item.version;
			const loggedOut = item.auth === "missing" && previous?.auth !== "missing";
			if (previous?.installed && (changedCli || loggedOut || previous.authViaProvider !== item.authViaProvider)) {
				this.cancelModelProbe(id);
				this.modelCache.delete(id);
				this.modelsLoaded.delete(id);
				if (changedCli || loggedOut || canUseKernel(item)) await this.adapter.closeKernel(id);
				signal.throwIfAborted();
				if (this.pendingDetections.get(id) !== run) return false;
				if (this.registeredRoutes.includes(providerFromKernelId(id))) this.ctx.emit("llm/models-updated", providerFromKernelId(id));
			}
			this.syncAdapterRoutes();
			return true;
		}).finally(() => {
			if (this.pendingDetections.get(id) === run) this.pendingDetections.delete(id);
		});
		this.pendingDetections.set(id, run);
		return run;
	}
	async detectAll(opts = {}) {
		const ids = opts.kernelIds && opts.kernelIds.length > 0 ? opts.kernelIds : KERNEL_IDS;
		await Promise.all(ids.map(async (id) => {
			if (await this.detectKernel(id, opts) && !this.modelsLoaded.has(id)) this.probeModels(id).catch(() => {});
		}));
		return this.snapshotAll();
	}
	async refreshKernel(kernelId, opts = {}) {
		if (await this.detectKernel(kernelId, { refresh: true }) && opts.probeModels) {
			this.cancelModelProbe(kernelId);
			await this.probeModels(kernelId).catch(() => {});
		}
		return this.snapshotOne(kernelId);
	}
	canPublishModels(id) {
		const item = this.detected.get(id);
		if (this.disposed || this.changingIdentity.has(id) || !item?.installed || !canUseKernel(item)) return false;
		const { stage } = this.installer.status(id);
		return [
			"idle",
			"verifying",
			"complete",
			"cancelled",
			"failed"
		].includes(stage);
	}
	async probeModels(kernelId, signal) {
		const item = this.detected.get(kernelId);
		if (!item?.executable || !this.canPublishModels(kernelId)) return [];
		signal?.throwIfAborted();
		const existing = this.inflightProbes.get(kernelId);
		if (existing) return await existing.promise;
		const controller = new AbortController();
		const scoped = AbortSignal.any([
			this.lifetime.signal,
			controller.signal,
			...signal ? [signal] : []
		]);
		const promise = driverFor(kernelId).listModels(item.executable, {
			cwd: process$1.cwd(),
			signal: scoped
		}).then((models) => {
			if (scoped.aborted || this.inflightProbes.get(kernelId)?.controller !== controller || !this.canPublishModels(kernelId)) return [];
			this.setModels(kernelId, models);
			return models;
		}).finally(() => {
			if (this.inflightProbes.get(kernelId)?.controller === controller) this.inflightProbes.delete(kernelId);
		});
		this.inflightProbes.set(kernelId, {
			controller,
			promise
		});
		return await promise;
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
			...info?.authError ? { authError: info.authError } : {},
			...info?.authViaProvider ? { authViaProvider: true } : {},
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
			if (this.auth.isBusy(kernelId)) throw new Error("Finish or cancel sign-in or sign-out first.");
			job = this.installer.start(kernelId, action === "start" ? "install" : action, req.expectedPath);
		} else if (req.action === "cancel") job = await this.installer.cancel(req.kernelId);
		else job = this.installer.status(req.kernelId);
		return {
			job,
			kernel: this.snapshotOne(req.kernelId)
		};
	}
	async handleAuth(req) {
		if (req.action === "login" || req.action === "allow-chatgpt-login" || req.action === "logout") {
			const { stage } = this.installer.status(req.kernelId);
			if (![
				"idle",
				"complete",
				"failed",
				"cancelled"
			].includes(stage)) throw new Error("Finish or cancel installation first.");
		}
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
			if (!canUseKernel(detected)) {
				if (detected.authError === "network") throw new Error(`无法连接 ${KERNEL_META[req.kernelId].name} 服务，请检查网络或代理设置后重试，无需重新登录。`);
				throw new Error(`无法确认 ${KERNEL_META[req.kernelId].name} 的登录状态，请在插件设置中重新检测后重试。`);
			}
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
		for (const dispose of this.activityToolDisposers.values()) try {
			dispose();
		} catch {}
		this.activityToolDisposers.clear();
		this.activityCalls.failAll(/* @__PURE__ */ new Error("Local kernel plugin disposed."));
	}
	isDisposed() {
		return this.disposed;
	}
	setModels(kernelId, models) {
		if (!this.canPublishModels(kernelId)) return;
		this.modelCache.set(kernelId, models);
		this.modelsLoaded.add(kernelId);
		const provider = providerFromKernelId(kernelId);
		if (this.registeredRoutes.includes(provider)) try {
			this.ctx.emit("llm/models-updated", provider);
		} catch {}
	}
};
/**
* The CLI condensed its own thread: the usage sample is stale until it reports
* again, and the Session's compaction count moves with it.
*/
function recordCompaction(store, sessionId, kernelId) {
	const current = store.get(sessionId, kernelId);
	store.patch(sessionId, kernelId, {
		context: {
			...current?.context ?? {},
			stale: true
		},
		compactions: (current?.compactions ?? 0) + 1
	});
}
const instances = [];
function currentRuntime() {
	for (let i = instances.length - 1; i >= 0; i--) {
		const instance = instances[i];
		if (!instance.isDisposed()) return instance;
	}
	throw new Error("The third-kernel service is not active.");
}
function removeInstance(runtime) {
	const index = instances.indexOf(runtime);
	if (index >= 0) instances.splice(index, 1);
}
function handleFor(runtime) {
	return {
		ctx: runtime.ctx,
		hostApi: () => runtime.hostApi(),
		startup: () => runtime.startup(),
		detectAll: (opts = {}) => runtime.detectAll(opts),
		refreshKernel: (kernelId, opts = {}) => runtime.refreshKernel(kernelId, opts),
		handleInstall: (req) => runtime.handleInstall(req),
		handleAuth: (req) => runtime.handleAuth(req),
		selectKernelOnSession: (req) => runtime.selectKernelOnSession(req),
		closeSession: async (sessionId) => {
			await runtime.adapter.closeSession(sessionId);
			runtime.activityCalls.failSession(sessionId, /* @__PURE__ */ new Error("Local kernel session closed."));
		},
		syncActivityTools: (agent) => runtime.syncActivityTools(agent),
		requestSteerBoundary: (agent) => {
			const provider = agent.model?.current?.()?.provider;
			const kernelId = provider && kernelIdFromProvider(provider);
			if (kernelId) runtime.adapter.requestSteerBoundary(String(agent.id), kernelId);
		},
		releaseAgent: (agent) => runtime.releaseAgent(agent),
		isDisposed: () => runtime.isDisposed(),
		dispose: async () => {
			removeInstance(runtime);
			await runtime.dispose();
		}
	};
}
const kernel = defineService({
	/** Create the host service owned by one plugin effect. */
	create(ctx, config = {}, resolveRequestSession) {
		for (let i = instances.length - 1; i >= 0; i--) {
			const previous = instances[i];
			if (previous.ctx !== ctx) continue;
			instances.splice(i, 1);
			previous.dispose();
		}
		const runtime = new KernelRuntime(ctx, config, resolveRequestSession);
		instances.push(runtime);
		return handleFor(runtime);
	},
	hostApi() {
		return currentRuntime().hostApi();
	},
	startup() {
		return currentRuntime().startup();
	},
	detectAll(opts = {}) {
		return currentRuntime().detectAll(opts);
	},
	refreshKernel(kernelId, opts = {}) {
		return currentRuntime().refreshKernel(kernelId, opts);
	},
	handleInstall(req) {
		return currentRuntime().handleInstall(req);
	},
	handleAuth(req) {
		return currentRuntime().handleAuth(req);
	},
	selectKernelOnSession(req) {
		return currentRuntime().selectKernelOnSession(req);
	},
	closeSession(sessionId) {
		return currentRuntime().adapter.closeSession(sessionId);
	}
});
// src/host/server/routes/input.ts
async function readObject(event) {
	const body = await readBody$1(event);
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new HTTPError({
		status: 400,
		message: "Request body must be a JSON object."
	});
	return body;
}
function kernelIdOf(raw) {
	if (!isKernelId(raw)) throw new HTTPError({
		status: 400,
		message: "kernelId must be one of \"codex\", \"claude\", or \"agy\"."
	});
	return raw;
}
// src/host/server/routes/auth.post.ts
var auth_post_default = defineHandler(async (event) => {
	const body = await readObject(event);
	const kernelId = kernelIdOf(body.kernelId);
	const action = body.action;
	if (action !== "status" && action !== "login" && action !== "allow-chatgpt-login" && action !== "submit" && action !== "cancel" && action !== "logout") throw new HTTPError({
		status: 400,
		message: "Unknown authentication action."
	});
	if (action === "allow-chatgpt-login" && kernelId !== "codex") throw new HTTPError({
		status: 400,
		message: "allow-chatgpt-login is only supported for Codex."
	});
	const method = body.method;
	if (method !== void 0 && (kernelId !== "codex" || action !== "login" || method !== "device-code" && method !== "api-key")) throw new HTTPError({
		status: 400,
		message: "Invalid login method for this kernel or action."
	});
	return kernel.handleAuth({
		method,
		kernelId,
		action,
		loginId: typeof body.loginId === "string" ? body.loginId : void 0,
		code: typeof body.code === "string" ? body.code : void 0,
		force: body.force === true
	});
});
// src/host/server/routes/backends.get.ts
var backends_get_default = defineHandler(async (event) => {
	const refresh = String(getQuery(event).refresh) === "1";
	return { kernels: await kernel.detectAll({ refresh }) };
});
// src/host/server/routes/detect.post.ts
var detect_post_default = defineHandler(async (event) => {
	const body = await readObject(event);
	const kernelIds = Array.isArray(body.kernelIds) ? body.kernelIds.map(kernelIdOf) : void 0;
	return { kernels: await kernel.detectAll({
		kernelIds,
		authOnly: body.authOnly === true,
		refresh: body.refresh !== false
	}) };
});
// src/host/server/routes/install.post.ts
var install_post_default = defineHandler(async (event) => {
	const body = await readObject(event);
	const kernelId = kernelIdOf(body.kernelId);
	const action = body.action;
	if (action !== "start" && action !== "cancel" && action !== "status" && action !== "check" && action !== "upgrade" && action !== "uninstall") throw new HTTPError({
		status: 400,
		message: "Unknown installation action."
	});
	if (action === "uninstall" || action === "upgrade") {
		if (typeof body.expectedPath !== "string" || !body.expectedPath) throw new HTTPError({
			status: 400,
			message: "Missing expected installation path."
		});
		return kernel.handleInstall({
			kernelId,
			action,
			expectedPath: body.expectedPath
		});
	}
	return kernel.handleInstall({
		kernelId,
		action
	});
});
// src/host/server/routes/models.refresh.post.ts
var models_refresh_post_default = defineHandler(async (event) => {
	const body = await readObject(event);
	return { kernel: await kernel.refreshKernel(kernelIdOf(body.kernelId), { probeModels: true }) };
});
// src/host/server/routes/select.post.ts
var select_post_default = defineHandler(async (event) => {
	const body = await readObject(event);
	const kernelId = body.kernelId === null ? null : kernelIdOf(body.kernelId);
	const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
	if (!sessionId) throw new HTTPError({
		status: 400,
		message: "sessionId is required."
	});
	return kernel.selectKernelOnSession({
		sessionId,
		kernelId,
		model: typeof body.model === "string" ? body.model : void 0,
		reasoningEffort: typeof body.reasoningEffort === "string" ? body.reasoningEffort : void 0
	});
});
// src/host/server/index.ts
const authorize = defineHandler(async (event) => {
	const options = getServerOptions(event);
	event.res.headers.set("cache-control", "no-store");
	const admission = await options.admit(event);
	if ("rejection" in admission) throw new HTTPError({
		status: admission.rejection === 403 ? 403 : 401,
		message: admission.rejection === 403 ? "origin_denied" : "owner_required"
	});
	if (admission.peer.principal.kind !== "owner") throw new HTTPError({
		status: 401,
		message: "owner_required"
	});
});
const server = defineWebServer((app) => {
	app.use(authorize);
	app.get(`${API_PREFIX}/backends`, backends_get_default);
	app.post(`${API_PREFIX}/detect`, detect_post_default);
	app.post(`${API_PREFIX}/models/refresh`, models_refresh_post_default);
	app.post(`${API_PREFIX}/install`, install_post_default);
	app.post(`${API_PREFIX}/auth`, auth_post_default);
	app.post(`${API_PREFIX}/select`, select_post_default);
});
// src/host/apply.ts
function apply(ctx, config = {}) {
	ctx.effect(() => {
		const sessions = bindRequestSessions(ctx);
		const service = kernel.create(ctx, config, sessions.resolve);
		const disposeRoutes = server(ctx, { admit: (event) => ctx.connection.admit({ headers: event.req.headers }) });
		const disposeHostApi = typeof ctx.provide === "function" ? ctx.provide("thirdKernel", service.hostApi()) : () => {};
		const disposeAgentListener = ctx.on("agent/disposed", ({ agent }) => {
			service.releaseAgent(agent);
			service.closeSession(String(agent.id)).catch(() => {});
		}, { global: true });
		const disposeAgentStatusListener = ctx.on("agent/status", ({ agent }) => {
			service.syncActivityTools(agent);
		}, { global: true });
		const disposeInboxListener = ctx.on("agent/inbox/inserted", ({ agent, message }) => {
			if (message.source?.kind === "user" && agent.inbox?.nextStep?.some((item) => item.id === message.id)) service.requestSteerBoundary(agent);
		}, { global: true });
		service.syncActivityTools();
		if (!config.disableStartupProbe) service.startup().catch((error) => {
			ctx.logger?.warn?.(`[${PLUGIN_ID}] startup kernel detection failed`, error);
		});
		return async () => {
			sessions.dispose();
			disposeAgentListener();
			disposeAgentStatusListener();
			disposeInboxListener();
			disposeHostApi();
			disposeRoutes();
			await service.dispose();
		};
	}, `${PLUGIN_ID}: local CLI kernel host`);
}
// src/index.ts
const name = PLUGIN_ID;
const inject = [
	"connection",
	"connection:authentication",
	"llm",
	"webServer"
];
export { API_PREFIX, KERNEL_IDS, KERNEL_META, KERNEL_ROUTE_MAP, PLUGIN_ID, ROUTE_PREFIX, apply, inject, kernelIdFromProvider, name, providerFromKernelId };
