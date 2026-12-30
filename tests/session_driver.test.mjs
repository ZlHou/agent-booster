import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBoosterStore, normalizeMode } from "../lib/store.js";
import { triggerSessionNudge, resolveSessionInjector, analyzeAgentReplyAndPlanRoute } from "../lib/session-driver.js";

const dir = mkdtempSync(join(tmpdir(), "ab-session-driver-test-"));

try {
  // 1. Unified mode alias check
  assert.equal(normalizeMode("advisor"), "progression");
  assert.equal(normalizeMode("progression"), "progression");
  assert.equal(normalizeMode("approval"), "approval");
  assert.equal(normalizeMode("supervision"), "supervision");
  assert.equal(normalizeMode("unknown"), null);

  const store = createBoosterStore({ stateDir: dir, defaultMode: "advisor" });
  assert.equal(store.getConfig().mode, "progression");

  // 2. DSH Cordis service-based injector: ctx.get("sessions").send
  const dshSent = [];
  const dshHost = {
    get(name) {
      if (name === "sessions") {
        return {
          async send(payload) {
            dshSent.push(payload);
          },
        };
      }
      return null;
    },
  };
  const dshRes = await triggerSessionNudge({
    store,
    host: dshHost,
    harness: "dsh",
    sessionKey: "dsh-sess-1",
    reason: "Resume tests",
  });
  assert.equal(dshRes.sent, true);
  assert.equal(dshRes.injector, "service.send");
  assert.equal(dshSent.length, 1);
  assert.equal(dshSent[0].sourceKind, "advisor");

  // 3. Generic harness injector: host.session.inject
  const genSent = [];
  const genHost = {
    session: {
      async inject(payload) {
        genSent.push(payload);
      },
    },
  };
  assert.equal(resolveSessionInjector(genHost).name, "service.inject");
  const genRes = await triggerSessionNudge({
    store,
    host: genHost,
    harness: "generic-harness",
    sessionKey: "gen-sess-1",
    reason: "Continue build",
  });
  assert.equal(genRes.sent, true);
  assert.equal(genSent.length, 1);

  // 4. Pending human decision stops auto-drive (fail-closed)
  store.enqueueDecision({
    id: "human-1",
    question: "Approve production deploy?",
    riskLevel: "high",
    sessionKey: "dsh-sess-1",
  });
  const blockedRes = await triggerSessionNudge({
    store,
    host: dshHost,
    harness: "dsh",
    sessionKey: "dsh-sess-1",
  });
  assert.equal(blockedRes.sent, false);
  assert.equal(blockedRes.reason, "human_decision_required");
  assert.equal(blockedRes.pendingCount, 1);

  // Resolve pending item, then test maxRounds guard
  store.resolveDecision("human-1", { status: "approved", chosenOption: "yes" });
  store.setPolicy({ maxRounds: 1 });
  const maxRes = await triggerSessionNudge({
    store,
    host: dshHost,
    harness: "dsh",
    sessionKey: "dsh-sess-1",
  });
  assert.equal(maxRes.sent, false);
  assert.equal(maxRes.reason, "max_rounds_reached");

  // 5. Kill-switch and autoDrive=false guards
  store.setPolicy({ maxRounds: 5, autoDrive: false });
  const autoOff = await triggerSessionNudge({
    store,
    host: dshHost,
    harness: "dsh",
    sessionKey: "dsh-sess-1",
  });
  assert.equal(autoOff.sent, false);
  assert.equal(autoOff.reason, "auto_drive_disabled");

  store.setPolicy({ autoDrive: true });
  store.setKillSwitch(true);
  const killRes = await triggerSessionNudge({
    store,
    host: dshHost,
    harness: "dsh",
    sessionKey: "dsh-sess-1",
  });
  assert.equal(killRes.sent, false);
  assert.equal(killRes.reason, "kill_switch_enabled");

  // 6. Verify SHA-256 audit chain remained intact across all records
  const verified = store.verifyAuditChain();
  assert.equal(verified.valid, true);
  assert.equal(verified.total, 2);


  // 7. Adaptive Route Planning: select_best when one route clearly wins
  const clearPlan = analyzeAgentReplyAndPlanRoute(
    [
      "目前有两条路线：",
      "方案 1：直接 rm -rf 旧目录并强制覆盖上线",
      "方案 2（推荐）：采用最小改动、可逆的增量迁移并跑完整测试验证",
    ].join("\n"),
    { constraints: { session: ["禁止: 不可逆操作"] } },
  );
  assert.equal(clearPlan.strategy, "select_best");
  assert.ok(clearPlan.selectedRoute && clearPlan.selectedRoute.index === 2);
  assert.match(clearPlan.guidance, /路线 2/);

  // 8. Adaptive Route Planning: explore_all when >=2 viable options cannot be determined optimal
  const uncertainPlan = analyzeAgentReplyAndPlanRoute(
    [
      "有两种可行实现，目前各有优劣、无法确定哪条最优：",
      "方案 A：使用内存 LRU 缓存减少 I/O 延迟",
      "方案 B：使用 SQLite 索引表保持重启持久化",
    ].join("\n"),
  );
  assert.equal(uncertainPlan.strategy, "explore_all");
  assert.equal(uncertainPlan.selectedRoute, null);
  assert.equal(uncertainPlan.candidateRoutes.length, 2);
  assert.match(uncertainPlan.guidance, /每条可行路线都进行小步尝试与实测/);
  assert.match(uncertainPlan.guidance, /待全部尝试完成后再汇总结果/);

  // 9. Adaptive Route Planning: fix_error & execute_plan
  const errPlan = analyzeAgentReplyAndPlanRoute("运行测试时出现 TypeError: cannot read property of undefined，构建失败。");
  assert.equal(errPlan.strategy, "fix_error");
  const execPlan = analyzeAgentReplyAndPlanRoute("下一步计划如下，请确认是否继续执行第一步。");
  assert.equal(execPlan.strategy, "execute_plan");

  // 10. resetRounds resets roundProgress without invalidating SHA-256 audit chain
  store.setKillSwitch(false);
  store.setPolicy({ maxRounds: 2, autoDrive: true });
  const beforeReset = store.getSnapshot({ sessionKey: "dsh-sess-1" }).roundProgress;
  assert.ok(beforeReset.current >= 1);
  store.resetRounds();
  const afterReset = store.getSnapshot({ sessionKey: "dsh-sess-1" }).roundProgress;
  assert.equal(afterReset.current, 0);

  const exploreNudge = await triggerSessionNudge({
    store,
    host: dshHost,
    harness: "dsh",
    sessionKey: "dsh-sess-1",
    lastAgentReply: "选项 1：方案一重构解析器\n选项 2：方案二增量补丁",
  });
  assert.equal(exploreNudge.sent, true);
  assert.equal(exploreNudge.routePlan.strategy, "explore_all");
  assert.match(exploreNudge.message, /每条可行路线都进行小步尝试与实测/);


  // 11. Closed-loop multi-route exploration: explore_all -> explore_remaining -> converge_best
  store.resetRounds();
  store.setPolicy({ maxRounds: 6, autoDrive: true });
  const expState1 = store.getExploration("dsh-sess-1");
  assert.ok(expState1 && expState1.status === "exploring" && expState1.routes.length === 2);

  // Partial reply: only Route 1 tried and failed -> explore_remaining for Route 2
  const remNudge = await triggerSessionNudge({
    store,
    host: dshHost,
    harness: "dsh",
    sessionKey: "dsh-sess-1",
    lastAgentReply: "路线 1 实测重构解析器时出现语法兼容报错失败。",
  });
  assert.equal(remNudge.sent, true);
  assert.equal(remNudge.routePlan.strategy, "explore_remaining");
  assert.match(remNudge.message, /尚有未实测的候选路线/);

  // Next reply: Route 2 tried and passed -> converge_best picks Route 2
  const convNudge = await triggerSessionNudge({
    store,
    host: dshHost,
    harness: "dsh",
    sessionKey: "dsh-sess-1",
    lastAgentReply: "路线 2 实测增量补丁测试全部通过，表现更稳健。",
  });
  assert.equal(convNudge.sent, true);
  assert.equal(convNudge.routePlan.strategy, "converge_best");
  assert.ok(convNudge.routePlan.selectedRoute && convNudge.routePlan.selectedRoute.index === 2);
  assert.match(convNudge.message, /优先收敛到【路线 2/);
  const expDone = store.getExploration("dsh-sess-1");
  assert.equal(expDone.status, "converged");
  assert.ok(expDone.winner && expDone.winner.includes("路线 2"));

  const verifiedAfter = store.verifyAuditChain();
  assert.equal(verifiedAfter.valid, true, "SHA-256 audit chain must stay intact after resetRounds and adaptive nudge");

  console.log("PASS: cross-harness session driver & adaptive route planning tests succeeded.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
