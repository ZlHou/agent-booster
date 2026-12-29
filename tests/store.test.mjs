import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBoosterStore } from "../lib/store.js";

const dir = mkdtempSync(join(tmpdir(), "agent-booster-ui-test-"));

try {
  const store = createBoosterStore({ stateDir: dir, defaultMode: "approval" });

  // 1. Mode switch + enforcement + kill switch
  assert.equal(store.getConfig().mode, "approval");
  assert.equal(store.getConfig().enforcement, "enforce");
  assert.equal(store.getConfig().disabled, false);

  const next = store.setMode("progression");
  assert.equal(next.mode, "progression");
  assert.equal(next.configured, true);
  assert.throws(() => store.setMode("invalid-mode"), /Invalid mode/);

  const enf = store.setEnforcement("audit");
  assert.equal(enf.enforcement, "audit");
  assert.throws(() => store.setEnforcement("bad"), /Invalid enforcement/);

  assert.equal(store.setKillSwitch(true).disabled, true);
  assert.equal(store.setKillSwitch(false).disabled, false);

  // 2. Constraints CRUD + redaction
  const saved = store.saveConstraints({
    conversation: ["禁止跳过单元测试"],
    project: ["发布前检查 token=supersecret123"],
  });
  assert.deepEqual(saved.layers.conversation, ["禁止跳过单元测试"]);
  assert.equal(saved.layers.project[0].includes("supersecret123"), false);
  assert.equal(saved.layers.project[0].includes("[REDACTED]"), true);

  // 3. Deferred human decision queue (approved + waived)
  store.enqueueDecision({
    id: "dec-001",
    question: "是否移除旧版 v1 接口？",
    options: ["保留并标记废弃", "立即移除"],
    recommendation: "保留并标记废弃",
    riskLevel: "high",
    blocks: "发布说明与最终清理",
  });
  store.enqueueDecision({
    id: "dec-002",
    question: "是否忽略测试目录误报？",
    options: ["豁免", "继续拦截"],
    recommendation: "豁免",
    riskLevel: "low",
    blocks: "CI 检查",
  });

  const q1 = store.getQueue();
  assert.equal(q1.items.length, 2);
  assert.equal(q1.items[0].status, "pending");

  const q2 = store.resolveDecision("dec-001", {
    status: "approved",
    chosenOption: "保留并标记废弃",
  });
  assert.equal(q2.items[0].status, "approved");
  assert.equal(q2.items[0].chosenOption, "保留并标记废弃");

  const q3 = store.resolveDecision("dec-002", {
    status: "waived",
    reason: "False positive on test fixture",
  });
  assert.equal(q3.items[1].status, "waived");
  assert.equal(q3.items[1].waiveReason, "False positive on test fixture");

  // 4. Audit JSONL append, redaction, hash chain, and filtering
  store.appendAuditLog({
    decision: "allow",
    action: "allow_notify",
    riskLevel: "low",
    toolName: "bash",
    mode: "progression",
    callId: "call-1",
    guardianSummary: "Read-only git status.",
  });
  store.appendAuditLog({
    decision: "deny",
    action: "revise",
    severity: "concern",
    riskLevel: "high",
    toolName: "bash",
    mode: "advisor",
    enforcement: "audit",
    wouldDeny: true,
    guardianSummary: "Blocked command containing password=secretpwd.",
  });

  const all = store.getAuditLogs();
  assert.equal(all.total, 3); // waive + allow_notify + revise
  assert.equal(all.counts.decisions.allow, 2);
  assert.equal(all.counts.decisions.deny, 1);
  assert.equal(all.counts.actions.waive, 1);
  assert.equal(all.counts.actions.allow_notify, 1);
  assert.equal(all.counts.severities.concern, 1);
  assert.equal(all.entries[0].guardianSummary.includes("secretpwd"), false);
  assert.equal(all.entries[0].guardianSummary.includes("[REDACTED]"), true);
  assert.equal(all.entries[0].wouldDeny, true);

  const filtered = store.getAuditLogs({ decision: "deny", severity: "concern", query: "bash" });
  assert.equal(filtered.filteredTotal, 1);

  // 5. Hash chain verify passes before tampering, fails after tampering
  const verified = store.verifyAuditChain();
  assert.equal(verified.valid, true);
  assert.equal(verified.total, 3);
  assert.equal(verified.verified, 3);

  const tamperedText = readFileSync(store.paths.audit, "utf8").replace("Read-only git status.", "TAMPERED");
  writeFileSync(store.paths.audit, tamperedText, "utf8");
  const failed = store.verifyAuditChain();
  assert.equal(failed.valid, false);
  assert.ok(failed.tampered.length >= 1);

  console.log("PASS: all agent-booster v1.5.0 store tests succeeded.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
