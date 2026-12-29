import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const clientCode = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");

let loadedModule = null;
const sandbox = {
	window: {
		__ModuleLoader__: {
			load(def) {
				loadedModule = def;
			},
		},
	},
	URLSearchParams,
	setTimeout,
	clearTimeout,
	fetch: async () => ({ ok: true, json: async () => ({}) }),
};

runInNewContext(clientCode, sandbox, { filename: "lib/client.js" });

assert.ok(loadedModule, "window.__ModuleLoader__.load was not called");
assert.equal(loadedModule.id, "agent-booster-review", "client module id must match package name");

const mockReact = {
	createElement: (type, props, ...children) => ({ type, props, children }),
	useState: (init) => [typeof init === "function" ? init() : init, () => {}],
	useEffect: () => {},
	useCallback: (fn) => fn,
};

const clientExports = loadedModule.factory((id) => {
	if (id === "react") return mockReact;
	throw new Error(`Unexpected external module request: ${id}`);
});

assert.equal(Object.prototype.toString.call(clientExports.inject), "[object Array]", "inject must be an array");
assert.equal(clientExports.inject.length, 1, "inject must declare ['slots']");
assert.equal(clientExports.inject[0], "slots", "inject[0] must be 'slots'");
assert.equal(typeof clientExports.apply, "function", "apply must be exported");
assert.equal(typeof clientExports.AgentBoosterSettingsPage, "function", "settings component must be exported");

// 1. Verify DSH 0.4.x contract: slots.inject(name, cb) -> slots.register({ name, id, ... }, comp)
const injectedSlots = [];
const registered = [];
const modernCtx = {
	slots: {
		inject(slotName, callback) {
			injectedSlots.push(slotName);
			return callback();
		},
		register(descriptor, component) {
			registered.push({ name: descriptor.name, id: descriptor.id, component });
			return () => {};
		},
	},
	get() {
		return null;
	},
};

const disposeModern = clientExports.apply(modernCtx);
assert.equal(injectedSlots.join(","), "settings.section,plugins.item");
assert.equal(registered.map((r) => r.name).join(","), "settings.section,plugins.item");
assert.equal(typeof disposeModern, "function", "apply must return a disposer");
disposeModern();

// 2. Verify older hosts without slots.inject fall back to direct register().
const fallbackRegistered = [];
const legacyCtx = {
	get(name) {
		if (name === "slots") {
			return {
				register(descriptor, component) {
					fallbackRegistered.push({ name: descriptor.name, id: descriptor.id, component });
					return () => {};
				},
			};
		}
		return null;
	},
};
const disposeLegacy = clientExports.apply(legacyCtx);
assert.equal(fallbackRegistered.map((r) => r.name).join(","), "settings.section,plugins.item");
disposeLegacy();

// 3. Verify graceful no-op when slots.register throws.
const throwingCtx = {
	slots: {
		register() {
			throw new Error("slot not supported");
		},
	},
	get() {
		return null;
	},
};
const disposeThrow = clientExports.apply(throwingCtx);
assert.equal(typeof disposeThrow, "function");
disposeThrow();

// 4. Verify plugins.item summary view & full view render cleanly.
const summary = clientExports.AgentBoosterSettingsPage({ view: "summary", api: null });
assert.equal(typeof summary, "string");
assert.ok(summary.includes("自动评审推进器"));

const tree = clientExports.AgentBoosterSettingsPage({ api: null });
assert.ok(tree && tree.type === "div");

console.log("PASS: lib/client.js __ModuleLoader__, inject=['slots'], slots.inject, and settings/plugins slot tests succeeded.");
