import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBoosterStore, normalizeMode } from "../lib/store.js";
import { triggerSessionNudge, resolveSessionInjector } from "../lib/session-driver.js";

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

  console.log("PASS: cross-harness session driver (OpenClaw/DSH/generic) tests succeeded.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
