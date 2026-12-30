/**
 * Cross-harness session nudge / auto-reply driver for Agent Booster (v1.5.4).
 *
 * Works identically across OpenClaw, DSH, and any other harness that provides
 * a session message injection interface. Zero runtime dependencies.
 *
 * Safety invariants:
 * - Always respects kill-switch (disabled), mode (progression), autoDrive,
 *   pending human-decision queue (fail-closed), and maxRounds.
 * - Always tags generated replies with sourceKind: "advisor" so reviewers
 *   exclude them from self-review and avoid ping-pong loops.
 * - Falls back cleanly to a redacted clipboard prompt when no host injection
 *   interface is exposed.
 */
import { redactText } from "./store.js";

export const DEFAULT_NUDGE_PROMPT =
  "Continue progressing the current task based on the latest verified state and constraints. Do not fabricate progress; if a strictly human-required decision remains, escalate it cleanly and stop.";

function getHostService(host, names) {
  if (!host || typeof host !== "object") return null;
  for (const name of names) {
    if (host[name] && typeof host[name] === "object") return host[name];
    if (typeof host.get === "function") {
      try {
        const svc = host.get(name);
        if (svc && typeof svc === "object") return svc;
      } catch {
        // Ignore host lookup errors for optional services.
      }
    }
  }
  return null;
}

/**
 * Probe a harness host object for a supported session message injection API.
 * Returns `{ name, send }` or `null` if the host is read-only / does not expose one.
 */
export function resolveSessionInjector(host, customInject) {
  if (typeof customInject === "function") {
    return {
      name: "custom",
      send: async (payload) => customInject(payload),
    };
  }
  if (!host || typeof host !== "object") return null;

  // Direct methods on host (OpenClaw / generic plugin hosts)
  if (typeof host.sendSessionMessage === "function") {
    return {
      name: "host.sendSessionMessage",
      send: async (p) => host.sendSessionMessage(p),
    };
  }
  if (typeof host.dispatchSessionMessage === "function") {
    return {
      name: "host.dispatchSessionMessage",
      send: async (p) => host.dispatchSessionMessage(p),
    };
  }
  if (typeof host.injectSessionMessage === "function") {
    return {
      name: "host.injectSessionMessage",
      send: async (p) => host.injectSessionMessage(p),
    };
  }

  // Service-based injectors (OpenClaw sessions / DSH Cordis / other harnesses)
  const sessionsSvc = getHostService(host, ["sessions", "session", "chat", "conversation", "harness"]);
  if (sessionsSvc) {
    for (const method of ["send", "sendMessage", "inject", "injectMessage", "postMessage", "dispatch"]) {
      if (typeof sessionsSvc[method] === "function") {
        return {
          name: `service.${method}`,
          send: async (p) => sessionsSvc[method](p),
        };
      }
    }
  }

  return null;
}

/**
 * Build a concise, redacted continuation prompt tagged for self-review exclusion.
 */
export function buildNudgeMessage({ reason, latestAudit, maxRounds, round } = {}) {
  const hint = reason && typeof reason === "string" && reason.trim()
    ? redactText(reason.trim()).slice(0, 200)
    : latestAudit && latestAudit.guardianSummary
      ? redactText(String(latestAudit.guardianSummary)).slice(0, 160)
      : "";
  const roundLabel = Number.isInteger(round) && Number.isInteger(maxRounds)
    ? ` (round ${round}/${maxRounds})`
    : "";
  const body = hint ? `${DEFAULT_NUDGE_PROMPT} Context: ${hint}` : DEFAULT_NUDGE_PROMPT;
  return `[Agent Booster | advisor${roundLabel}] ${body}`;
}

/**
 * Trigger an auto-reply / continuation nudge for the given session.
 */
export async function triggerSessionNudge({
  store,
  host,
  injectMessage,
  harness = "generic",
  sessionKey = null,
  reason = "",
  force = false,
} = {}) {
  if (!store) {
    throw new Error("triggerSessionNudge requires a booster store instance.");
  }
  const normalizedSession =
    typeof sessionKey === "string" && sessionKey.trim()
      ? redactText(sessionKey.trim()).slice(0, 128)
      : null;

  const cfg = store.getConfig();
  if (cfg.disabled) {
    return {
      sent: false,
      reason: "kill_switch_enabled",
      sessionKey: normalizedSession,
      harness,
    };
  }
  if (!force && cfg.mode !== "progression") {
    return {
      sent: false,
      reason: "mode_not_progression",
      mode: cfg.mode,
      sessionKey: normalizedSession,
      harness,
    };
  }
  if (!force && !cfg.autoDrive) {
    return {
      sent: false,
      reason: "auto_drive_disabled",
      sessionKey: normalizedSession,
      harness,
    };
  }

  const queue = store.getQueue({ sessionKey: normalizedSession || undefined });
  const pendingItems = queue.items.filter((item) => item.status === "pending");
  if (!force && pendingItems.length > 0) {
    const message = buildNudgeMessage({
      reason: `Pending human decisions (${pendingItems.length}) must be resolved before auto-drive resumes.`,
    });
    return {
      sent: false,
      reason: "human_decision_required",
      pendingCount: pendingItems.length,
      sessionKey: normalizedSession,
      harness,
      message,
    };
  }

  const audit = store.getAuditLogs({
    sessionKey: normalizedSession || undefined,
    limit: Math.max(cfg.maxRounds * 4, 50),
  });
  const nudgeCount = audit.entries.filter(
    (rec) => rec.action === "nudge_continue" || rec.action === "auto_reply",
  ).length;
  const nextRound = nudgeCount + 1;

  if (!force && nudgeCount >= cfg.maxRounds) {
    const message = buildNudgeMessage({
      reason: `Reached maxRounds (${cfg.maxRounds}); escalating to human review.`,
      round: nudgeCount,
      maxRounds: cfg.maxRounds,
    });
    return {
      sent: false,
      reason: "max_rounds_reached",
      round: nudgeCount,
      maxRounds: cfg.maxRounds,
      sessionKey: normalizedSession,
      harness,
      message,
    };
  }

  const latestAudit = audit.entries[0] || null;
  const message = buildNudgeMessage({
    reason,
    latestAudit,
    round: nextRound,
    maxRounds: cfg.maxRounds,
  });

  const payload = {
    sessionKey: normalizedSession,
    message,
    text: message,
    role: "user",
    source: { kind: "advisor", plugin: "agent-booster-review", harness },
    sourceKind: "advisor",
    metadata: {
      plugin: "agent-booster-review",
      harness,
      mode: cfg.mode,
      reviewModel: cfg.reviewModel || null,
      round: nextRound,
      maxRounds: cfg.maxRounds,
    },
  };

  const injector = resolveSessionInjector(host, injectMessage);
  if (!injector) {
    store.appendAuditLog({
      decision: "allow",
      action: "nudge_continue",
      riskLevel: "low",
      severity: "info",
      mode: cfg.mode,
      reviewerPath: "advisor",
      sourceKind: "advisor",
      sessionKey: normalizedSession || undefined,
      round: nextRound,
      guardianSummary: `Nudge prepared (fallback clipboard) on ${harness}: ${redactText(message).slice(0, 140)}`,
      advisorSummary: `[info] Fallback nudge prepared (round ${nextRound}/${cfg.maxRounds})`,
    });
    return {
      sent: false,
      fallback: "clipboard",
      reason: "host_session_send_unavailable",
      injector: null,
      harness,
      sessionKey: normalizedSession,
      round: nextRound,
      maxRounds: cfg.maxRounds,
      message,
    };
  }

  await injector.send(payload);
  store.appendAuditLog({
    decision: "allow",
    action: "nudge_continue",
    riskLevel: "low",
    severity: "info",
    mode: cfg.mode,
    reviewerPath: "advisor",
    sourceKind: "advisor",
    sessionKey: normalizedSession || undefined,
    round: nextRound,
    guardianSummary: `Nudge injected via ${injector.name} (${harness})`,
    advisorSummary: `[info] Auto-drive nudge sent (round ${nextRound}/${cfg.maxRounds})`,
  });

  return {
    sent: true,
    fallback: null,
    reason: "injected",
    injector: injector.name,
    harness,
    sessionKey: normalizedSession,
    round: nextRound,
    maxRounds: cfg.maxRounds,
    message,
  };
}
