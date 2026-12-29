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
 * Register the bundled `agent-booster` skill on `ctx.skills`, and expose the
 * optional `agentBoosterUi` local-state service for Web management pages.
 * Uses `registerProvider` on current DSH releases and falls back to `register`
 * if running against an older registry implementation.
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
		saveConstraints: ({ layers }) => Promise.resolve(store.saveConstraints(layers)),
		resolveDecision: ({ id, status, chosenOption }) =>
			Promise.resolve(store.resolveDecision(id, { status, chosenOption })),
		getAuditLogs: (filters = {}) => Promise.resolve(store.getAuditLogs(filters)),
	};

	if (typeof ctx.provide === "function") {
		ctx.provide("agentBoosterUi", uiService);
	}

	const remote = typeof ctx.get === "function" ? ctx.get("remote") : null;
	if (remote && typeof remote.register === "function") {
		remote.register("agentBoosterUi", uiService);
	}
}

export default { name, inject, apply };
