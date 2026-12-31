import { fileURLToPath } from "node:url";
import { SKILL_NAME, SKILL_DESCRIPTION, SKILL_CONTENT } from "./skill-content.js";
import { createBoosterStore, redactText, matchCustomConstraint } from "./store.js";
import { triggerSessionNudge } from "./session-driver.js";
import { createAdvisorEngine, extractVisibleTextFromEvent } from "./advisor-llm.js";
import { discoverHarnessModels } from "./harness-models.js";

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
	if (event.kind === "advisor" || event.data?.kind === "advisor") return true;
	if (event.sourceKind === "advisor" || event.data?.sourceKind === "advisor") return true;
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
	const hitConstraint = typeof store.getConstraints === "function" ? matchCustomConstraint(store.getConstraints(), serialized) : "";
	const sessionKey = event.sessionKey || event.sessionId || event.session?.key || event.session?.id || undefined;
	const toolName = event.toolName || event.tool || (hookName.includes("message") ? "session.message" : "unknown");

	if (!hitDestructive && !hitSecret && !hitConstraint) {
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

	const tags = [hitDestructive && "destructive_command", hitSecret && "secret_detected", hitConstraint && `custom_constraint(${hitConstraint})`].filter(Boolean).join("+");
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

const ASSISTANT_EVENT_TYPES = new Set([
	"assistant/message",
	"assistant.message",
	"assistant_message",
	"agent/message",
	"agent.message",
	"message/assistant",
	"turn/assistant",
]);
const USER_EVENT_TYPES = new Set([
	"user/message",
	"user.message",
	"user_message",
	"message/user",
]);
const TOOL_EVENT_TYPES = new Set([
	"tool/call",
	"tool.call",
	"tool_call",
	"tool/before",
]);

function extractSessionKey(sess, ev) {
	return (
		(sess && (sess.id || sess.key || sess.sessionId || sess.sessionKey)) ||
		ev?.sessionId ||
		ev?.sessionKey ||
		ev?.session_id ||
		ev?.data?.sessionId ||
		ev?.data?.sessionKey ||
		ev?.session?.id ||
		ev?.session?.key ||
		null
	);
}

function extractRole(ev) {
	return String(
		ev?.role ||
		ev?.data?.role ||
		ev?.data?.message?.role ||
		ev?.message?.role ||
		""
	).toLowerCase();
}

function tryAttachOptionalLlm(ctx, advisor) {
	if (!ctx || typeof ctx.inject !== "function" || !advisor || typeof advisor.setLlmService !== "function") return;
	try {
		ctx.inject(["llm"], (llmCtx) => {
			try {
				const svc = llmCtx.llm || (typeof llmCtx.get === "function" ? llmCtx.get("llm") : null);
				if (svc && typeof svc.stream === "function") {
					advisor.setLlmService(svc);
				}
			} catch {
				// Optional llm service not ready.
			}
		});
	} catch {
		// Host without dynamic inject(["llm"]) — keep deterministic fallback.
	}
}

function tryAttachDshReviewHooks(ctx, store, rememberReply, advisor, rememberUserMsg, getUserMsg) {
	if (!ctx || typeof ctx.on !== "function") return [];
	const attached = [];
	const recentReplies = new Map();

	const isDuplicateReply = (sk, txt) => {
		const key = `${sk || "__default__"}::${txt.slice(0, 120)}::${txt.length}`;
		const now = Date.now();
		const prev = recentReplies.get(key);
		if (prev && now - prev < 2000) return true;
		recentReplies.set(key, now);
		if (recentReplies.size > 100) {
			for (const [k, ts] of recentReplies) {
				if (now - ts > 10000) recentReplies.delete(k);
			}
		}
		return false;
	};

	const scheduleAdvisorTurnReview = (sk, txt, hookName) => {
		if (!advisor || typeof advisor.reviewTurn !== "function") return;
		Promise.resolve(
			advisor.reviewTurn({
				sessionKey: sk,
				userMessage: getUserMsg ? getUserMsg(sk) : "",
				assistantReply: txt,
			}),
		)
			.then((review) => {
				if (!review) return;
				const latestCfg = store.getConfig();
				store.appendAuditLog({
					decision: review.severity === "blocker" ? "deny" : "allow",
					action: review.shouldInject ? "advisor_review" : "observe",
					riskLevel: review.severity === "blocker" ? "high" : review.severity === "concern" ? "medium" : "low",
					severity: review.severity || "info",
					toolName: "assistant.message",
					mode: latestCfg.mode,
					enforcement: latestCfg.enforcement,
					reviewerPath: review.source === "llm" ? "llm" : "rule",
					sessionKey: sk || undefined,
					advisorSummary: redactText(`[${review.severity}] ${review.summary}`).slice(0, 260),
					guardianSummary: redactText(`Reviewed ${hookName}: ${review.summary}`).slice(0, 240),
				});
				if (latestCfg.mode === "progression" && latestCfg.autoDrive !== false && review.shouldInject) {
					return triggerSessionNudge({
						store,
						host: ctx,
						harness: "dsh",
						sessionKey: sk,
						lastAgentReply: txt,
						customPrompt: review.source === "llm" && review.guidance ? `[${review.severity}] ${review.guidance}` : "",
						deliveryMode: review.severity === "blocker" ? "steer" : "followup",
					});
				}
				return undefined;
			})
			.catch((err) => {
				// Record review error instead of silently losing the event.
				try {
					const latestCfg = store.getConfig();
					store.appendAuditLog({
						decision: "allow",
						action: "observe",
						riskLevel: "low",
						severity: "info",
						toolName: "assistant.message",
						mode: latestCfg.mode,
						enforcement: latestCfg.enforcement,
						reviewerPath: "rule",
						sessionKey: sk || undefined,
						advisorSummary: redactText(`[info] review fallback: ${err instanceof Error ? err.message : String(err)}`).slice(0, 260),
					});
				} catch {
					// Never crash host event loop on async review error.
				}
			});
	};

	const handleAssistantReply = (sk, txt, hookName) => {
		if (!txt || typeof txt !== "string" || !txt.trim()) return { block: false };
		const cleanTxt = txt.trim();
		if (isDuplicateReply(sk, cleanTxt)) return { block: false, duplicate: true };
		if (rememberReply) rememberReply(sk, cleanTxt);
		// Synchronous deterministic safety check first
		const syncRes = evaluateReviewEvent(store, { sessionKey: sk, toolName: "assistant.message", text: cleanTxt }, hookName);
		if (syncRes && syncRes.block) return syncRes;
		// Asynchronous Advisor turn review (DSH llm.stream with deterministic rule fallback)
		scheduleAdvisorTurnReview(sk, cleanTxt, hookName);
		return syncRes || { reviewed: true, decision: "allow", block: false };
	};

	// 1. Native DSH `session/event`: (session, event) => ...
	//    Observes visible user/assistant turns & tool calls without reading removed session.events.
	try {
		ctx.on("session/event", (session, event) => {
			const ev = event && typeof event === "object" ? event : session;
			const sess = event && typeof event === "object" ? session : null;
			if (!ev || typeof ev !== "object" || isAdvisorOrigin(ev)) return;
			const cfg = store.getConfig();
			if (cfg.disabled || cfg.autoReview === false) return;

			const evType = String(ev.type || "").toLowerCase();
			const role = extractRole(ev);
			const sk = extractSessionKey(sess, ev);

			if (USER_EVENT_TYPES.has(evType) || (evType === "message" && role === "user")) {
				const txt = extractVisibleTextFromEvent(ev);
				if (txt && rememberUserMsg) rememberUserMsg(sk, txt);
				if (txt) evaluateReviewEvent(store, { sessionKey: sk, toolName: "user.message", text: txt }, "session/event:user");
				return;
			}

			if (TOOL_EVENT_TYPES.has(evType)) {
				const data = ev.data && typeof ev.data === "object" ? ev.data : ev;
				evaluateReviewEvent(
					store,
					{
						sessionKey: sk,
						toolName: data.name || data.toolName || "tool.call",
						params: data.arguments ?? data.params ?? data.input ?? data,
					},
					"session/event:tool/call",
				);
				return;
			}

			const isAssistantMsg =
				ASSISTANT_EVENT_TYPES.has(evType) ||
				((evType === "message" || evType === "session/message" || evType === "response/completed") &&
					(role === "assistant" || role === "agent" || role === "model"));

			if (isAssistantMsg) {
				const txt = extractVisibleTextFromEvent(ev);
				if (!txt) return;
				handleAssistantReply(sk, txt, `session/event:${evType}`);
			}
		});
		attached.push("session/event");
	} catch {
		// Host without session/event.
	}

	// 2. Native DSH `tools/pre-execute` waterfall: returns { kind: "allow" | "ask" | "deny", reason }
	try {
		ctx.on("tools/pre-execute", (exec, next) => {
			const target = exec && typeof exec === "object" ? exec : {};
			const sk = extractSessionKey(null, target);
			const res = evaluateReviewEvent(
				store,
				{
					sessionKey: sk,
					toolName: target.toolName || target.name || target.tool || "tool",
					params: target.args ?? target.arguments ?? target.params ?? target.input ?? target,
				},
				"tools/pre-execute",
			);
			if (res && res.block) {
				return { kind: "deny", reason: res.blockReason };
			}
			return typeof next === "function" ? next() : { kind: "allow" };
		});
		attached.push("tools/pre-execute");
	} catch {
		// Host without tools/pre-execute.
	}

	// 3. Native DSH `agent/turn-stopping`: continue incomplete multi-route exploration on turn stop
	try {
		ctx.on("agent/turn-stopping", (info) => {
			const cfg = store.getConfig();
			if (cfg.disabled || cfg.autoReview === false || cfg.mode !== "progression" || cfg.autoDrive === false) return;
			const sk = extractSessionKey(null, info);
			const exp = typeof store.getExploration === "function" ? store.getExploration(sk) : null;
			if (exp && exp.status === "exploring" && Array.isArray(exp.routes) && exp.routes.some((r) => !r.tried)) {
				const untried = exp.routes.filter((r) => !r.tried).map((r) => `(${r.index}) ${r.text}`).join("；");
				Promise.resolve(
					triggerSessionNudge({
						store,
						host: ctx,
						harness: "dsh",
						sessionKey: sk,
						customPrompt: `当前多路线实测尚未完成，仍有未尝试路线：${untried}。请先在安全可逆前提下完成剩余路线尝试并对比结果后再结束本轮规划。`,
						deliveryMode: "followup",
					}),
				).catch(() => {});
			}
		});
		attached.push("agent/turn-stopping");
	} catch {
		// Host without agent/turn-stopping.
	}

	// 4. Backward-compatible legacy hooks (also trigger advisor turn review for assistant replies)
	for (const eventName of [
		"before_tool_call",
		"tool/before",
		"tool:before",
		"tool_call",
		"session/message",
		"message",
		"assistant_message",
		"agent/message",
		"assistant.message",
	]) {
		try {
			ctx.on(eventName, (event) => {
				if (event && typeof event === "object" && !isAdvisorOrigin(event) && eventName.includes("message")) {
					const role = extractRole(event);
					if (!role || role === "assistant" || role === "agent" || role === "model") {
						const txt = extractVisibleTextFromEvent(event);
						const sk = extractSessionKey(null, event);
						if (txt) {
							const res = handleAssistantReply(sk, txt, eventName);
							if (res && res.block) {
								return { block: true, blockReason: res.blockReason };
							}
							return undefined;
						}
					}
				}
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

function safeGetHostConfig(ctx) {
	if (!ctx || typeof ctx !== "object") return undefined;
	try {
		const cfg = ctx.config;
		if (cfg && typeof cfg === "object") return cfg;
	} catch {
		// Cordis 4 proxy throws 'cannot get property "config" without inject'.
	}
	if (typeof ctx.get === "function") {
		try {
			const cfg = ctx.get("config");
			if (cfg && typeof cfg === "object") return cfg;
		} catch {
			// Optional config service not registered.
		}
	}
	return undefined;
}

function buildDshSnapshot(store, ctx, filters = {}) {
	const discovered = discoverHarnessModels({
		harness: "dsh",
		hostConfig: safeGetHostConfig(ctx),
	});
	return {
		...store.getSnapshot(filters),
		availableModels: discovered.models,
		modelSources: discovered.sources,
	};
}

async function handleApiRequest(req, res, store, ctx, getCachedReply, advisor) {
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
			sendNodeJson(res, 200, buildDshSnapshot(store, ctx, {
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
		if (method === "POST" && pathname === `${API_PREFIX}/constraints/session`) {
			const body = await parseJsonBody(req);
			sendNodeJson(res, 200, store.addConstraint(body.layer || "session", body.text || ""));
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/rounds/reset`) {
			sendNodeJson(res, 200, store.resetRounds());
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/session/nudge`) {
			const body = await parseJsonBody(req);
			const sk = body.sessionKey || null;
			const cached = typeof getCachedReply === "function" ? getCachedReply(sk) : "";
			const result = await triggerSessionNudge({
				store,
				host: ctx,
				harness: body.harness || "dsh",
				sessionKey: sk,
				reason: body.reason || "",
				lastAgentReply: typeof body.lastAgentReply === "string" && body.lastAgentReply.trim() ? body.lastAgentReply : cached,
				customPrompt: typeof body.customPrompt === "string" ? body.customPrompt : "",
				deliveryMode: typeof body.deliveryMode === "string" ? body.deliveryMode : "followup",
				force: Boolean(body.force),
			});
			sendNodeJson(res, 200, result);
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/constraints/remove`) {
			const body = await parseJsonBody(req);
			sendNodeJson(res, 200, store.removeConstraint(body.layer || "session", body.text || ""));
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/advisor/ask`) {
			const body = await parseJsonBody(req);
			const sk = body.sessionKey || null;
			const cached = typeof getCachedReply === "function" ? getCachedReply(sk) : "";
			const ans = advisor
				? await advisor.askAdvisor({ sessionKey: sk, question: body.question || "", lastAgentReply: body.lastAgentReply || cached })
				: { answered: false, answer: "Advisor engine unavailable." };
			sendNodeJson(res, 200, ans);
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/advisor/reset`) {
			const body = await parseJsonBody(req);
			const resObj = advisor ? advisor.resetSession(body.sessionKey || null) : { reset: true };
			sendNodeJson(res, 200, resObj);
			return;
		}
		if (method === "POST" && pathname === `${API_PREFIX}/exploration/clear`) {
			const body = await parseJsonBody(req);
			sendNodeJson(res, 200, { cleared: true, exploration: store.clearExploration(body.sessionKey || null) });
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
function tryMountDshWebServer(ctx, store, getCachedReply, advisor) {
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
						handler: (req, res) => handleApiRequest(req, res, store, ctx, getCachedReply, advisor),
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
function tryMountHttpRoutes(ctx, store, getCachedReply) {
	const server = typeof ctx.get === "function"
		? (ctx.get("server") || ctx.get("web") || ctx.get("http"))
		: null;
	if (!server || typeof server.get !== "function" || typeof server.post !== "function") {
		return;
	}

	try {
		server.get(`${API_PREFIX}/snapshot`, (req, res) => {
			const q = req?.query || {};
			sendNodeJson(res, 200, buildDshSnapshot(store, ctx, {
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
		server.post(`${API_PREFIX}/constraints/session`, async (req, res) => {
			try {
				const body = await parseJsonBody(req);
				sendNodeJson(res, 200, store.addConstraint(body.layer || "session", body.text || ""));
			} catch (err) {
				sendNodeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post(`${API_PREFIX}/rounds/reset`, (_req, res) => {
			try {
				sendNodeJson(res, 200, store.resetRounds());
			} catch (err) {
				sendNodeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post(`${API_PREFIX}/session/nudge`, async (req, res) => {
			try {
				const body = await parseJsonBody(req);
				const sk = body.sessionKey || null;
				const cached = typeof getCachedReply === "function" ? getCachedReply(sk) : "";
				const result = await triggerSessionNudge({
					store,
					host: ctx,
					harness: body.harness || "dsh",
					sessionKey: sk,
					reason: body.reason || "",
					lastAgentReply: typeof body.lastAgentReply === "string" && body.lastAgentReply.trim() ? body.lastAgentReply : cached,
					customPrompt: typeof body.customPrompt === "string" ? body.customPrompt : "",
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

	const latestReplies = new Map();
	const rememberReply = (sk, text) => {
		if (typeof text !== "string" || !text.trim()) return;
		const key = sk || "__default__";
		latestReplies.set(key, redactText(text.trim()).slice(0, 4000));
		if (latestReplies.size > 50) {
			const oldest = latestReplies.keys().next().value;
			if (oldest !== undefined) latestReplies.delete(oldest);
		}
	};
	const getCachedReply = (sk) => latestReplies.get(sk || "__default__") || latestReplies.get("__default__") || "";
	const latestUserMsgs = new Map();
	const rememberUserMsg = (sk, text) => {
		if (typeof text !== "string" || !text.trim()) return;
		latestUserMsgs.set(sk || "__default__", redactText(text.trim()).slice(0, 2000));
	};
	const getUserMsg = (sk) => latestUserMsgs.get(sk || "__default__") || "";
	const advisor = createAdvisorEngine({ store, host: ctx });

	const uiService = {
		getSnapshot: (filters = {}) => Promise.resolve(buildDshSnapshot(store, ctx, filters)),
		setMode: ({ mode }) => Promise.resolve(store.setMode(mode)),
		setPolicy: (patch = {}) => Promise.resolve(store.setPolicy(patch)),
		setEnforcement: ({ enforcement }) => Promise.resolve(store.setEnforcement(enforcement)),
		setKillSwitch: ({ disabled }) => Promise.resolve(store.setKillSwitch(Boolean(disabled))),
		removeConstraint: ({ layer, text } = {}) => Promise.resolve(store.removeConstraint(layer || "session", text || "")),
		clearExploration: ({ sessionKey } = {}) => Promise.resolve({ cleared: true, exploration: store.clearExploration(sessionKey || null) }),
		resetRounds: () => Promise.resolve(store.resetRounds()),
		saveConstraints: ({ layers }) => Promise.resolve(store.saveConstraints(layers)),
		addSessionConstraint: ({ layer, text } = {}) => Promise.resolve(store.addConstraint(layer || "session", text || "")),
		resolveDecision: ({ id, status, chosenOption, reason }) =>
			Promise.resolve(store.resolveDecision(id, { status, chosenOption, reason })),
		nudgeSession: ({ sessionKey, reason, lastAgentReply, customPrompt, deliveryMode, force, harness } = {}) =>
			triggerSessionNudge({
				store,
				host: ctx,
				harness: harness || "dsh",
				sessionKey: sessionKey || null,
				reason: reason || "",
				lastAgentReply: typeof lastAgentReply === "string" && lastAgentReply.trim() ? lastAgentReply : getCachedReply(sessionKey),
				customPrompt: typeof customPrompt === "string" ? customPrompt : "",
				deliveryMode: typeof deliveryMode === "string" ? deliveryMode : "followup",
				force: Boolean(force),
			}),
		askAdvisor: ({ sessionKey, question, lastAgentReply } = {}) =>
			advisor.askAdvisor({
				sessionKey: sessionKey || null,
				question: question || "",
				lastAgentReply: typeof lastAgentReply === "string" && lastAgentReply.trim() ? lastAgentReply : getCachedReply(sessionKey),
			}),
		resetAdvisorSession: ({ sessionKey } = {}) => Promise.resolve(advisor.resetSession(sessionKey || null)),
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

	tryAttachOptionalLlm(ctx, advisor);
	const attachedHooks = tryAttachDshReviewHooks(ctx, store, rememberReply, advisor, rememberUserMsg, getUserMsg);
	void attachedHooks;
	tryMountDshWebServer(ctx, store, getCachedReply, advisor);
	tryMountHttpRoutes(ctx, store, getCachedReply);
}

export default { name, inject, apply };
