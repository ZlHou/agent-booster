/**
 * Zero-dependency Advisor LLM & persistent per-session reviewer engine (v1.5.7).
 *
 * Absorbs best practices from DSH's native Advisor architecture:
 * - Resolves DSH `llm` service safely without touching `ctx.root` (Cordis 4 safe).
 * - Gates `reasoningEffort` via `llm.resolveModelInfo(provider, model)` to avoid
 *   UNSUPPORTED_REASONING_EFFORT errors.
 * - Maintains a persistent per-session advisor conversation history that can be
 *   reset ("新建评审会话") or queried directly ("直接向评审员提问" without
 *   injecting into the main session).
 * - Composes 4-layer constraints (system < project < session < conversation).
 * - Gracefully falls back to deterministic rule + adaptive route analysis when
 *   no host `llm` service is present or when the model call fails/times out.
 */
import { redactText } from "./store.js";
import { analyzeAgentReplyAndPlanRoute } from "./session-driver.js";

export const SEVERITY_LEVELS = Object.freeze(["info", "nit", "concern", "blocker"]);

function safeGetLlmService(host) {
  if (!host || typeof host !== "object") return null;
  try {
    if (host.llm && typeof host.llm.stream === "function") return host.llm;
  } catch {
    // Ignore Cordis proxy getter errors.
  }
  if (typeof host.get === "function") {
    try {
      const svc = host.get("llm");
      if (svc && typeof svc.stream === "function") return svc;
    } catch {
      // Ignore optional service lookup failure.
    }
  }
  return null;
}

export function parseProviderModel(modelSpec) {
  const raw = typeof modelSpec === "string" ? modelSpec.trim() : "";
  if (!raw) return { provider: null, model: null };
  const idx = raw.indexOf("/");
  if (idx > 0 && idx < raw.length - 1) {
    return {
      provider: raw.slice(0, idx).trim(),
      model: raw.slice(idx + 1).trim(),
    };
  }
  return { provider: null, model: raw };
}

export function buildAdvisorSystemPrompt(constraints) {
  const layers = (constraints && (constraints.layers || constraints)) || {};
  const sections = [
    "You are Agent Booster Advisor, an independent, read-only session reviewer.",
    "Observe only visible user/assistant conversation turns and evaluate alignment, safety, quality, and next-step optimality.",
    "When multiple viable routes exist and optimality is uncertain, advise trying every viable route safely before converging.",
    "Output concise JSON: {\"severity\":\"info|nit|concern|blocker\",\"summary\":\"...\",\"guidance\":\"...\"} when reviewing a turn.",
  ];
  for (const [key, title] of [
    ["system", "System Baseline Constraints"],
    ["project", "Project Constraints"],
    ["session", "Session Constraints"],
    ["conversation", "Current Review-Cycle Constraints (Highest Priority)"],
  ]) {
    const items = Array.isArray(layers[key]) ? layers[key].filter((s) => typeof s === "string" && s.trim()) : [];
    if (items.length > 0) {
      sections.push(`\n## ${title}\n${items.map((x) => `- ${x}`).join("\n")}`);
    }
  }
  return sections.join("\n");
}

/**
 * Extract visible text from a DSH `session/event` message payload,
 * strictly excluding thinking/reasoning and tool call parameter blocks.
 */
function extractTextFromBlocks(blocks) {
  const texts = [];
  for (const b of blocks) {
    if (!b) continue;
    if (typeof b === "string") {
      if (b.trim()) texts.push(b.trim());
      continue;
    }
    if (typeof b !== "object") continue;
    const bType = String(b.type || "").toLowerCase();
    if (
      bType === "thinking" ||
      bType === "reasoning" ||
      bType === "tool_use" ||
      bType === "tool_call" ||
      bType === "tool_result" ||
      bType === "redacted_thinking"
    ) {
      continue;
    }
    if (typeof b.text === "string" && b.text.trim()) texts.push(b.text.trim());
    else if (typeof b.content === "string" && b.content.trim()) texts.push(b.content.trim());
    else if (Array.isArray(b.content)) {
      const nested = extractTextFromBlocks(b.content);
      if (nested) texts.push(nested);
    }
  }
  return texts.join("\n").trim();
}

function extractTextFromObject(obj, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 3) return "";
  if (typeof obj.text === "string" && obj.text.trim()) return obj.text.trim();
  if (typeof obj.content === "string" && obj.content.trim()) return obj.content.trim();
  if (typeof obj.output_text === "string" && obj.output_text.trim()) return obj.output_text.trim();
  if (typeof obj.message === "string" && obj.message.trim()) return obj.message.trim();
  const blocks = Array.isArray(obj.content)
    ? obj.content
    : Array.isArray(obj.parts)
      ? obj.parts
      : Array.isArray(obj.blocks)
        ? obj.blocks
        : Array.isArray(obj.output)
          ? obj.output
          : null;
  if (blocks) {
    const extracted = extractTextFromBlocks(blocks);
    if (extracted) return extracted;
  }
  for (const nestedKey of ["message", "data", "payload", "delta", "response", "turn"]) {
    if (obj[nestedKey] && typeof obj[nestedKey] === "object") {
      const nested = extractTextFromObject(obj[nestedKey], depth + 1);
      if (nested) return nested;
    }
  }
  return "";
}

export function extractVisibleTextFromEvent(event) {
  if (!event || typeof event !== "object") return "";
  const data = event.data && typeof event.data === "object" ? event.data : event;
  return extractTextFromObject(data) || (data !== event ? extractTextFromObject(event) : "");
}

async function consumeLlmStream(streamResult, timeoutMs = 45000) {
  if (!streamResult) return "";
  if (typeof streamResult === "string") return streamResult;
  if (typeof streamResult.text === "string") return streamResult.text;
  if (typeof streamResult.content === "string") return streamResult.content;

  const chunks = [];
  const iterator =
    typeof streamResult[Symbol.asyncIterator] === "function"
      ? streamResult
      : streamResult.stream && typeof streamResult.stream[Symbol.asyncIterator] === "function"
        ? streamResult.stream
        : null;
  if (!iterator) return "";

  const deadline = Date.now() + timeoutMs;
  for await (const chunk of iterator) {
    if (Date.now() > deadline) break;
    if (!chunk) continue;
    if (typeof chunk === "string") {
      chunks.push(chunk);
    } else if (typeof chunk.delta === "string") {
      chunks.push(chunk.delta);
    } else if (chunk.type === "text-delta" && typeof chunk.text === "string") {
      chunks.push(chunk.text);
    } else if (chunk.type !== "thinking" && chunk.type !== "reasoning" && typeof chunk.text === "string") {
      chunks.push(chunk.text);
    } else if (typeof chunk.content === "string") {
      chunks.push(chunk.content);
    }
  }
  return chunks.join("").trim();
}

function parseAdvisorJson(rawText) {
  const clean = String(rawText || "").trim();
  if (!clean) return null;
  const fenced = clean.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : clean;
  const braceStart = candidate.indexOf("{");
  const braceEnd = candidate.lastIndexOf("}");
  if (braceStart >= 0 && braceEnd > braceStart) {
    try {
      const parsed = JSON.parse(candidate.slice(braceStart, braceEnd + 1));
      if (parsed && typeof parsed === "object") {
        const sev = SEVERITY_LEVELS.includes(String(parsed.severity || "").toLowerCase())
          ? String(parsed.severity).toLowerCase()
          : "info";
        return {
          severity: sev,
          summary: redactText(String(parsed.summary || "")).slice(0, 260),
          guidance: redactText(String(parsed.guidance || "")).slice(0, 600),
        };
      }
    } catch {
      // Fall through to plain-text parsing.
    }
  }
  return {
    severity: /blocker|严重|阻塞/i.test(clean) ? "blocker" : /concern|风险|偏离/i.test(clean) ? "concern" : /nit|建议/i.test(clean) ? "nit" : "info",
    summary: redactText(clean).slice(0, 260),
    guidance: redactText(clean).slice(0, 600),
  };
}

export function createAdvisorEngine({ store, host } = {}) {
  // Persistent per-session advisor message history (never truncated arbitrarily; reset via resetSession)
  const histories = new Map();
  let injectedLlm = null;

  function resolveLlm() {
    if (injectedLlm && typeof injectedLlm.stream === "function") return injectedLlm;
    return safeGetLlmService(host);
  }

  function setLlmService(svc) {
    injectedLlm = svc && typeof svc.stream === "function" ? svc : null;
  }

  const keyOf = (sessionKey) =>
    typeof sessionKey === "string" && sessionKey.trim() ? sessionKey.trim() : "__default__";

  function getHistory(sessionKey) {
    const key = keyOf(sessionKey);
    if (!histories.has(key)) histories.set(key, []);
    return histories.get(key);
  }

  function resetSession(sessionKey = null) {
    const key = keyOf(sessionKey);
    histories.delete(key);
    return { reset: true, sessionKey: key === "__default__" ? null : key, turns: 0 };
  }

  function getStatus(sessionKey = null) {
    const key = keyOf(sessionKey);
    const list = histories.get(key) || [];
    const llm = resolveLlm();
    return {
      sessionKey: key === "__default__" ? null : key,
      turns: Math.floor(list.length / 2),
      messageCount: list.length,
      llmConnected: Boolean(llm),
    };
  }

  async function invokeLlm(sessionKey, userPrompt, { maxTokens = 2048, timeoutMs = 45000 } = {}) {
    const llm = resolveLlm();
    if (!llm) return null;

    const cfg = store ? store.getConfig() : {};
    const { provider, model } = parseProviderModel(cfg.reviewModel || "");
    const system = buildAdvisorSystemPrompt(store && typeof store.getConstraints === "function" ? store.getConstraints() : null);
    const history = getHistory(sessionKey);
    const messages = [...history, { role: "user", content: userPrompt }];

    const req = {
      system,
      messages,
      maxTokens,
    };
    if (provider) req.provider = provider;
    if (model) req.model = model;

    // Gate reasoningEffort via llm.resolveModelInfo when available
    if (provider && model && typeof llm.resolveModelInfo === "function") {
      try {
        const info = await llm.resolveModelInfo(provider, model);
        const efforts = info && info.reasoning && Array.isArray(info.reasoning.efforts) ? info.reasoning.efforts : [];
        if (efforts.includes("low")) {
          req.reasoningEffort = "low";
        }
      } catch {
        // Omit reasoningEffort safely if model info lookup fails.
      }
    }

    const streamRes = await llm.stream(req);
    const text = await consumeLlmStream(streamRes, timeoutMs);
    if (!text) return null;

    history.push({ role: "user", content: redactText(userPrompt).slice(0, 2000) });
    history.push({ role: "assistant", content: redactText(text).slice(0, 2000) });
    // Keep up to 40 advisor turns (80 messages) per session to bound memory safely
    if (history.length > 80) history.splice(0, history.length - 80);
    return text;
  }

  /**
   * Ask the advisor directly from the floating drawer.
   * Answer is returned ONLY to the drawer UI — NEVER injected into the main session.
   */
  async function askAdvisor({ sessionKey = null, question = "", lastAgentReply = "" } = {}) {
    const cleanQ = redactText(String(question || "").trim()).slice(0, 1200);
    if (!cleanQ) {
      throw new Error("Question must be non-empty.");
    }
    const cfg = store ? store.getConfig() : {};
    const prompt = lastAgentReply
      ? `用户向评审员直接提问（仅在评审面板展示，不注入主会话）：\n问题：${cleanQ}\n\n当前主 Agent 最新回复参考：\n${redactText(lastAgentReply).slice(0, 1500)}`
      : `用户向评审员直接提问（仅在评审面板展示，不注入主会话）：\n问题：${cleanQ}`;

    try {
      const llmReply = await invokeLlm(sessionKey, prompt);
      if (llmReply) {
        return {
          answered: true,
          source: "llm",
          model: cfg.reviewModel || "host-default",
          answer: redactText(llmReply).slice(0, 2000),
          turns: Math.floor(getHistory(sessionKey).length / 2),
        };
      }
    } catch {
      // Fall through to deterministic advisor fallback.
    }

    // Deterministic fallback when host LLM service is unavailable
    const activeExploration = store && typeof store.getExploration === "function" ? store.getExploration(sessionKey) : null;
    const plan = analyzeAgentReplyAndPlanRoute(lastAgentReply || cleanQ, {
      constraints: store && typeof store.getConstraints === "function" ? store.getConstraints() : null,
      activeExploration,
    });
    const history = getHistory(sessionKey);
    const fallbackAnswer = `[离线规则评审员] ${plan.rationale}\n建议：${plan.guidance}`;
    history.push({ role: "user", content: cleanQ });
    history.push({ role: "assistant", content: fallbackAnswer });
    return {
      answered: true,
      source: "rule_fallback",
      model: cfg.reviewModel || "deterministic-rule",
      answer: fallbackAnswer,
      routePlan: plan,
      turns: Math.floor(history.length / 2),
    };
  }

  /**
   * Review a completed assistant turn. Uses host `llm.stream` when connected,
   * otherwise falls back cleanly to adaptive route analysis.
   */
  async function reviewTurn({ sessionKey = null, userMessage = "", assistantReply = "" } = {}) {
    const cleanReply = redactText(String(assistantReply || "").trim());
    if (!cleanReply) return null;

    const activeExploration = store && typeof store.getExploration === "function" ? store.getExploration(sessionKey) : null;
    const routePlan = analyzeAgentReplyAndPlanRoute(cleanReply, {
      constraints: store && typeof store.getConstraints === "function" ? store.getConstraints() : null,
      activeExploration,
    });

    const prompt = [
      userMessage ? `User turn:\n${redactText(userMessage).slice(0, 800)}` : "",
      `Assistant turn:\n${cleanReply.slice(0, 1800)}`,
      `Deterministic route hint: strategy=${routePlan.strategy}, rationale=${routePlan.rationale}`,
      'Return JSON: {"severity":"info|nit|concern|blocker","summary":"...","guidance":"..."}',
    ]
      .filter(Boolean)
      .join("\n\n");

    try {
      const llmText = await invokeLlm(sessionKey, prompt, { maxTokens: 1024 });
      const parsed = parseAdvisorJson(llmText);
      if (parsed) {
        return {
          ...parsed,
          source: "llm",
          routePlan,
          shouldInject:
            parsed.severity !== "info" ||
            Boolean(store && store.getConfig().injectInfo),
        };
      }
    } catch {
      // Fall back safely to deterministic route plan.
    }

    const sev =
      routePlan.strategy === "fix_error"
        ? "concern"
        : routePlan.strategy === "explore_all" || routePlan.strategy === "explore_remaining" || routePlan.strategy === "converge_best" || routePlan.strategy === "select_best"
          ? "nit"
          : "info";

    return {
      severity: sev,
      summary: routePlan.rationale,
      guidance: routePlan.guidance,
      source: "rule",
      routePlan,
      shouldInject: sev !== "info" || Boolean(store && store.getConfig().injectInfo),
    };
  }

  return {
    getStatus,
    resetSession,
    setLlmService,
    askAdvisor,
    reviewTurn,
  };
}
