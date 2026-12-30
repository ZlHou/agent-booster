/**
 * OpenClaw plugin entry for Agent Booster (v1.5.4).
 *
 * - Skills are declared statically in openclaw.plugin.json ("skills": ["./skills"]).
 * - Control UI native page & floating session drawer assets are declared in openclaw.plugin.json ("controlUi").
 * - Uses zero runtime dependencies and reuses ./store.js + ./session-driver.js.
 * - Keeps "advisor" accepted as a backward-compatible alias mapping to unified "progression".
 * - All registrations are feature-detected so calling register({}) on minimal hosts still succeeds.
 */
import {
  createBoosterStore,
  VALID_MODES,
  VALID_ENFORCEMENTS,
  normalizeMode,
  redactText,
} from "./store.js";
import { triggerSessionNudge } from "./session-driver.js";

export const id = "agent-booster-review";
export const name = "Agent Booster";

const DESTRUCTIVE_CMD_RE = /\b(rm\s+-rf|git\s+push\s+--force|git\s+reset\s+--hard|mkfs\.|dd\s+if=|chmod\s+-R\s+777)\b/i;
const SECRET_LEAK_RE =
  /\b(sk-[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|(?:api[_-]?key|secret|password|token)\s*[:=]\s*['"]?[A-Za-z0-9_./+=-]{12,})/i;

function resolvePluginOptions(api) {
  const cfg =
    (api && api.pluginConfig && typeof api.pluginConfig === "object" ? api.pluginConfig : null) ||
    (api && api.config && typeof api.config === "object" ? api.config : null) ||
    {};
  return {
    stateDir: typeof cfg.stateDir === "string" && cfg.stateDir.trim() ? cfg.stateDir.trim() : ".agent-booster",
    defaultMode: normalizeMode(cfg.mode) || "approval",
    defaultEnforcement: VALID_ENFORCEMENTS.includes(cfg.enforcement) ? cfg.enforcement : null,
    defaultAutoDrive: typeof cfg.autoDrive === "boolean" ? cfg.autoDrive : true,
    defaultInjectInfo: typeof cfg.injectInfo === "boolean" ? cfg.injectInfo : false,
    enforceBeforeToolCall: cfg.enforceBeforeToolCall === true,
    maxAuditEntries: Number.isInteger(cfg.maxAuditEntries) && cfg.maxAuditEntries >= 10 ? cfg.maxAuditEntries : 500,
    maxRounds: Number.isInteger(cfg.maxRounds) && cfg.maxRounds >= 1 ? cfg.maxRounds : 8,
  };
}

function sendRpcResult(handlerCtx, result) {
  if (handlerCtx && typeof handlerCtx.respond === "function") {
    handlerCtx.respond(true, result);
    return undefined;
  }
  return result;
}

function sendRpcError(handlerCtx, err) {
  const message = err && err.message ? err.message : String(err);
  if (handlerCtx && typeof handlerCtx.respond === "function") {
    handlerCtx.respond(false, undefined, { code: "INVALID_REQUEST", message });
    return undefined;
  }
  throw err;
}

function wrapRpc(fn) {
  return async (handlerCtx = {}) => {
    try {
      const params = handlerCtx && handlerCtx.params && typeof handlerCtx.params === "object" ? handlerCtx.params : {};
      const result = await fn(params, handlerCtx);
      return sendRpcResult(handlerCtx, result);
    } catch (err) {
      return sendRpcError(handlerCtx, err);
    }
  };
}

export function register(api) {
  const opts = resolvePluginOptions(api);
  const store = createBoosterStore({
    stateDir: opts.stateDir,
    defaultMode: opts.defaultMode,
    defaultAutoDrive: opts.defaultAutoDrive,
    defaultInjectInfo: opts.defaultInjectInfo,
    maxAuditEntries: opts.maxAuditEntries,
  });

  if (api && typeof api.registerGatewayMethod === "function") {
    api.registerGatewayMethod(
      "agent-booster.snapshot",
      wrapRpc((params) => ({
        ...store.getSnapshot({
          sessionKey: params.sessionKey,
          decision: params.decision,
          severity: params.severity,
          action: params.action,
          query: params.query,
          limit: params.limit,
        }),
        pluginConfig: {
          mode: opts.defaultMode,
          enforcement: opts.defaultEnforcement || store.getConfig().enforcement,
          autoDrive: store.getConfig().autoDrive,
          injectInfo: store.getConfig().injectInfo,
          enforceBeforeToolCall: opts.enforceBeforeToolCall,
          maxRounds: opts.maxRounds,
          maxAuditEntries: opts.maxAuditEntries,
        },
      })),
    );

    api.registerGatewayMethod(
      "agent-booster.mode.set",
      wrapRpc((params) => store.setMode(params.mode)),
    );

    api.registerGatewayMethod(
      "agent-booster.policy.set",
      wrapRpc((params) => store.setPolicy(params)),
    );

    api.registerGatewayMethod(
      "agent-booster.enforcement.set",
      wrapRpc((params) => store.setEnforcement(params.enforcement)),
    );

    api.registerGatewayMethod(
      "agent-booster.kill-switch.set",
      wrapRpc((params) => store.setKillSwitch(Boolean(params.disabled))),
    );

    api.registerGatewayMethod(
      "agent-booster.constraints.save",
      wrapRpc((params) => store.saveConstraints(params.layers || params)),
    );

    api.registerGatewayMethod(
      "agent-booster.queue.resolve",
      wrapRpc((params) =>
        store.resolveDecision(params.id, {
          status: params.status,
          chosenOption: params.chosenOption,
          reason: params.reason,
        }),
      ),
    );

    api.registerGatewayMethod(
      "agent-booster.audit.verify",
      wrapRpc(() => store.verifyAuditChain()),
    );

    api.registerGatewayMethod(
      "agent-booster.session.nudge",
      wrapRpc((params) =>
        triggerSessionNudge({
          store,
          host: api,
          harness: "openclaw",
          sessionKey: params.sessionKey || null,
          reason: params.reason || "",
          force: Boolean(params.force),
        }),
      ),
    );
  }

  if (api && typeof api.registerCli === "function") {
    api.registerCli(
      ({ program }) => {
        if (!program || typeof program.command !== "function") return;
        const cmd = program
          .command("agent-booster")
          .description("Manage Agent Booster review mode, enforcement, kill-switch, session nudge, and audit chain");

        cmd
          .command("status")
          .description("Show current Agent Booster config, queue count, and audit summary")
          .action(() => {
            const snap = store.getSnapshot({ limit: 5 });
            console.log(
              JSON.stringify(
                {
                  config: snap.config,
                  pending: snap.queue.items.filter((i) => i.status === "pending").length,
                  auditTotal: snap.audit.total,
                  sessions: snap.sessions,
                },
                null,
                2,
              ),
            );
          });

        cmd
          .command("mode <nextMode>")
          .description(`Set mode (${VALID_MODES.join(" | ")}; alias: advisor -> progression)`)
          .action((nextMode) => {
            console.log(JSON.stringify(store.setMode(nextMode), null, 2));
          });

        cmd
          .command("verify")
          .description("Verify SHA-256 hash-chained audit trail")
          .action(() => {
            console.log(JSON.stringify(store.verifyAuditChain(), null, 2));
          });

        cmd
          .command("kill-switch <state>")
          .description("Toggle kill-switch (on | off)")
          .action((state) => {
            if (state !== "on" && state !== "off") {
              throw new Error('Expected "on" or "off".');
            }
            console.log(JSON.stringify(store.setKillSwitch(state === "on"), null, 2));
          });
      },
      { commands: ["agent-booster"] },
    );
  }

  if (opts.enforceBeforeToolCall && api && typeof api.on === "function") {
    api.on("before_tool_call", (event) => {
      const cfg = store.getConfig();
      if (cfg.disabled) return undefined;

      const serialized = (() => {
        try {
          return typeof event?.params === "string" ? event.params : JSON.stringify(event?.params || {});
        } catch {
          return "";
        }
      })();
      const hitDestructive = DESTRUCTIVE_CMD_RE.test(serialized);
      const hitSecret = SECRET_LEAK_RE.test(serialized);
      if (!hitDestructive && !hitSecret) return undefined;

      const effectiveEnforcement = opts.defaultEnforcement || cfg.enforcement || "enforce";
      const summary = redactText(
        `Matched ${[hitDestructive && "destructive_command", hitSecret && "secret_detected"].filter(Boolean).join("+")} on ${event?.toolName || "unknown"}`,
      );
      const shouldBlock = effectiveEnforcement === "enforce";
      const sessionKey = event?.sessionKey || event?.sessionId || undefined;
      store.appendAuditLog({
        decision: shouldBlock ? "deny" : "allow",
        action: shouldBlock ? "block" : "audit",
        riskLevel: "high",
        severity: "blocker",
        toolName: event?.toolName || "unknown",
        mode: cfg.mode,
        enforcement: effectiveEnforcement,
        reviewerPath: "rule",
        wouldDeny: !shouldBlock,
        sessionKey,
        guardianSummary: summary,
      });

      if (shouldBlock) {
        return {
          block: true,
          blockReason: `Agent Booster blocked high-risk tool call: ${summary}`,
        };
      }
      return undefined;
    });
  }
}

export default { id, name, register };
