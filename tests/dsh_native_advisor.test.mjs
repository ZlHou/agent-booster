import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../lib/index.js";
import { extractVisibleTextFromEvent } from "../lib/advisor-llm.js";
import { resolveSessionInjector } from "../lib/session-driver.js";

const dir = mkdtempSync(join(tmpdir(), "ab-dsh-native-advisor-"));

try {
  // 1. Visible text extractor strips thinking/reasoning/tool_call blocks
  const visible = extractVisibleTextFromEvent({
    type: "assistant/message",
    data: {
      content: [
        { type: "thinking", text: "secret internal chain of thought" },
        { type: "tool_call", text: "bash rm -rf" },
        { type: "text", text: "方案 1：使用内存缓存\n方案 2：使用本地 SQLite" },
      ],
    },
  });
  assert.equal(visible, "方案 1：使用内存缓存\n方案 2：使用本地 SQLite");

  // 2. Build a realistic DSH host with session/event, tools/pre-execute, agent/turn-stopping, ctx.agents, and ctx.llm
  const listeners = new Map();
  let uiService = null;
  const followups = [];
  const steers = [];
  const injects = [];
  const llmRequests = [];
  let nextLlmJson = JSON.stringify({
    severity: "concern",
    summary: "主 Agent 仅给出两个方案且未实测对比",
    guidance: "请先在安全可逆前提下逐条尝试方案 1 和方案 2，再汇总对比规划。",
  });

  const fakeAgent = {
    sessionId: "dsh-native-1",
    async followup(msg) { followups.push(msg); },
    async steer(msg) { steers.push(msg); },
    async inject(msg) { injects.push(msg); },
  };

  const fakeLlm = {
    async resolveModelInfo(provider, model) {
      return { provider, model, reasoning: { efforts: ["low", "high"] } };
    },
    async stream(req) {
      llmRequests.push(req);
      const out = nextLlmJson;
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: "thinking", text: "internal" };
          yield { type: "text-delta", text: out };
        },
      };
    },
  };

  const ctx = {
    skills: { registerProvider: () => {} },
    agents: {
      get: (id) => (id === "dsh-native-1" ? fakeAgent : null),
    },
    llm: fakeLlm,
    on(eventName, fn) {
      if (!listeners.has(eventName)) listeners.set(eventName, []);
      listeners.get(eventName).push(fn);
    },
    provide(name, svc) {
      if (name === "agentBoosterUi") uiService = svc;
    },
    get(name) {
      if (name === "agents") return ctx.agents;
      if (name === "llm") return ctx.llm;
      return null;
    },
  };

  apply(ctx, { stateDir: dir, defaultMode: "progression" });
  assert.ok(listeners.has("session/event"), "should attach native session/event");
  assert.ok(listeners.has("tools/pre-execute"), "should attach native tools/pre-execute");
  assert.ok(listeners.has("agent/turn-stopping"), "should attach native agent/turn-stopping");

  // 3. Test resolveSessionInjector maps followup / steer / inject directly to DSH agent inbox
  assert.equal(resolveSessionInjector(ctx, null, { sessionKey: "dsh-native-1", deliveryMode: "followup" }).name, "dsh.agent.followup");
  assert.equal(resolveSessionInjector(ctx, null, { sessionKey: "dsh-native-1", deliveryMode: "steer" }).name, "dsh.agent.steer");
  assert.equal(resolveSessionInjector(ctx, null, { sessionKey: "dsh-native-1", deliveryMode: "inject" }).name, "dsh.agent.inject");

  // 4. Test tools/pre-execute waterfall hard block
  await uiService.setPolicy({ enforceBeforeToolCall: true, reviewModel: "deepseek/deepseek-reasoner" });
  await uiService.addSessionConstraint({ layer: "session", text: "禁止: prod_drop" });
  const preExec = listeners.get("tools/pre-execute")[0];
  const denied = preExec({ sessionId: "dsh-native-1", name: "bash", args: { cmd: "run prod_drop now" } }, () => ({ kind: "allow" }));
  assert.equal(denied.kind, "deny");
  assert.match(denied.reason, /custom_constraint\(prod_drop\)/);
  const allowed = preExec({ sessionId: "dsh-native-1", name: "bash", args: { cmd: "npm test" } }, () => ({ kind: "allow" }));
  assert.equal(allowed.kind, "allow");

  // 5. Test session/event (assistant/message) invokes llm.stream with reasoningEffort gate & drives agent.followup
  const onSessionEvent = listeners.get("session/event")[0];
  onSessionEvent(
    { id: "dsh-native-1" },
    { type: "user/message", data: { text: "帮我优化缓存层" } },
  );
  onSessionEvent(
    { id: "dsh-native-1" },
    {
      type: "assistant/message",
      data: {
        content: [
          { type: "thinking", text: "hidden" },
          { type: "text", text: "方案 1：内存 LRU\n方案 2：SQLite 索引" },
        ],
      },
    },
  );
  // Wait briefly for async advisor review promise
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(llmRequests.length, 1, "llm.stream should be called once for assistant/message");
  assert.equal(llmRequests[0].provider, "deepseek");
  assert.equal(llmRequests[0].model, "deepseek-reasoner");
  assert.equal(llmRequests[0].reasoningEffort, "low", "reasoningEffort should be gated via resolveModelInfo");
  assert.equal(followups.length, 1, "concern review should drive agent.followup()");
  assert.equal(followups[0].kind, "advisor");
  assert.match(followups[0].text, /\[concern\]/);

  // 6. Test advisor-origin event is skipped (no self-review loop)
  onSessionEvent(
    { id: "dsh-native-1" },
    { type: "user/message", kind: "advisor", data: { kind: "advisor", text: "[Agent Booster | advisor] skip me" } },
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(llmRequests.length, 1, "advisor-origin message must not trigger self-review");

  // 7. Test info severity does NOT inject when injectInfo=false
  nextLlmJson = JSON.stringify({ severity: "info", summary: "进展正常", guidance: "" });
  onSessionEvent(
    { id: "dsh-native-1" },
    { type: "assistant/message", data: { text: "已完成全部测试并通过。" } },
  );
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(llmRequests.length, 2);
  assert.equal(followups.length, 1, "info severity must not inject into main session when injectInfo=false");

  // 8. Test Direct Ask Advisor (never injects into main session) + Reset Advisor Session
  nextLlmJson = "建议优先补充边界条件测试，当前改动风险较低。";
  const ans = await uiService.askAdvisor({ sessionKey: "dsh-native-1", question: "现在有哪些潜在风险？" });
  assert.equal(ans.answered, true);
  assert.equal(ans.source, "llm");
  assert.match(ans.answer, /边界条件测试/);
  assert.equal(followups.length, 1, "askAdvisor must NEVER inject into main session");
  assert.equal(steers.length, 0);

  const resetRes = await uiService.resetAdvisorSession({ sessionKey: "dsh-native-1" });
  assert.equal(resetRes.reset, true);
  assert.equal(resetRes.turns, 0);

  console.log("PASS: DSH native session/event, tools/pre-execute, agent followup/steer/inject, llm.stream, and askAdvisor tests succeeded.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
