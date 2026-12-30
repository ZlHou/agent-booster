/**
 * Cross-harness session nudge / auto-reply driver for Agent Booster (v1.5.7).
 *
 * Works identically across OpenClaw, DSH, and any other harness that provides
 * a session message injection interface. Zero runtime dependencies.
 *
 * Adaptive Route Planning:
 * - Analyzes the main agent's latest reply (`lastAgentReply`) against the active
 *   4-layer constraints and safety invariants.
 * - When one candidate route is clearly optimal and constraint-compliant, guides
 *   the main agent directly along that route (`strategy: "select_best"`).
 * - When multiple viable routes exist and optimality cannot be determined with
 *   confidence, instructs the main agent to safely test/try EVERY candidate route
 *   first, collect objective comparison evidence, and then plan/converge
 *   (`strategy: "explore_all"`).
 *
 * Safety invariants:
 * - Always respects kill-switch (disabled), mode (progression), autoDrive,
 *   pending human-decision queue (fail-closed), and maxRounds (with roundResetAt).
 * - Always tags generated replies with sourceKind: "advisor" so reviewers
 *   exclude them from self-review and avoid ping-pong loops.
 * - Falls back cleanly to a redacted clipboard prompt when no host injection
 *   interface is exposed.
 */
import { redactText } from "./store.js";

export const DEFAULT_NUDGE_PROMPT =
  "Continue progressing the current task based on the latest verified state and constraints. Do not fabricate progress; if a strictly human-required decision remains, escalate it cleanly and stop.";

const RISK_PENALTY_RE =
  /\b(rm\s+-rf|force\s*push|reset\s+--hard|drop\s+table|skip\s+test|disable\s+auth|bypass|irreversible|destructive)\b|跳过测试|破坏性|不可逆|强制覆盖|关闭校验/i;
const QUALITY_BONUS_RE =
  /\b(test|verify|reversible|safe|incremental|minimal|zero[- ]dep|fallback|benchmark|rollback)\b|可逆|测试|验证|最小改动|回滚|稳健|低风险|推荐|首选/i;
const UNCERTAINTY_RE =
  /\b(unclear|uncertain|trade-?off|depends|either|not sure|ambiguous|benchmark needed|hard to tell)\b|不确定|无法确定|各有优劣|取决于|难以判断|各有利弊|需要实测|尚不明确/i;
const ERROR_SIGNAL_RE =
  /\b(error|failed|exception|traceback|enoent|econnrefused|syntaxerror|typeerror|assertionerror)\b|报错|失败|异常|未通过/i;
const PLAN_ONLY_RE =
  /\b(next step|plan:|proposed steps|would you like me to|shall i proceed|ready to)\b|下一步计划|方案如下|是否继续|请确认是否|准备执行/i;

/**
 * Extract candidate routes/options listed in the main agent's latest reply.
 */
export function extractCandidateRoutes(replyText) {
  if (typeof replyText !== "string" || !replyText.trim()) return [];
  const lines = replyText.split(/\r?\n/);
  const routes = [];
  const seen = new Set();

  const optionLineRe =
    /^\s*(?:[-*]\s*)?(?:(?:\*\*|__)?(?:(?:方案|路线|选项|思路|策略|方法)\s*[一二三四五六七八九十\dA-Za-z]+|(?:Option|Route|Approach|Plan|Path|Strategy)\s*[A-Za-z\d]+|[1-9]\d*[.)、]|[A-Fa-f][.)、])(?:\*\*|__)?)\s*[:：\-—]?\s*(.+)$/;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.length < 4) continue;
    const match = line.match(optionLineRe);
    if (!match) continue;
    const text = redactText(match[1].replace(/\*\*/g, "").trim()).slice(0, 180);
    if (!text || text.length < 3) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    routes.push({
      index: routes.length + 1,
      label: `路线 ${routes.length + 1}`,
      text,
    });
    if (routes.length >= 6) break;
  }
  return routes;
}

function flattenConstraints(constraints) {
  if (!constraints) return [];
  const layers = constraints.layers || constraints;
  const out = [];
  for (const key of ["system", "project", "session", "conversation"]) {
    if (Array.isArray(layers[key])) {
      for (const item of layers[key]) {
        if (typeof item === "string" && item.trim()) out.push(item.trim());
      }
    }
  }
  return out;
}

/**
 * Analyze the main agent's latest reply and choose the optimal guidance strategy:
 * - `select_best`: one candidate route clearly wins on safety + constraints + evidence.
 * - `explore_all`: multiple viable routes exist and optimality is uncertain -> instruct
 *   the main agent to try every candidate route safely first, then compare and plan.
 * - `fix_error`: reply indicates an error/test failure -> guide root-cause fix & re-verify.
 * - `execute_plan`: reply only proposed a plan -> guide immediate execution of step 1.
 * - `continue`: default progression nudge with latest context.
 */
const EVIDENCE_PASS_RE = /\b(pass(?:ed)?|succeed(?:ed)?|faster|better|optimal|winner|works?|clean)\b|通过|成功|更快|更优|表现更好|胜出|可行且稳定|推荐采用/i;
const EVIDENCE_FAIL_RE = /\b(fail(?:ed)?|error|timeout|slower|regression|broken|cannot|incompatible)\b|失败|报错|超时|更慢|不可行|退化|冲突/i;
const COMPARISON_SUMMARY_RE = /\b(comparison|benchmark|all\s+(?:options|routes)\s+(?:tested|tried)|summary\s+of\s+results)\b|对比结果|实测对比|全部(?:路线|方案).*?(?:尝试|测试|完成)|综合对比/i;

function extractKeywords(text) {
  const tokens = String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9_\u4e00-\u9fa5]+/)
    .filter((t) => t.length >= 2 && !/^(方案|路线|选项|使用|采用|进行|option|route|plan|the|and|for|with)$/.test(t));
  return Array.from(new Set(tokens)).slice(0, 5);
}

function evaluateExplorationReply(cleanReply, activeExploration) {
  const lines = cleanReply.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const fullSummary = COMPARISON_SUMMARY_RE.test(cleanReply);
  const letterMap = ["A", "B", "C", "D", "E", "F"];

  const updatedRoutes = activeExploration.routes.map((route, idx) => {
    const num = route.index || idx + 1;
    const letter = letterMap[idx] || "";
    const labelRe = new RegExp(
      `(?:路线|方案|选项|方法|Option|Route|Plan)\\s*(?:${num}${letter ? `|${letter}` : ""})(?:\\b|[^0-9A-Za-z])`,
      "i",
    );
    const keywords = extractKeywords(route.text);
    const matchedLines = lines.filter((line) => {
      if (labelRe.test(line)) return true;
      if (keywords.length >= 2) {
        const hits = keywords.filter((kw) => line.toLowerCase().includes(kw)).length;
        return hits >= 2;
      }
      return keywords.length === 1 && line.toLowerCase().includes(keywords[0]);
    });

    let tried = Boolean(route.tried);
    let outcome = route.outcome || null;
    let evidenceScore = outcome === "pass" ? 2 : outcome === "fail" ? -2 : 0;

    if (matchedLines.length > 0) {
      const joined = matchedLines.join(" ");
      const hasPass = EVIDENCE_PASS_RE.test(joined);
      const hasFail = EVIDENCE_FAIL_RE.test(joined);
      if (hasPass || hasFail || fullSummary || /已尝试|已测试|实测|结果|耗时|tested|tried|measured/i.test(joined)) {
        tried = true;
      }
      if (hasPass && !hasFail) {
        outcome = "pass";
        evidenceScore = 2;
      } else if (hasFail && !hasPass) {
        outcome = "fail";
        evidenceScore = -2;
      } else if (tried && !outcome) {
        outcome = "tested";
        evidenceScore = 0;
      }
    } else if (fullSummary) {
      tried = true;
      if (!outcome) outcome = "tested";
    }

    return { ...route, tried, outcome, evidenceScore };
  });

  return { updatedRoutes, fullSummary };
}

export function analyzeAgentReplyAndPlanRoute(replyText, { constraints, latestAudit, activeExploration } = {}) {
  const cleanReply = typeof replyText === "string" ? redactText(replyText.trim()) : "";
  const constraintList = flattenConstraints(constraints);
  const constraintHint = constraintList.length > 0 ? constraintList.slice(-3).join("；") : "";

  if (!cleanReply) {
    return {
      strategy: "continue",
      selectedRoute: null,
      candidateRoutes: [],
      rationale: "未检测到主 Agent 最新回复，按当前状态与约束继续推进。",
      guidance:
        latestAudit && latestAudit.guardianSummary
          ? `${DEFAULT_NUDGE_PROMPT} Context: ${redactText(String(latestAudit.guardianSummary)).slice(0, 160)}`
          : DEFAULT_NUDGE_PROMPT,
    };
  }

  // Closed-loop multi-route exploration tracking: check progress on active exploration first
  if (
    activeExploration &&
    activeExploration.status === "exploring" &&
    Array.isArray(activeExploration.routes) &&
    activeExploration.routes.length >= 2
  ) {
    const { updatedRoutes, fullSummary } = evaluateExplorationReply(cleanReply, activeExploration);
    const triedRoutes = updatedRoutes.filter((r) => r.tried);
    const remainingRoutes = updatedRoutes.filter((r) => !r.tried);
    const constraintClause = constraintHint ? ` 约束前提：${constraintHint}。` : "";

    if (triedRoutes.length > 0 && remainingRoutes.length > 0 && !fullSummary) {
      const doneText = triedRoutes.map((r) => `${r.label}${r.outcome ? `(${r.outcome})` : ""}`).join("、");
      const todoText = remainingRoutes.map((r) => `(${r.index}) ${r.text}`).join("；");
      return {
        strategy: "explore_remaining",
        selectedRoute: null,
        candidateRoutes: updatedRoutes,
        explorationState: { status: "exploring", routes: updatedRoutes },
        rationale: `已完成 ${triedRoutes.length}/${updatedRoutes.length} 条路线实测（${doneText}），仍有 ${remainingRoutes.length} 条待尝试，继续补齐对比证据。`,
        guidance:
          `已完成部分路线尝试（${doneText}），尚有未实测的候选路线：${todoText}。` +
          `请在安全可逆前提下继续逐条尝试剩余路线并记录结果，待全部路线实测完成后再进行汇总对比与最终规划。${constraintClause}`,
      };
    }

    if (remainingRoutes.length === 0 || (fullSummary && triedRoutes.length >= 2)) {
      const ranked = [...updatedRoutes].sort((a, b) => (b.evidenceScore || 0) - (a.evidenceScore || 0));
      const best = ranked[0];
      const second = ranked[1];
      const hasClearWinner = best && (best.evidenceScore || 0) > (second ? second.evidenceScore || 0 : -99);
      return {
        strategy: "converge_best",
        selectedRoute: hasClearWinner ? best : null,
        candidateRoutes: updatedRoutes,
        explorationState: {
          status: "converged",
          routes: updatedRoutes,
          winner: hasClearWinner ? `${best.label}：${best.text}` : null,
        },
        rationale: hasClearWinner
          ? `全部 ${updatedRoutes.length} 条候选路线已实测完成，「${best.label}」实测表现最优，收敛至该路线并清理落选分支。`
          : `全部 ${updatedRoutes.length} 条候选路线已实测完成，引导汇总指标对比、选定最终方案并进入后续规划。`,
        guidance: hasClearWinner
          ? `全部候选路线已实测完毕，综合实测结果优先收敛到【${best.label}：${best.text}】。请清理其余实验分支的临时改动，沿该最优路线继续完成后续规划、落地与全量测试验证。${constraintClause}`
          : `全部候选路线已实测完毕。请先以结构化对比表汇总各路线的实测指标与风险，明确选定最终最优路线并清理落选分支，随后继续后续规划与执行。${constraintClause}`,
      };
    }
  }

  const candidates = extractCandidateRoutes(cleanReply);
  const replyHasUncertainty = UNCERTAINTY_RE.test(cleanReply);

  if (candidates.length >= 2) {
    const scored = candidates.map((route) => {
      let score = 0;
      const risky = RISK_PENALTY_RE.test(route.text);
      if (risky) score -= 5;
      const bonusMatches = route.text.match(new RegExp(QUALITY_BONUS_RE.source, "gi"));
      if (bonusMatches) score += Math.min(bonusMatches.length, 3);
      // Explicit "recommended / 首选" marker inside the route itself
      if (/推荐|首选|\brecommended\b|\bpreferred\b/i.test(route.text)) score += 2;
      return { ...route, score, risky };
    });

    const viable = scored.filter((r) => !r.risky).sort((a, b) => b.score - a.score);

    // If all routes are risky, escalate safely instead of blindly executing.
    if (viable.length === 0) {
      return {
        strategy: "explore_all",
        selectedRoute: null,
        candidateRoutes: scored,
        rationale: "所有候选路线均包含高风险信号，要求先给出安全可逆的演练/验证方案并上报人工裁决。",
        guidance:
          "当前候选路线均存在高风险操作，请勿直接执行不可逆变更。请先在只读或沙箱/演练环境下验证低风险替代方案，并把仍需不可逆操作的部分整理为人工裁决项。",
      };
    }

    const top = viable[0];
    const second = viable[1];
    const clearWinner =
      viable.length === 1 ||
      (!replyHasUncertainty && top.score >= 2 && top.score - second.score >= 2);

    if (clearWinner) {
      const constraintClause = constraintHint ? ` 务必同时满足当前约束：${constraintHint}。` : "";
      return {
        strategy: "select_best",
        selectedRoute: top,
        candidateRoutes: scored,
        rationale: `「${top.label}」在安全性、可验证性与约束匹配度上明显占优（得分 ${top.score}），直接沿该路线推进。`,
        guidance: `基于当前回复评估，选择最优路线【${top.label}：${top.text}】立即推进落地，并在完成后执行对应测试与检查验证结果。${constraintClause}`,
      };
    }

    // Multiple viable options and cannot determine which is optimal -> try ALL routes safely first!
    const routeListText = viable.map((r) => `(${r.index}) ${r.text}`).join("；");
    const constraintClause = constraintHint ? ` 约束前提：${constraintHint}。` : "";
    return {
      strategy: "explore_all",
      selectedRoute: null,
      candidateRoutes: scored,
      explorationState: {
        status: "exploring",
        routes: viable.map((r) => ({ index: r.index, label: r.label, text: r.text, tried: false, outcome: null })),
      },
      rationale: `存在 ${viable.length} 条安全可行的候选路线且当前无法确定最优解，引导主 Agent 逐条实测后再做后续规划。`,
      guidance:
        `当前候选路线尚无法确定哪条最优，请在安全、可逆前提下对每条可行路线都进行小步尝试与实测：${routeListText}。` +
        `请分别记录每条路线的实际效果、关键指标与潜在风险对比，待全部尝试完成后再汇总结果、选定最终最优路线并继续后续规划与执行。${constraintClause}`,
    };
  }

  if (ERROR_SIGNAL_RE.test(cleanReply)) {
    return {
      strategy: "fix_error",
      selectedRoute: null,
      candidateRoutes: candidates,
      rationale: "检测到主 Agent 回复包含报错/失败信息，引导先定位根因并做最小修复后重跑验证。",
      guidance:
        "检测到上一步存在报错或验证失败。请先基于完整错误栈定位根本原因，执行最小可逆修复，并重新运行对应测试验证通过后再继续后续步骤。",
    };
  }

  if (PLAN_ONLY_RE.test(cleanReply)) {
    const constraintClause = constraintHint ? ` 遵守约束：${constraintHint}。` : "";
    return {
      strategy: "execute_plan",
      selectedRoute: candidates[0] || null,
      candidateRoutes: candidates,
      rationale: "主 Agent 已给出计划或停在确认节点，引导直接落地执行并产出可验证结果。",
      guidance: `当前计划明确且未触发人工阻塞项，请直接开始执行第一步并产出可验证的改动与测试结果，不要停留在计划阶段。${constraintClause}`,
    };
  }

  return {
    strategy: "continue",
    selectedRoute: candidates[0] || null,
    candidateRoutes: candidates,
    rationale: "未出现分歧选项或阻塞报错，沿当前主线持续推进并验证。",
    guidance: `${DEFAULT_NUDGE_PROMPT} Latest reply summary: ${cleanReply.slice(0, 140)}`,
  };
}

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
function resolveDshAgent(host, sessionKey) {
  const agentsSvc = getHostService(host, ["agents", "agent"]);
  if (!agentsSvc) return null;
  // Direct agent instance with inbox primitives
  if (typeof agentsSvc.followup === "function" || typeof agentsSvc.steer === "function" || typeof agentsSvc.inject === "function") {
    return agentsSvc;
  }
  if (sessionKey) {
    for (const lookup of ["getBySession", "getForSession", "forSession", "get"]) {
      if (typeof agentsSvc[lookup] === "function") {
        try {
          const found = agentsSvc[lookup](sessionKey);
          if (found && typeof found === "object") return found;
        } catch {
          // Ignore lookup error.
        }
      }
    }
  }
  if (agentsSvc.active && typeof agentsSvc.active === "object") return agentsSvc.active;
  if (typeof agentsSvc.list === "function") {
    try {
      const list = agentsSvc.list();
      if (Array.isArray(list) && list.length > 0) {
        if (sessionKey) {
          const match = list.find((a) => a && (a.sessionId === sessionKey || a.sessionKey === sessionKey || a.session?.id === sessionKey));
          if (match) return match;
        }
        return list[0];
      }
    } catch {
      // Ignore list error.
    }
  }
  return null;
}

export function resolveSessionInjector(host, customInject, { sessionKey = null, deliveryMode = "followup" } = {}) {
  if (typeof customInject === "function") {
    return {
      name: "custom",
      send: async (payload) => customInject(payload),
    };
  }
  if (!host || typeof host !== "object") return null;

  // 1. Native DSH Agent Inbox primitives: followup() / steer() / inject()
  const dshAgent = resolveDshAgent(host, sessionKey);
  if (dshAgent) {
    const order =
      deliveryMode === "steer"
        ? ["steer", "followup", "inject"]
        : deliveryMode === "inject"
          ? ["inject", "followup", "steer"]
          : ["followup", "steer", "inject"];
    for (const method of order) {
      if (typeof dshAgent[method] === "function") {
        return {
          name: `dsh.agent.${method}`,
          send: async (payload) => {
            // DSH inbox primitives accept either a structured message object or text
            return dshAgent[method]({
              role: "user",
              kind: "advisor",
              sourceKind: "advisor",
              text: payload.message,
              content: payload.message,
              metadata: payload.metadata,
            });
          },
        };
      }
    }
  }

  // 2. Host direct methods (OpenClaw / custom harness)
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

  // 3. Generic sessions service fallback
  const sessionsSvc = getHostService(host, ["sessions", "session", "chat", "conversation", "harness"]);
  if (sessionsSvc) {
    for (const method of ["followup", "steer", "send", "sendMessage", "inject", "injectMessage", "postMessage", "dispatch"]) {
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
export function buildNudgeMessage({ reason, customPrompt, routePlan, latestAudit, maxRounds, round } = {}) {
  const roundLabel =
    Number.isInteger(round) && Number.isInteger(maxRounds) ? ` (round ${round}/${maxRounds})` : "";

  if (customPrompt && typeof customPrompt === "string" && customPrompt.trim()) {
    const cleanCustom = redactText(customPrompt.trim()).slice(0, 600);
    return `[Agent Booster | advisor${roundLabel}] ${cleanCustom}`;
  }

  if (routePlan && typeof routePlan.guidance === "string" && routePlan.guidance.trim()) {
    return `[Agent Booster | advisor${roundLabel}] ${redactText(routePlan.guidance.trim()).slice(0, 700)}`;
  }

  const hint =
    reason && typeof reason === "string" && reason.trim()
      ? redactText(reason.trim()).slice(0, 200)
      : latestAudit && latestAudit.guardianSummary
        ? redactText(String(latestAudit.guardianSummary)).slice(0, 160)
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
  lastAgentReply = "",
  customPrompt = "",
  deliveryMode = "followup",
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
    limit: Math.max(cfg.maxRounds * 6, 60),
  });
  const resetMs = cfg.roundResetAt ? Date.parse(cfg.roundResetAt) : 0;
  const nudgeCount = audit.entries.filter((rec) => {
    if (rec.action !== "nudge_continue" && rec.action !== "auto_reply") return false;
    if (resetMs && rec.timestamp) {
      const ts = Date.parse(rec.timestamp);
      if (Number.isFinite(ts) && ts < resetMs) return false;
    }
    return true;
  }).length;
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
  const hasCustomPrompt = typeof customPrompt === "string" && customPrompt.trim().length > 0;
  const routePlan = hasCustomPrompt
    ? {
        strategy: "custom",
        selectedRoute: null,
        candidateRoutes: [],
        rationale: "使用用户指定的自定义推进指令。",
        guidance: redactText(customPrompt.trim()).slice(0, 600),
      }
    : analyzeAgentReplyAndPlanRoute(lastAgentReply, {
        constraints: typeof store.getConstraints === "function" ? store.getConstraints() : null,
        latestAudit,
        activeExploration: typeof store.getExploration === "function" ? store.getExploration(normalizedSession) : null,
      });

  if (routePlan.explorationState && typeof store.saveExploration === "function") {
    store.saveExploration(normalizedSession, routePlan.explorationState);
  }

  const message = buildNudgeMessage({
    reason,
    customPrompt: hasCustomPrompt ? customPrompt : "",
    routePlan: hasCustomPrompt ? null : routePlan,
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
      routeStrategy: routePlan.strategy,
      candidateCount: routePlan.candidateRoutes.length,
      round: nextRound,
      maxRounds: cfg.maxRounds,
    },
  };

  const strategyTag = routePlan.strategy;
  const injector = resolveSessionInjector(host, injectMessage, { sessionKey: normalizedSession, deliveryMode });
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
      guardianSummary: `Nudge prepared (${strategyTag}, clipboard) on ${harness}: ${redactText(message).slice(0, 140)}`,
      advisorSummary: `[${strategyTag}] ${routePlan.rationale} (round ${nextRound}/${cfg.maxRounds})`,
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
      routePlan,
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
    guardianSummary: `Nudge injected (${strategyTag}) via ${injector.name} on ${harness}`,
    advisorSummary: `[${strategyTag}] ${routePlan.rationale} (round ${nextRound}/${cfg.maxRounds})`,
  });

  return {
    sent: true,
    reason: "injected",
    injector: injector.name,
    harness,
    sessionKey: normalizedSession,
    round: nextRound,
    maxRounds: cfg.maxRounds,
    routePlan,
    message,
  };
}
