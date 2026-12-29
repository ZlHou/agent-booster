import { fileURLToPath } from "node:url";
import { SKILL_NAME, SKILL_DESCRIPTION, SKILL_CONTENT } from "./skill-content.js";
import { createBoosterStore } from "./store.js";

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

/**
 * Optionally mount `/api/agent-booster/*` routes on DSH's HTTP/Web server when
 * exposed by the host, without hard-requiring any specific web server package.
 */
function tryMountHttpRoutes(ctx, store) {
	const server = typeof ctx.get === "function"
		? (ctx.get("server") || ctx.get("web") || ctx.get("http"))
		: null;
	if (!server || typeof server.get !== "function" || typeof server.post !== "function") {
		return;
	}

	const replyJson = (res, status, data) => {
		if (typeof res.status === "function" && typeof res.json === "function") {
			res.status(status).json(data);
			return;
		}
		if (typeof res.writeHead === "function" && typeof res.end === "function") {
			res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
			res.end(JSON.stringify(data));
		}
	};

	const parseBody = async (req) => {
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
	};

	try {
		server.get("/api/agent-booster/snapshot", (req, res) => {
			const q = req?.query || {};
			replyJson(res, 200, store.getSnapshot({
				decision: q.decision || "all",
				severity: q.severity || "all",
				query: q.query || "",
				limit: Number(q.limit || 100),
			}));
		});
		server.post("/api/agent-booster/mode", async (req, res) => {
			try {
				const body = await parseBody(req);
				replyJson(res, 200, store.setMode(body.mode));
			} catch (err) {
				replyJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post("/api/agent-booster/constraints", async (req, res) => {
			try {
				const body = await parseBody(req);
				replyJson(res, 200, store.saveConstraints(body.layers || {}));
			} catch (err) {
				replyJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post("/api/agent-booster/queue/:id/resolve", async (req, res) => {
			try {
				const id = req?.params?.id || "";
				const body = await parseBody(req);
				replyJson(res, 200, store.resolveDecision(id, body));
			} catch (err) {
				replyJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post("/api/agent-booster/enforcement", async (req, res) => {
			try {
				const body = await parseBody(req);
				replyJson(res, 200, store.setEnforcement(body.enforcement));
			} catch (err) {
				replyJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.post("/api/agent-booster/kill-switch", async (req, res) => {
			try {
				const body = await parseBody(req);
				replyJson(res, 200, store.setKillSwitch(Boolean(body.disabled)));
			} catch (err) {
				replyJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
		});
		server.get("/api/agent-booster/audit/verify", (_req, res) => {
			replyJson(res, 200, store.verifyAuditChain());
		});
	} catch {
		// Host server contract mismatch — keep skill provider active without crashing.
	}
}

/**
 * Register the bundled `agent-booster` skill on `ctx.skills`, expose the
 * `agentBoosterUi` local-state service, and attach optional HTTP/remote hooks
 * for the DSH Web client (`lib/client.js`).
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
		maxAuditEntries: config.maxAuditEntries || 500,
	});

	const uiService = {
		getSnapshot: (filters = {}) => Promise.resolve(store.getSnapshot(filters)),
		setMode: ({ mode }) => Promise.resolve(store.setMode(mode)),
		setEnforcement: ({ enforcement }) => Promise.resolve(store.setEnforcement(enforcement)),
		setKillSwitch: ({ disabled }) => Promise.resolve(store.setKillSwitch(Boolean(disabled))),
		saveConstraints: ({ layers }) => Promise.resolve(store.saveConstraints(layers)),
		resolveDecision: ({ id, status, chosenOption, reason }) =>
			Promise.resolve(store.resolveDecision(id, { status, chosenOption, reason })),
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

	tryMountHttpRoutes(ctx, store);
}

export default { name, inject, apply };
