import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply, evaluateReviewEvent } from "../lib/index.js";
import { createBoosterStore } from "../lib/store.js";

const dir = mkdtempSync(join(tmpdir(), "ab-dsh-hooks-"));

try {
  // 1. Minimal Cordis-like DSH host with ctx.on() and ctx.provide()
  const listeners = new Map();
  let providedUi = null;
  const ctx = {
    skills: { registerProvider: () => {} },
    on(eventName, handler) {
      if (!listeners.has(eventName)) listeners.set(eventName, []);
      listeners.get(eventName).push(handler);
    },
    provide(name, svc) {
      if (name === "agentBoosterUi") providedUi = svc;
    },
    get: () => null,
  };

  apply(ctx, { stateDir: dir, defaultMode: "progression" });
  assert.ok(providedUi, "uiService should be provided");
  assert.ok(listeners.has("before_tool_call"), "should attach before_tool_call");
  assert.ok(listeners.has("tool/before"), "should attach tool/before");
  assert.ok(listeners.has("session/message"), "should attach session/message");

  // 2. Default: enforceBeforeToolCall=false -> logs wouldDeny without blocking
  await providedUi.setPolicy({ reviewModel: "deepseek-reasoner" });
  const auditOnly = listeners.get("tool/before")[0]({
    toolName: "bash",
    sessionKey: "dsh-sess-1",
    params: { command: "rm -rf /tmp/danger" },
  });
  assert.equal(auditOnly, undefined, "should NOT block when enforceBeforeToolCall is false");

  // 3. Enable enforceBeforeToolCall -> blocks destructive command
  await providedUi.setPolicy({ enforceBeforeToolCall: true });
  const blocked = listeners.get("before_tool_call")[0]({
    toolName: "bash",
    sessionKey: "dsh-sess-1",
    params: { command: "rm -rf /tmp/prod" },
  });
  assert.ok(blocked && blocked.block === true, "should block destructive command when enforceBeforeToolCall=true");
  assert.match(blocked.blockReason, /destructive_command/);
  assert.match(blocked.blockReason, /deepseek-reasoner/);

  // 4. Secret leak detection
  const secretHit = listeners.get("session/message")[0]({
    sessionKey: "dsh-sess-1",
    text: "export api_key=sk-1234567890abcdefghijklmnop",
  });
  assert.ok(secretHit && secretHit.block === true, "should catch secret leak in session/message");
  assert.match(secretHit.blockReason, /secret_detected/);

  // 5. Self-review exclusion: advisor-injected messages must be skipped
  const beforeSnap = await providedUi.getSnapshot({ sessionKey: "dsh-sess-1" });
  const beforeCount = beforeSnap.audit.total;
  const skippedAdvisor = await providedUi.reviewEvent({
    sessionKey: "dsh-sess-1",
    sourceKind: "advisor",
    text: "[Agent Booster | advisor (round 1/8)] rm -rf /tmp/fake",
  });
  assert.equal(skippedAdvisor.skipped, true);
  assert.equal(skippedAdvisor.reason, "self_review_excluded");
  const afterSnap = await providedUi.getSnapshot({ sessionKey: "dsh-sess-1" });
  assert.equal(afterSnap.audit.total, beforeCount, "advisor message must not create audit record");

  // 6. autoReview=false bypasses hook
  await providedUi.setPolicy({ autoReview: false });
  const disabledReview = listeners.get("before_tool_call")[0]({
    toolName: "bash",
    sessionKey: "dsh-sess-1",
    params: { command: "rm -rf /tmp/should-skip" },
  });
  assert.equal(disabledReview, undefined);

  // 7. Verify direct evaluateReviewEvent + hash chain integrity
  const store = createBoosterStore({ stateDir: dir });
  const chain = store.verifyAuditChain();
  assert.equal(chain.valid, true, "audit hash chain must remain valid");
  assert.equal(chain.total, 3, "should have exactly 3 real review records");

  // 8. Verify kill-switch bypass
  await providedUi.setPolicy({ autoReview: true });
  await providedUi.setKillSwitch({ disabled: true });
  const ksRes = evaluateReviewEvent(store, { text: "rm -rf /" }, "test");
  assert.equal(ksRes.skipped, true);
  assert.equal(ksRes.reason, "kill_switch_enabled");


  // 9. Custom session constraint ("禁止: ...") blocks matching tool call in real time
  await providedUi.setKillSwitch({ disabled: false });
  await providedUi.setPolicy({ autoReview: true, enforceBeforeToolCall: true });
  await providedUi.addSessionConstraint({ text: "禁止: secret_dir", layer: "session" });
  const customBlocked = listeners.get("before_tool_call")[0]({
    toolName: "bash",
    sessionKey: "dsh-sess-1",
    params: { command: "cat ./secret_dir/key.txt" },
  });
  assert.ok(customBlocked && customBlocked.block === true, "custom 禁止 constraint should block matching tool call");
  assert.match(customBlocked.blockReason, /custom_constraint/);

  // 10. resetRounds exposed on uiService
  const resetRes = await providedUi.resetRounds();
  assert.ok(resetRes && resetRes.roundResetAt, "resetRounds should set roundResetAt");


  // 11. removeConstraint lifts custom block & clearExploration works
  await providedUi.removeConstraint({ text: "禁止: secret_dir", layer: "session" });
  const afterRemove = listeners.get("before_tool_call")[0]({
    toolName: "bash",
    sessionKey: "dsh-sess-1",
    params: { command: "cat ./secret_dir/key.txt" },
  });
  assert.equal(afterRemove, undefined, "removing custom constraint should allow previously blocked command");
  const clrExp = await providedUi.clearExploration({ sessionKey: "dsh-sess-1" });
  assert.equal(clrExp.cleared, true);

  // 12. Cordis 4 strict-proxy regression: accessing ctx.config without inject must NOT throw in getSnapshot()
  let strictUi = null;
  const strictTarget = {
    skills: { registerProvider: () => {} },
    on: () => {},
    provide(name, svc) {
      if (name === "agentBoosterUi") strictUi = svc;
    },
    get(name) {
      if (name === "config") throw new Error('cannot get property "config" without inject');
      return null;
    },
  };
  const strictCtx = new Proxy(strictTarget, {
    get(target, prop, receiver) {
      if (prop === "config") {
        throw new Error('cannot get property "config" without inject');
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  const strictDir = mkdtempSync(join(tmpdir(), "ab-dsh-strict-"));
  try {
    apply(strictCtx, { stateDir: strictDir, defaultMode: "progression" });
    assert.ok(strictUi, "strictUi should be provided");
    const strictSnap = await strictUi.getSnapshot({ sessionKey: "strict-sess" });
    assert.equal(strictSnap.config.mode, "progression");
    assert.ok(Array.isArray(strictSnap.availableModels), "availableModels should still be an array");
  } finally {
    rmSync(strictDir, { recursive: true, force: true });
  }

  // 13. Every clean main agent reply MUST be reviewed & recorded (nested payloads, legacy hooks, dedupe, optional llm inject)
  const allReplyDir = mkdtempSync(join(tmpdir(), "ab-dsh-all-replies-"));
  try {
    const rListeners = new Map();
    let rUi = null;
    let llmCalls = 0;
    const rCtx = {
      skills: { registerProvider: () => {} },
      on(ev, fn) {
        if (!rListeners.has(ev)) rListeners.set(ev, []);
        rListeners.get(ev).push(fn);
      },
      provide(name, svc) {
        if (name === "agentBoosterUi") rUi = svc;
      },
      inject(deps, cb) {
        if (Array.isArray(deps) && deps.includes("llm")) {
          cb({
            llm: {
              async stream() {
                llmCalls += 1;
                return '{"severity":"info","summary":"Looks clean.","guidance":""}';
              },
            },
          });
        }
      },
      get: () => null,
    };

    apply(rCtx, { stateDir: allReplyDir, defaultMode: "progression" });
    assert.ok(rUi, "rUi should be provided");

    // 13a. Nested session/event data.message object with content array
    rListeners.get("session/event")[0](
      { id: "sess-nested" },
      {
        type: "assistant/message",
        data: {
          message: {
            role: "assistant",
            content: [{ type: "thinking", text: "internal" }, { type: "text", text: "已完成第一步检查。" }],
          },
        },
      },
    );
    // 13b. Duplicate emission of the exact same reply via legacy session/message (must dedupe)
    rListeners.get("session/message")[0]({
      sessionKey: "sess-nested",
      role: "assistant",
      text: "已完成第一步检查。",
    });
    // 13c. Generic session/event type="message" with role="assistant" & output_text block
    rListeners.get("session/event")[0](
      { sessionId: "sess-nested" },
      {
        type: "message",
        data: {
          role: "assistant",
          output: [{ type: "output_text", text: "第二步构建已通过。" }],
        },
      },
    );
    // 13d. Clean reply arriving only on legacy session/message
    rListeners.get("session/message")[0]({
      sessionKey: "sess-nested",
      role: "assistant",
      content: "全部任务已顺利完成。",
    });

    await new Promise((resolve) => setTimeout(resolve, 60));
    const rSnap = await rUi.getSnapshot({ sessionKey: "sess-nested" });
    assert.equal(rSnap.audit.total, 3, "should record exactly 3 reviewed clean replies (deduping duplicate emission)");
    assert.equal(llmCalls, 3, "optional ctx.inject(['llm']) should review all 3 clean replies via host llm");
    assert.ok(
      rSnap.audit.entries.every((e) => e.toolName === "assistant.message" && e.reviewerPath === "llm"),
      "all clean reply records should be tagged assistant.message and reviewerPath=llm",
    );
  } finally {
    rmSync(allReplyDir, { recursive: true, force: true });
  }

  console.log("PASS: DSH active review hooks, custom constraints, resetRounds, Cordis strict-proxy config guard, clean-reply review, and kill-switch tests succeeded.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
