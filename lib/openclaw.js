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
  matchCustomConstraint,
} from "./store.js";
import { triggerSessionNudge } from "./session-driver.js";
import { createAdvisorEngine } from "./advisor-llm.js";
import { discoverHarnessModels } from "./harness-models.js";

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
  const latestReplies = new Map();
  const advisor = createAdvisorEngine({ store, host: api });
  const rememberReply = (sessionKey, text) => {
    if (typeof text !== "string" || !text.trim()) return;
    if (text.trim().startsWith("[Agent Booster | advisor")) return;
    const key = sessionKey || "__default__";
    latestReplies.set(key, redactText(text.trim()).slice(0, 4000));
    if (latestReplies.size > 50) {
      const oldest = latestReplies.keys().next().value;
      if (oldest !== undefined) latestReplies.delete(oldest);
    }
  };

  if (api && typeof api.registerGatewayMethod === "function") {
    api.registerGatewayMethod(
      "agent-booster.snapshot",
      wrapRpc((params) => {
        const discovered = discoverHarnessModels({
          harness: "openclaw",
          hostConfig: api && api.config && typeof api.config === "object" ? api.config : undefined,
        });
        return {
        ...store.getSnapshot({
          sessionKey: params.sessionKey,
          decision: params.decision,
          severity: params.severity,
          action: params.action,
          query: params.query,
          limit: params.limit,
        }),
        availableModels: discovered.models,
        modelSources: discovered.sources,
        pluginConfig: {
          mode: opts.defaultMode,
          enforcement: opts.defaultEnforcement || store.getConfig().enforcement,
          autoDrive: store.getConfig().autoDrive,
          injectInfo: store.getConfig().injectInfo,
          enforceBeforeToolCall: opts.enforceBeforeToolCall,
          maxRounds: opts.maxRounds,
          maxAuditEntries: opts.maxAuditEntries,
        },
        };
      }),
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
      "agent-booster.constraints.addSession",
      wrapRpc((params) => store.addConstraint(params.layer || "session", params.text || "")),
    );

    api.registerGatewayMethod(
      "agent-booster.constraints.remove",
      wrapRpc((params) => store.removeConstraint(params.layer || "session", params.text || "")),
    );

    api.registerGatewayMethod(
      "agent-booster.exploration.clear",
      wrapRpc((params) => store.clearExploration(params.sessionKey || null)),
    );

    api.registerGatewayMethod(
      "agent-booster.rounds.reset",
      wrapRpc(() => store.resetRounds()),
    );

    api.registerGatewayMethod(
      "agent-booster.advisor.ask",
      wrapRpc((params) => {
        const sk = params.sessionKey || null;
        const cachedReply = latestReplies.get(sk || "__default__") || latestReplies.get("__default__") || "";
        return advisor.askAdvisor({
          sessionKey: sk,
          question: params.question || "",
          lastAgentReply: typeof params.lastAgentReply === "string" && params.lastAgentReply.trim() ? params.lastAgentReply : cachedReply,
        });
      }),
    );

    api.registerGatewayMethod(
      "agent-booster.advisor.reset",
      wrapRpc((params) => advisor.resetSession(params.sessionKey || null)),
    );

    api.registerGatewayMethod(
      "agent-booster.session.nudge",
      wrapRpc((params) => {
        const sk = params.sessionKey || null;
        const cachedReply = latestReplies.get(sk || "__default__") || latestReplies.get("__default__") || "";
        return triggerSessionNudge({
          store,
          host: api,
          harness: "openclaw",
          sessionKey: sk,
          reason: params.reason || "",
          lastAgentReply: typeof params.lastAgentReply === "string" && params.lastAgentReply.trim() ? params.lastAgentReply : cachedReply,
          customPrompt: typeof params.customPrompt === "string" ? params.customPrompt : "",
          deliveryMode: typeof params.deliveryMode === "string" ? params.deliveryMode : "followup",
          force: Boolean(params.force),
        });
      }),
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

  if (api && typeof api.on === "function") {
    for (const evName of ["assistant_message", "session/message", "message"]) {
      try {
        api.on(evName, (event) => {
          if (!event || typeof event !== "object") return;
          if (event.sourceKind === "advisor" || event.source?.kind === "advisor") return;
          const role = String(event.role || "").toLowerCase();
          if (role && role !== "assistant" && role !== "agent") return;
          const txt = event.text || event.content || event.message || "";
          const sk = event.sessionKey || event.sessionId || null;
          if (typeof txt === "string") rememberReply(sk, txt);
        });
      } catch {
        // Event unsupported on this OpenClaw build.
      }
    }
  }

  if (api && typeof api.on === "function") {
    api.on("before_tool_call", (event) => {
      const cfg = store.getConfig();
      if (cfg.disabled || cfg.autoReview === false) return undefined;
      if (!opts.enforceBeforeToolCall && cfg.enforceBeforeToolCall !== true) return undefined;

      const serialized = (() => {
        try {
          return typeof event?.params === "string" ? event.params : JSON.stringify(event?.params || {});
        } catch {
          return "";
        }
      })();
      const hitDestructive = DESTRUCTIVE_CMD_RE.test(serialized);
      const hitSecret = SECRET_LEAK_RE.test(serialized);
      const hitConstraint = matchCustomConstraint(store.getConstraints(), serialized);
      if (!hitDestructive && !hitSecret && !hitConstraint) return undefined;

      const effectiveEnforcement = opts.defaultEnforcement || cfg.enforcement || "enforce";
      const tags = [
        hitDestructive && "destructive_command",
        hitSecret && "secret_detected",
        hitConstraint && `custom_constraint(${hitConstraint})`,
      ].filter(Boolean).join("+");
      const summary = redactText(`Matched ${tags} on ${event?.toolName || "unknown"}`);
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
