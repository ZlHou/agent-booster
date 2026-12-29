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
assert.equal(clientExports.inject.length, 0, "inject must be an empty array");
assert.equal(typeof clientExports.apply, "function", "apply must be exported");
assert.equal(typeof clientExports.AgentBoosterSettingsPage, "function", "settings component must be exported");

// Verify multi-version slot registration (settings.section, settings.plugins.tab, settings.plugin.item).
const registered = [];
const mockCtx = {
	get(name) {
		if (name === "slots") {
			return {
				register(descriptor, component) {
					registered.push({ name: descriptor.name, id: descriptor.id, component });
					return () => {};
				},
			};
		}
		return null;
	},
};

const dispose = clientExports.apply(mockCtx);
assert.deepEqual(
	registered.map((r) => r.name),
	["settings.section", "settings.plugins.tab", "settings.plugin.item"],
);
assert.equal(typeof dispose, "function", "apply must return a disposer");
dispose();

// Verify graceful no-op on hosts where slots is absent or throws.
const throwingCtx = {
	get(name) {
		if (name === "slots") {
			return {
				register() {
					throw new Error("slot not supported");
				},
			};
		}
		return null;
	},
};
const dispose2 = clientExports.apply(throwingCtx);
assert.equal(typeof dispose2, "function");
dispose2();

// Verify rendered tree doesn't crash without backend.
const tree = clientExports.AgentBoosterSettingsPage({ api: null });
assert.ok(tree && tree.type === "div");

console.log("PASS: lib/client.js __ModuleLoader__ contract and multi-version slot tests succeeded.");
