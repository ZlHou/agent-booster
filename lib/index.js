import { fileURLToPath } from "node:url";
import { SKILL_NAME, SKILL_DESCRIPTION, SKILL_CONTENT } from "./skill-content.js";
import { createBoosterStore, redactText } from "./store.js";
import { triggerSessionNudge } from "./session-driver.js";

const PROVIDER_NAME = "agent-booster";
const BUNDLED_SKILL_RANK = 600;
const SKILL_DIR_URL = new URL("../skills/agent-booster/", import.meta.url);
const SKILL_MD_URL = new URL("../skills/agent-booster/SKILL.md", import.meta.url);
const RESOURCE_BASE = {
	kind: "directory",
	path: fileURLToPath(SKILL_DIR_URL),
};

const INVOCATION = {
	modelInvocable: true,
	userInvocable: true,
};

const CANDIDATE = {
	name: SKILL_NAME,
	description: SKILL_DESCRIPTION,
	invocation: INVOCATION,
	provider: PROVIDER_NAME,
	source: "bundled",
	resourceBase: RESOURCE_BASE,
	rank: BUNDLED_SKILL_RANK,
	locator: SKILL_MD_URL,
};

const DEFINITION = {
	name: SKILL_NAME,
	description: SKILL_DESCRIPTION,
	invocation: INVOCATION,
	provider: PROVIDER_NAME,
	source: "bundled",
	resourceBase: RESOURCE_BASE,
	content: SKILL_CONTENT,
};

const provider = {
	name: PROVIDER_NAME,
	list: () => Promise.resolve([CANDIDATE]),
	get: () => Promise.resolve(DEFINITION),
};

/** Cordis plugin name. */
export const name = "agent-booster-review";

/** Service required by the bundled skill provider. */
export const inject = ["skills"];

const API_PREFIX = "/api/agent-booster";

const DESTRUCTIVE_CMD_RE = /\b(rm\s+-rf|git\s+push\s+--force|git\s+reset\s+--hard|mkfs\.|dd\s+if=|chmod\s+-R\s+777)\b/i;
const SECRET_LEAK_RE =
	/\b(sk-[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|(?:api[_-]?key|secret|password|token)\s*[:=]\s*['"]?[A-Za-z0-9_./+=-]{12,})/i;

function isAdvisorOrigin(event) {
	if (!event || typeof event !== "object") return false;
	if (event.sourceKind === "advisor") return true;
	if (event.source && typeof event.source === "object" && event.source.kind === "advisor") return true;
	if (typeof event.content === "string" && event.content.startsWith("[Agent Booster | advisor")) return true;
	if (typeof event.text === "string" && event.text.startsWith("[Agent Booster | advisor")) return true;
	return false;
}

/**
 * Deterministic, read-only, fail-closed review evaluator used by DSH hooks
 * and POST /api/agent-booster/review. Always excludes advisor-injected
 * messages to prevent self-review loops.
 */
export function evaluateReviewEvent(store, event = {}, hookName = "hook") {
	const cfg = store.getConfig();
	if (cfg.disabled) return { skipped: true, reason: "kill_switch_enabled" };
	if (cfg.autoReview === false) return { skipped: true, reason: "auto_review_disabled" };
	if (isAdvisorOrigin(event)) return { skipped: true, reason: "self_review_excluded" };

	const serialized = (() => {
		if (typeof event.params === "string") return event.params;
		if (typeof event.text === "string") return event.text;
		if (typeof event.content === "string") return event.content;
		try {
			return JSON.stringify(event.params ?? event.arguments ?? event.message ?? event);
		} catch {
			return "";
		}
	})();

	const hitDestructive = DESTRUCTIVE_CMD_RE.test(serialized);
	const hitSecret = SECRET_LEAK_RE.test(serialized);
	const sessionKey = event.sessionKey || event.sessionId || event.session?.key || event.session?.id || undefined;
	const toolName = event.toolName || event.tool || (hookName.includes("message") ? "session.message" : "unknown");

	if (!hitDestructive && !hitSecret) {
		if (event.logAllow === true) {
			store.appendAuditLog({
				decision: "allow",
				action: "allow",
				riskLevel: "low",
				severity: "info",
				toolName,
				mode: cfg.mode,
				enforcement: cfg.enforcement,
				reviewerPath: "rule",
				sessionKey,
				guardianSummary: redactText(`Checked via ${hookName} on ${toolName}${cfg.reviewModel ? ` [model:${cfg.reviewModel}]` : ""}: clean`),
			});
		}
		return { reviewed: true, decision: "allow", block: false };
	}

	const tags = [hitDestructive && "destructive_command", hitSecret && "secret_detected"].filter(Boolean).join("+");
	const summary = redactText(
		`Matched ${tags} on ${toolName} via ${hookName}${cfg.reviewModel ? ` [model:${cfg.reviewModel}]` : ""}`,
	);
	const shouldBlock = cfg.enforcement === "enforce" && (cfg.enforceBeforeToolCall === true || event.forceEnforce === true);

	const record = store.appendAuditLog({
		decision: shouldBlock ? "deny" : "allow",
		action: shouldBlock ? "block" : "audit",
		riskLevel: "high",
		severity: "blocker",
		toolName,
		mode: cfg.mode,
		enforcement: cfg.enforcement,
		reviewerPath: "rule",
		wouldDeny: !shouldBlock,
		sessionKey,
		guardianSummary: summary,
	});

	if (shouldBlock) {
		return {
			reviewed: true,
			decision: "deny",
			block: true,
			blockReason: `Agent Booster blocked high-risk call: ${summary}`,
			record,
		};
	}
	return {
		reviewed: true,
		decision: "allow",
		wouldDeny: true,
		block: false,
		record,
	};
}

function tryAttachDshReviewHooks(ctx, store) {
	if (!ctx || typeof ctx.on !== "function") return [];
	const attached = [];
	for (const eventName of ["before_tool_call", "tool/before", "tool:before", "tool_call", "session/message", "message"]) {
		try {
			ctx.on(eventName, (event) => {
				const res = evaluateReviewEvent(store, event, eventName);
				if (res && res.block) {
					return { block: true, blockReason: res.blockReason };
				}
				return undefined;
			});
			attached.push(eventName);
		} catch {
			// Event name not supported on this host — skip safely.
		}
	}
	return attached;
}

function sendNodeJson(res, status, data) {
	if (typeof res.status === "function" && typeof res.json === "function") {
		res.status(status).json(data);
		return;
	}
	if (typeof res.writeHead === "function" && typeof res.end === "function") {
		res.writeHead(status, {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
		});
		res.end(JSON.stringify(data));
	}
}

async function parseJsonBody(req) {
	if (req && req.body && typeof req.body === "object") return req.body;
	if (!req || typeof req.on !== "function") return {};
	return new Promise((resolveBody) => {
		let raw = "";
		req.on("data", (chunk) => {
			if (raw.length < 1024 * 1024) raw += chunk;
		});
		req.on("end", () => {
			try {
				resolveBody(raw.trim() ? JSON.parse(raw) : {});
			} catch {
				resolveBody({});
			}
		});
		req.on("error", () => resolveBody({}));
	});
}

async function handleApiRequest(req, res, store, ctx) {
	const method = String(req?.method || "GET").toUpperCase();
	let urlObj;
	try {
		urlObj = new URL(req?.url || "/", "http://127.0.0.1");
	} catch {
		sendNodeJson(res, 400, { error: "invalid URL" });
		return;
	}
	const pathname = urlObj.pathname;
	const q = urlObj.searchParams;

	try {
		if (method === "GET" && pathname === `${API_PREFIX}/snapshot`) {
			sendNodeJson(res, 200, store.getSnapshot({
				sessionKey: q.get("sessionKey") || undefined,
				decision: q.get("decision") || "all",
				severity: q.get("severity") || "all",
				query: q.get("query") || "",
				limit: Number(q.get("limit") || 100),
			}));
			return;
		}
		if (method === "GET" && pathname === `${API_PREFIX}/audit/verify`) {
			sendNodeJson(res, 200, store.verifyAuditChain());
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/mode`) {
			const body = await parseJsonBody(req);
			sendNodeJson(res, 200, store.setMode(body.mode));
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/constraints`) {
			const body = await parseJsonBody(req);
			sendNodeJson(res, 200, store.saveConstraints(body.layers || {}));
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/enforcement`) {
			const body = await parseJsonBody(req);
			sendNodeJson(res, 200, store.setEnforcement(body.enforcement));
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/policy`) {
			const body = await parseJsonBody(req);
			sendNodeJson(res, 200, store.setPolicy(body));
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/review`) {
			const body = await parseJsonBody(req);
			sendNodeJson(res, 200, evaluateReviewEvent(store, body, body.hook || "api.review"));
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/session/nudge`) {
			const body = await parseJsonBody(req);
			const result = await triggerSessionNudge({
				store,
				host: ctx,
				harness: body.harness || "dsh",
				sessionKey: body.sessionKey || null,
				reason: body.reason || "",
				force: Boolean(body.force),
			});
			sendNodeJson(res, 200, result);
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/kill-switch`) {
			const body = await parseJsonBody(req);
			sendNodeJson(res, 200, store.setKillSwitch(Boolean(body.disabled)));
			return;
		}
		const resolveMatch = pathname.match(/^\/api\/agent-booster\/queue\/([^/]+)\/resolve$/);
		if (method === "POST" && resolveMatch) {
			const id = decodeURIComponent(resolveMatch[1]);
			const body = await parseJsonBody(req);
			sendNodeJson(res, 200, store.resolveDecision(id, body));
			return;
		}
		sendNodeJson(res, 404, { error: "not found" });
	} catch (err) {
		sendNodeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
	}
}

/**
 * Mount `/api/agent-booster/*` on DSH's native `webServer` service when present
 * (via a child `ctx.inject(["webServer"])` scope so headless hosts still boot).
 */
function tryMountDshWebServer(ctx, store) {
	if (typeof ctx.inject !== "function") return;
	try {
		ctx.inject(["webServer"], (webCtx) => {
			const ws = webCtx.webServer;
			if (!ws || typeof ws.register !== "function") return;
			const register = () => {
				try {
					return ws.register({
						kind: "prefix",
						path: API_PREFIX,
						handler: (req, res) => handleApiRequest(req, res, store, ctx),
					});
				} catch {
					return () => {};
				}
			};
			if (typeof webCtx.effect === "function") {
				webCtx.effect(register, "agent-booster-review: web api routes");
			} else {
				register();
			}
		});
	} catch {
		// Host without dynamic inject(["webServer"]) — keep skill provider active.
	}
}

/**
 * Optionally mount `/api/agent-booster/*` routes on Express-style HTTP servers
 * when exposed by older or alternative hosts.
 */
function tryMountHttpRoutes(ctx, store) {
	const server = typeof ctx.get === "function"
		? (ctx.get("server") || ctx.get("web") || ctx.get("http"))
		: null;
	if (!server || typeof server.get !== "function" || typeof server.post !== "function") {
		return;
	}

	try {
		server.get(`${API_PREFIX}/snapshot`, (req, res) => {
			const q = req?.query || {};
			sendNodeJson(res, 200, store.getSnapshot({
				sessionKey: q.sessionKey || undefined,
				decision: q.decision || "all",
				severity: q.severity || "all",
				query: q.query || "",
				limit: Number(q.limit || 100),
			}));
		});
		server.post(`${API_PREFIX}/mode`, async (req, res) => {
			try {
				const body = await parseJsonBody(req);
				sendNodeJson(res, 200, store.setMode(body.mode));
			} catch (err) {
				sendNodeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post(`${API_PREFIX}/constraints`, async (req, res) => {
			try {
				const body = await parseJsonBody(req);
				sendNodeJson(res, 200, store.saveConstraints(body.layers || {}));
			} catch (err) {
				sendNodeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post(`${API_PREFIX}/queue/:id/resolve`, async (req, res) => {
			try {
				const id = req?.params?.id || "";
				const body = await parseJsonBody(req);
				sendNodeJson(res, 200, store.resolveDecision(id, body));
			} catch (err) {
				sendNodeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post(`${API_PREFIX}/enforcement`, async (req, res) => {
			try {
				const body = await parseJsonBody(req);
				sendNodeJson(res, 200, store.setEnforcement(body.enforcement));
			} catch (err) {
				sendNodeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post(`${API_PREFIX}/kill-switch`, async (req, res) => {
			try {
				const body = await parseJsonBody(req);
				sendNodeJson(res, 200, store.setKillSwitch(Boolean(body.disabled)));
			} catch (err) {
				sendNodeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post(`${API_PREFIX}/policy`, async (req, res) => {
			try {
				const body = await parseJsonBody(req);
				sendNodeJson(res, 200, store.setPolicy(body));
			} catch (err) {
				sendNodeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post(`${API_PREFIX}/review`, async (req, res) => {
			try {
				const body = await parseJsonBody(req);
				sendNodeJson(res, 200, evaluateReviewEvent(store, body, body.hook || "api.review"));
			} catch (err) {
				sendNodeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post(`${API_PREFIX}/session/nudge`, async (req, res) => {
			try {
				const body = await parseJsonBody(req);
				const result = await triggerSessionNudge({
					store,
					host: ctx,
					harness: body.harness || "dsh",
					sessionKey: body.sessionKey || null,
					reason: body.reason || "",
					force: Boolean(body.force),
				});
				sendNodeJson(res, 200, result);
			} catch (err) {
				sendNodeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.get(`${API_PREFIX}/audit/verify`, (_req, res) => {
			sendNodeJson(res, 200, store.verifyAuditChain());
		});
	} catch {
		// Host server contract mismatch — keep skill provider active without crashing.
	}
}

/**
 * Register the bundled `agent-booster` skill on `ctx.skills`, expose the
 * `agentBoosterUi` local-state service, and attach optional DSH `webServer`
 * and Express-style HTTP/remote hooks for the Web client (`lib/client.js`).
 */
export function apply(ctx, config = {}) {
	if (typeof ctx.skills.registerProvider === "function") {
		ctx.skills.registerProvider(() => provider);
	} else if (typeof ctx.skills.register === "function") {
		ctx.skills.register({
			...DEFINITION,
			provider: "runtime",
		});
	}

	const store = createBoosterStore({
		stateDir: config.stateDir || ".agent-booster",
		defaultMode: config.defaultMode || "approval",
		defaultAutoDrive: typeof config.autoDrive === "boolean" ? config.autoDrive : true,
		defaultInjectInfo: typeof config.injectInfo === "boolean" ? config.injectInfo : false,
		maxAuditEntries: config.maxAuditEntries || 500,
	});

	const uiService = {
		getSnapshot: (filters = {}) => Promise.resolve(store.getSnapshot(filters)),
		setMode: ({ mode }) => Promise.resolve(store.setMode(mode)),
		setPolicy: (patch = {}) => Promise.resolve(store.setPolicy(patch)),
		setEnforcement: ({ enforcement }) => Promise.resolve(store.setEnforcement(enforcement)),
		setKillSwitch: ({ disabled }) => Promise.resolve(store.setKillSwitch(Boolean(disabled))),
		saveConstraints: ({ layers }) => Promise.resolve(store.saveConstraints(layers)),
		resolveDecision: ({ id, status, chosenOption, reason }) =>
			Promise.resolve(store.resolveDecision(id, { status, chosenOption, reason })),
		nudgeSession: ({ sessionKey, reason, force, harness } = {}) =>
			triggerSessionNudge({
				store,
				host: ctx,
				harness: harness || "dsh",
				sessionKey: sessionKey || null,
				reason: reason || "",
				force: Boolean(force),
			}),
		reviewEvent: (event = {}) => Promise.resolve(evaluateReviewEvent(store, event, event.hook || "uiService.review")),
		getAuditLogs: (filters = {}) => Promise.resolve(store.getAuditLogs(filters)),
		verifyAuditChain: () => Promise.resolve(store.verifyAuditChain()),
	};

	if (typeof ctx.provide === "function") {
		try {
			ctx.provide("agentBoosterUi", uiService);
		} catch {
			// Ignore duplicate/unsupported provide on older hosts.
		}
	}

	const remote = typeof ctx.get === "function" ? ctx.get("remote") : null;
	if (remote && typeof remote.register === "function") {
		try {
			remote.register("agentBoosterUi", uiService);
		} catch {
			// Ignore remote mismatch on hosts without generic register().
		}
	}

	tryAttachDshReviewHooks(ctx, store);
	tryMountDshWebServer(ctx, store);
	tryMountHttpRoutes(ctx, store);
}

export default { name, inject, apply };
