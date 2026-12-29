import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import openclawPlugin from "../lib/openclaw.js";
import controlUiPlugin from "../src/openclaw-control-ui.js";

const tmpDir = mkdtempSync(join(tmpdir(), "ab-openclaw-test-"));

try {
  // 1. Minimal host call must succeed safely
  openclawPlugin.register({});
  assert.equal(openclawPlugin.id, "agent-booster-review");
  assert.equal(controlUiPlugin.id, "agent-booster-review");

  // 2. Full registration: RPCs, CLI, before_tool_call hook
  const rpcs = new Map();
  const hooks = new Map();
  const cliCommands = [];

  openclawPlugin.register({
    pluginConfig: {
      stateDir: tmpDir,
      mode: "advisor",
      enforcement: "enforce",
      enforceBeforeToolCall: true,
      maxAuditEntries: 50,
    },
    registerGatewayMethod(name, handler) {
      rpcs.set(name, handler);
    },
    registerCli(registrar, opts) {
      cliCommands.push({ registrar, opts });
    },
    on(eventName, handler) {
      hooks.set(eventName, handler);
    },
  });

  for (const required of [
    "agent-booster.snapshot",
    "agent-booster.mode.set",
    "agent-booster.enforcement.set",
    "agent-booster.kill-switch.set",
    "agent-booster.constraints.save",
    "agent-booster.queue.resolve",
    "agent-booster.audit.verify",
  ]) {
    assert.ok(rpcs.has(required), `Missing RPC method: ${required}`);
  }
  assert.equal(cliCommands.length, 1);
  assert.ok(hooks.has("before_tool_call"), "Missing before_tool_call hook");

  // Helper to invoke callback-style OpenClaw RPC handler
  async function invokeRpc(name, params = {}) {
    return new Promise((resolve, reject) => {
      rpcs.get(name)({
        params,
        respond(ok, payload, error) {
          if (ok) resolve(payload);
          else reject(new Error(error?.message || "rpc error"));
        },
      });
    });
  }

  // Initial snapshot
  const snap0 = await invokeRpc("agent-booster.snapshot", { limit: 10 });
  assert.equal(snap0.config.mode, "advisor");
  assert.equal(snap0.pluginConfig.enforceBeforeToolCall, true);

  // Mode, enforcement, constraints
  const afterMode = await invokeRpc("agent-booster.mode.set", { mode: "progression" });
  assert.equal(afterMode.mode, "progression");

  const afterEnf = await invokeRpc("agent-booster.enforcement.set", { enforcement: "audit" });
  assert.equal(afterEnf.enforcement, "audit");

  const savedConstraints = await invokeRpc("agent-booster.constraints.save", {
    layers: { project: ["Always test OpenClaw plugin changes"] },
  });
  assert.deepEqual(savedConstraints.layers.project, ["Always test OpenClaw plugin changes"]);

  // Hook: destructive command + leaked secret -> blocked because pluginConfig.enforcement === "enforce"
  const hook = hooks.get("before_tool_call");
  const blocked = hook({
    toolName: "bash",
    params: { command: "rm -rf /tmp/x && OPENAI_API_KEY=sk-1234567890abcdefghijklmnop" },
  });
  assert.equal(blocked.block, true);
  assert.ok(!blocked.blockReason.includes("sk-1234567890"), "Secret must be redacted from blockReason");

  // Safe command passes (undefined = no decision)
  assert.equal(hook({ toolName: "bash", params: { command: "echo hello" } }), undefined);

  // Audit chain verification
  const verified = await invokeRpc("agent-booster.audit.verify");
  assert.equal(verified.valid, true);
  assert.equal(verified.total, 1);
  assert.equal(verified.verified, 1);

  // Kill-switch pauses hook
  const killed = await invokeRpc("agent-booster.kill-switch.set", { disabled: true });
  assert.equal(killed.disabled, true);
  assert.equal(
    hook({ toolName: "bash", params: { command: "rm -rf /tmp/y" } }),
    undefined,
  );

  // 3. Control UI plugin registration & minimal fake DOM mount
  const navRegs = [];
  const pageRegs = [];
  const disposeAll = controlUiPlugin.activate({
    ui: {
      registerNavigation(entry) {
        navRegs.push(entry);
        return () => {};
      },
      registerPage(entry) {
        pageRegs.push(entry);
        return () => {};
      },
    },
  });
  assert.equal(navRegs.length, 1);
  assert.equal(navRegs[0].id, "agent-booster");
  assert.equal(pageRegs.length, 1);
  assert.equal(pageRegs[0].id, "agent-booster");
  assert.equal(typeof pageRegs[0].mount, "function");
  disposeAll();

  console.log("PASS: OpenClaw Option C plugin (RPC, CLI, before_tool_call, Control UI entry) tests succeeded.");
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
