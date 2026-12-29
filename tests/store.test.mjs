import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBoosterStore } from "../lib/store.js";

const dir = mkdtempSync(join(tmpdir(), "agent-booster-ui-test-"));

try {
  const store = createBoosterStore({ stateDir: dir, defaultMode: "approval" });

  // 1. Mode switch
  assert.equal(store.getConfig().mode, "approval");
  const next = store.setMode("progression");
  assert.equal(next.mode, "progression");
  assert.equal(next.configured, true);
  assert.throws(() => store.setMode("invalid-mode"), /Invalid mode/);

  // 2. Constraints CRUD + redaction
  const saved = store.saveConstraints({
    conversation: ["禁止跳过单元测试"],
    project: ["发布前检查 token=supersecret123"],
  });
  assert.deepEqual(saved.layers.conversation, ["禁止跳过单元测试"]);
  assert.equal(saved.layers.project[0].includes("supersecret123"), false);
  assert.equal(saved.layers.project[0].includes("[REDACTED]"), true);

  // 3. Deferred human decision queue
  store.enqueueDecision({
    id: "dec-001",
    question: "是否移除旧版 v1 接口？",
    options: ["保留并标记废弃", "立即移除"],
    recommendation: "保留并标记废弃",
    riskLevel: "high",
    blocks: "发布说明与最终清理",
  });
  const q1 = store.getQueue();
  assert.equal(q1.items.length, 1);
  assert.equal(q1.items[0].status, "pending");

  const q2 = store.resolveDecision("dec-001", {
    status: "approved",
    chosenOption: "保留并标记废弃",
  });
  assert.equal(q2.items[0].status, "approved");
  assert.equal(q2.items[0].chosenOption, "保留并标记废弃");

  // 4. Audit JSONL append, redaction, and filtering
  store.appendAuditLog({
    decision: "allow",
    action: "allow",
    riskLevel: "low",
    toolName: "bash",
    mode: "progression",
    guardianSummary: "Read-only git status.",
  });
  store.appendAuditLog({
    decision: "deny",
    action: "revise",
    severity: "concern",
    riskLevel: "high",
    toolName: "bash",
    mode: "advisor",
    guardianSummary: "Blocked command containing password=secretpwd.",
  });

  const all = store.getAuditLogs();
  assert.equal(all.total, 2);
  assert.equal(all.counts.decisions.allow, 1);
  assert.equal(all.counts.decisions.deny, 1);
  assert.equal(all.counts.severities.concern, 1);
  assert.equal(all.entries[0].guardianSummary.includes("secretpwd"), false);
  assert.equal(all.entries[0].guardianSummary.includes("[REDACTED]"), true);

  const filtered = store.getAuditLogs({ decision: "deny", severity: "concern", query: "bash" });
  assert.equal(filtered.filteredTotal, 1);

  console.log("PASS: all agent-booster-ui store tests succeeded.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
