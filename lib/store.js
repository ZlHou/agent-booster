/**
 * Zero-dependency local state store for Agent Booster (v1.5.0).
 * Manages `.agent-booster/`:
 *   - config.json       (mode, enforcement: enforce|audit, maxRounds, atomic fsync write)
 *   - disabled          (optional kill-switch marker file to pause without uninstalling)
 *   - constraints.json  (4-layer hierarchy: system / project / session / conversation)
 *   - queue.json        (deferred human decision queue with approved/rejected/deferred/waived)
 *   - audit.jsonl       (SHA-256 hash-chained, redacted JSONL audit trail with fsync)
 */
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  writeSync,
  fsyncSync,
  renameSync,
  unlinkSync,
  readFileSync,
  chmodSync,
} from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { join, resolve } from "node:path";

export const VALID_MODES = ["approval", "supervision", "progression"];
export const LEGACY_MODE_ALIASES = Object.freeze({ advisor: "progression" });

/**
 * Check whether serialized text violates any custom `禁止:` / `forbid:` / `deny:`
 * rule across active constraint layers (conversation > session > project > system).
 * Returns the matched forbidden phrase, or `""` if clean.
 */
export function matchCustomConstraint(constraints, text) {
  if (!constraints || typeof text !== "string" || !text) return "";
  const layers = constraints.layers || constraints;
  const hay = text.toLowerCase();
  for (const layerName of ["conversation", "session", "project", "system"]) {
    const list = Array.isArray(layers[layerName]) ? layers[layerName] : [];
    for (const rule of list) {
      if (typeof rule !== "string") continue;
      const m = rule.match(/^(?:禁止|forbid|deny)\s*[:：]\s*(.+)$/i);
      if (m && m[1]) {
        const phrase = m[1].trim();
        if (phrase && hay.includes(phrase.toLowerCase())) {
          return phrase;
        }
      }
    }
  }
  return "";
}

export function normalizeMode(mode) {
  if (typeof mode !== "string") return null;
  const trimmed = mode.trim();
  if (VALID_MODES.includes(trimmed)) return trimmed;
  if (Object.prototype.hasOwnProperty.call(LEGACY_MODE_ALIASES, trimmed)) {
    return LEGACY_MODE_ALIASES[trimmed];
  }
  return null;
}
export const VALID_ENFORCEMENTS = ["enforce", "audit"];
export const CONSTRAINT_LAYERS = ["system", "project", "session", "conversation"];
export const VALID_DECISIONS = ["allow", "deny"];
export const VALID_SEVERITIES = ["info", "nit", "concern", "blocker"];
export const GENESIS_HASH = "0".repeat(64);
export const DEFAULT_MAX_ROUNDS = 8;

const DEFAULT_CONSTRAINTS = {
  system: [
    "只读评审，绝不直接修改代码或执行破坏性命令",
    "无法确认安全或证据截断时一律失败关闭（deny）",
    "无明确可行动问题时默认输出 Nothing to add",
    "排除插件自身注入上下文作为用户授权锚点",
  ],
  project: [
    "修改配置文件或脚本后必须执行测试与检查",
  ],
  session: [],
  conversation: [],
};

const REDACT_ASSIGN_RE =
  /((?:api[_-]?key|token|secret|password|passwd|pwd|authorization|credential|private[_-]?key|access[_-]?key)\s*[:=]\s*(?:Bearer\s+|Basic\s+)?)(['"]?)([^\s"';&|,)]+)/gi;

export function redactText(input) {
  if (typeof input !== "string") return "";
  return input.replace(REDACT_ASSIGN_RE, "$1$2[REDACTED]");
}

function stableSortValue(value) {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = stableSortValue(value[key]);
    }
    return out;
  }
  return value;
}

export function computeRecordHash(recordWithoutHash) {
  const canonical = JSON.stringify(stableSortValue(recordWithoutHash));
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function ensureDir(dirPath) {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true });
  }
}

function atomicWriteJson(targetPath, data) {
  const dir = resolve(targetPath, "..");
  ensureDir(dir);
  const tmpPath = join(dir, `.tmp-${randomBytes(6).toString("hex")}.json`);
  const content = JSON.stringify(data, null, 2) + "\n";
  const fd = openSync(tmpPath, "w", 0o600);
  try {
    writeSync(fd, content, 0, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmpPath, targetPath);
  } catch (err) {
    if (existsSync(tmpPath)) unlinkSync(tmpPath);
    throw err;
  }
}

function readJsonOrDefault(targetPath, fallback) {
  if (!existsSync(targetPath)) return structuredClone(fallback);
  try {
    const parsed = JSON.parse(readFileSync(targetPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : structuredClone(fallback);
  } catch {
    return structuredClone(fallback);
  }
}

export function createBoosterStore(options = {}) {
  const stateDir = resolve(options.stateDir || ".agent-booster");
  const defaultMode = normalizeMode(options.defaultMode) || "approval";
  const defaultAutoDrive = typeof options.defaultAutoDrive === "boolean" ? options.defaultAutoDrive : true;
  const defaultInjectInfo = typeof options.defaultInjectInfo === "boolean" ? options.defaultInjectInfo : false;
  const maxAuditEntries = Number.isInteger(options.maxAuditEntries) && options.maxAuditEntries > 0
    ? options.maxAuditEntries
    : 500;

  const paths = {
    config: join(stateDir, "config.json"),
    disabled: join(stateDir, "disabled"),
    constraints: join(stateDir, "constraints.json"),
    queue: join(stateDir, "queue.json"),
    audit: join(stateDir, "audit.jsonl"),
    exploration: join(stateDir, "exploration.json"),
  };

  function getConfig() {
    const raw = readJsonOrDefault(paths.config, { mode: defaultMode });
    const mode = normalizeMode(raw.mode) || defaultMode;
    const enforcement = VALID_ENFORCEMENTS.includes(raw.enforcement) ? raw.enforcement : "enforce";
    const maxRounds = Number.isInteger(raw.maxRounds) && raw.maxRounds > 0 ? raw.maxRounds : DEFAULT_MAX_ROUNDS;
    const autoDrive = typeof raw.autoDrive === "boolean" ? raw.autoDrive : defaultAutoDrive;
    const injectInfo = typeof raw.injectInfo === "boolean" ? raw.injectInfo : defaultInjectInfo;
    const autoReview = typeof raw.autoReview === "boolean" ? raw.autoReview : true;
    const enforceBeforeToolCall = typeof raw.enforceBeforeToolCall === "boolean" ? raw.enforceBeforeToolCall : false;
    const reviewModel = typeof raw.reviewModel === "string" ? redactText(raw.reviewModel.trim()).slice(0, 128) : "";
    const roundResetAt = typeof raw.roundResetAt === "string" && raw.roundResetAt.trim() ? raw.roundResetAt.trim() : null;
    return {
      mode,
      enforcement,
      maxRounds,
      autoDrive,
      injectInfo,
      autoReview,
      enforceBeforeToolCall,
      reviewModel,
      roundResetAt,
      disabled: existsSync(paths.disabled),
      updatedAt: raw.updatedAt || null,
      configured: existsSync(paths.config),
    };
  }

  function setMode(nextMode) {
    const normalized = normalizeMode(nextMode);
    if (!normalized) {
      throw new Error(`Invalid mode "${nextMode}". Expected one of: ${VALID_MODES.join(", ")} (legacy alias: advisor)`);
    }
    const current = readJsonOrDefault(paths.config, {});
    const updated = {
      ...current,
      mode: normalized,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(paths.config, updated);
    return getConfig();
  }

  function setPolicy(patch = {}) {
    if (!patch || typeof patch !== "object") {
      throw new Error("Policy patch must be an object.");
    }
    const current = readJsonOrDefault(paths.config, {});
    const updated = {
      ...current,
      updatedAt: new Date().toISOString(),
    };
    if ("autoDrive" in patch) {
      updated.autoDrive = Boolean(patch.autoDrive);
    }
    if ("injectInfo" in patch) {
      updated.injectInfo = Boolean(patch.injectInfo);
    }
    if ("autoReview" in patch) {
      updated.autoReview = Boolean(patch.autoReview);
    }
    if ("enforceBeforeToolCall" in patch) {
      updated.enforceBeforeToolCall = Boolean(patch.enforceBeforeToolCall);
    }
    if ("reviewModel" in patch) {
      updated.reviewModel = typeof patch.reviewModel === "string"
        ? redactText(patch.reviewModel.trim()).slice(0, 128)
        : "";
    }
    if ("maxRounds" in patch) {
      const n = Number(patch.maxRounds);
      if (!Number.isInteger(n) || n < 1) {
        throw new Error("maxRounds must be a positive integer.");
      }
      updated.maxRounds = n;
    }
    atomicWriteJson(paths.config, updated);
    return getConfig();
  }

  function setEnforcement(nextEnforcement) {
    if (!VALID_ENFORCEMENTS.includes(nextEnforcement)) {
      throw new Error(`Invalid enforcement "${nextEnforcement}". Expected one of: ${VALID_ENFORCEMENTS.join(", ")}`);
    }
    const current = readJsonOrDefault(paths.config, {});
    const updated = {
      ...current,
      enforcement: nextEnforcement,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(paths.config, updated);
    return getConfig();
  }

  function setKillSwitch(disabled) {
    ensureDir(stateDir);
    if (disabled) {
      const fd = openSync(paths.disabled, "w", 0o600);
      try {
        writeSync(fd, `disabledAt=${new Date().toISOString()}\n`, 0, "utf8");
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } else if (existsSync(paths.disabled)) {
      unlinkSync(paths.disabled);
    }
    return getConfig();
  }

  function getConstraints() {
    const raw = readJsonOrDefault(paths.constraints, DEFAULT_CONSTRAINTS);
    const out = {};
    for (const layer of CONSTRAINT_LAYERS) {
      const items = Array.isArray(raw[layer]) ? raw[layer] : [];
      out[layer] = items
        .filter((s) => typeof s === "string" && s.trim().length > 0)
        .map((s) => redactText(s.trim()));
    }
    return {
      layers: out,
      updatedAt: raw.updatedAt || null,
    };
  }

  function saveConstraints(nextLayers) {
    if (!nextLayers || typeof nextLayers !== "object") {
      throw new Error("Constraints payload must be an object keyed by layer.");
    }
    const current = getConstraints().layers;
    const merged = {};
    for (const layer of CONSTRAINT_LAYERS) {
      if (layer in nextLayers) {
        const list = nextLayers[layer];
        if (!Array.isArray(list) || !list.every((item) => typeof item === "string")) {
          throw new Error(`Constraint layer "${layer}" must be an array of strings.`);
        }
        merged[layer] = list
          .map((item) => redactText(item.trim()))
          .filter((item) => item.length > 0);
      } else {
        merged[layer] = current[layer];
      }
    }
    const payload = {
      ...merged,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(paths.constraints, payload);
    return getConstraints();
  }

  function addConstraint(layer = "session", text = "") {
    if (!CONSTRAINT_LAYERS.includes(layer)) {
      throw new Error(`Invalid constraint layer "${layer}". Expected one of: ${CONSTRAINT_LAYERS.join(", ")}`);
    }
    const clean = redactText(String(text || "").trim()).slice(0, 240);
    if (!clean) {
      throw new Error("Constraint text must be non-empty.");
    }
    const current = getConstraints().layers;
    const list = Array.isArray(current[layer]) ? [...current[layer]] : [];
    if (!list.includes(clean)) {
      list.push(clean);
    }
    return saveConstraints({ [layer]: list });
  }

  function removeConstraint(layer = "session", text = "") {
    if (!CONSTRAINT_LAYERS.includes(layer)) {
      throw new Error(`Invalid constraint layer "${layer}". Expected one of: ${CONSTRAINT_LAYERS.join(", ")}`);
    }
    const target = String(text || "").trim();
    const current = getConstraints().layers;
    const list = (Array.isArray(current[layer]) ? current[layer] : []).filter((item) => item !== target);
    return saveConstraints({ [layer]: list });
  }

  function readExplorationMap() {
    const raw = readJsonOrDefault(paths.exploration, {});
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  }

  function getExploration(sessionKey = null) {
    const map = readExplorationMap();
    const key = typeof sessionKey === "string" && sessionKey.trim() ? sessionKey.trim() : "__default__";
    return map[key] || (key !== "__default__" ? map.__default__ || null : null);
  }

  function saveExploration(sessionKey = null, nextState = null) {
    const map = readExplorationMap();
    const key = typeof sessionKey === "string" && sessionKey.trim() ? sessionKey.trim() : "__default__";
    if (!nextState) {
      delete map[key];
    } else {
      const routes = Array.isArray(nextState.routes)
        ? nextState.routes.slice(0, 6).map((r, i) => ({
            index: Number.isInteger(r.index) ? r.index : i + 1,
            label: redactText(String(r.label || `路线 ${i + 1}`)).slice(0, 40),
            text: redactText(String(r.text || "")).slice(0, 180),
            tried: Boolean(r.tried),
            outcome: r.outcome ? redactText(String(r.outcome)).slice(0, 120) : null,
          }))
        : [];
      map[key] = {
        status: nextState.status === "converged" ? "converged" : "exploring",
        routes,
        winner: nextState.winner ? redactText(String(nextState.winner)).slice(0, 180) : null,
        startedAt: nextState.startedAt || (map[key] && map[key].startedAt) || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    atomicWriteJson(paths.exploration, map);
    return map[key] || null;
  }

  function clearExploration(sessionKey = null) {
    return saveExploration(sessionKey, null);
  }

  function resetRounds() {
    const current = readJsonOrDefault(paths.config, {});
    const now = new Date().toISOString();
    const updated = {
      ...current,
      roundResetAt: now,
      updatedAt: now,
    };
    atomicWriteJson(paths.config, updated);
    return getConfig();
  }

  function readLastChainHash() {
    if (!existsSync(paths.audit)) return GENESIS_HASH;
    let lastHash = GENESIS_HASH;
    const lines = readFileSync(paths.audit, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const rec = JSON.parse(trimmed);
        if (rec && typeof rec === "object" && typeof rec.hash === "string" && rec.hash) {
          lastHash = rec.hash;
        }
      } catch {
        // Skip malformed lines when chaining new entries.
      }
    }
    return lastHash;
  }

  function appendAuditLog(record) {
    ensureDir(stateDir);
    const isNew = !existsSync(paths.audit);
    const base = {
      timestamp: record.timestamp || new Date().toISOString(),
      decision: VALID_DECISIONS.includes(record.decision) ? record.decision : "deny",
      action: record.action || "deny",
      riskLevel: record.riskLevel || null,
      severity: VALID_SEVERITIES.includes(record.severity) ? record.severity : null,
      guardianSummary: redactText(String(record.guardianSummary || "")).slice(0, 240),
      toolName: record.toolName ? redactText(String(record.toolName)) : null,
      mode: normalizeMode(record.mode),
      reviewerPath: record.reviewerPath || "inline",
      round: typeof record.round === "number" ? record.round : null,
    };
    if (record.sessionKey && typeof record.sessionKey === "string" && record.sessionKey.trim()) {
      base.sessionKey = redactText(record.sessionKey.trim()).slice(0, 128);
    }
    if (record.sourceKind && typeof record.sourceKind === "string") {
      base.sourceKind = record.sourceKind.trim();
    }
    if (record.advisorSummary && typeof record.advisorSummary === "string") {
      base.advisorSummary = redactText(record.advisorSummary.trim()).slice(0, 120);
    }
    if (record.enforcement && VALID_ENFORCEMENTS.includes(record.enforcement)) {
      base.enforcement = record.enforcement;
    }
    if (record.callId) {
      base.callId = String(record.callId);
    }
    if (record.waivedFindingId) {
      base.waivedFindingId = String(record.waivedFindingId);
    }
    if (record.wouldDeny) {
      base.wouldDeny = true;
    }

    const prevHash = readLastChainHash();
    const withPrev = { ...base, prevHash };
    const safe = { ...withPrev, hash: computeRecordHash(withPrev) };

    const fd = openSync(paths.audit, "a", 0o600);
    try {
      writeSync(fd, JSON.stringify(safe) + "\n", null, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (isNew) {
      try {
        chmodSync(paths.audit, 0o600);
      } catch {
        // Ignore on filesystems without POSIX permissions.
      }
    }
    return safe;
  }

  function verifyAuditChain() {
    if (!existsSync(paths.audit)) {
      return {
        valid: true,
        exists: false,
        total: 0,
        verified: 0,
        tampered: [],
        malformedLines: 0,
      };
    }

    let expectedPrev = GENESIS_HASH;
    let total = 0;
    let verified = 0;
    let malformedLines = 0;
    const tampered = [];

    const lines = readFileSync(paths.audit, "utf8").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      let rec;
      try {
        rec = JSON.parse(trimmed);
      } catch {
        malformedLines += 1;
        tampered.push({ line: i + 1, reason: "malformed_json" });
        continue;
      }
      if (!rec || typeof rec !== "object") {
        malformedLines += 1;
        tampered.push({ line: i + 1, reason: "not_object" });
        continue;
      }
      total += 1;
      const { hash, ...body } = rec;
      const prevOk = rec.prevHash === expectedPrev;
      const hashOk = hash === computeRecordHash(body);
      if (!prevOk) tampered.push({ line: i + 1, reason: "prev_hash_mismatch" });
      if (!hashOk) tampered.push({ line: i + 1, reason: "hash_mismatch" });
      if (prevOk && hashOk) verified += 1;
      if (typeof hash === "string" && hash) expectedPrev = hash;
    }

    return {
      valid: tampered.length === 0 && malformedLines === 0,
      exists: true,
      total,
      verified,
      tampered,
      malformedLines,
    };
  }

  function getQueue(filters = {}) {
    const raw = readJsonOrDefault(paths.queue, { items: [] });
    const items = Array.isArray(raw.items) ? raw.items : [];
    const sessionKey = typeof filters.sessionKey === "string" ? filters.sessionKey.trim() : "";
    const mapped = items.map((item) => ({
      id: String(item.id || ""),
      question: redactText(String(item.question || "")),
      options: Array.isArray(item.options) ? item.options.map((o) => redactText(String(o))) : [],
      recommendation: item.recommendation ? redactText(String(item.recommendation)) : null,
      riskLevel: item.riskLevel || "medium",
      blocks: redactText(String(item.blocks || "")),
      status: item.status || "pending",
      chosenOption: item.chosenOption ? redactText(String(item.chosenOption)) : null,
      waiveReason: item.waiveReason ? redactText(String(item.waiveReason)) : null,
      resolvedAt: item.resolvedAt || null,
      sessionKey: item.sessionKey ? redactText(String(item.sessionKey)) : null,
    }));
    const filtered = sessionKey ? mapped.filter((item) => item.sessionKey === sessionKey) : mapped;
    return {
      items: filtered,
      total: mapped.length,
    };
  }

  function enqueueDecision(entry) {
    if (!entry || typeof entry.id !== "string" || !entry.id.trim()) {
      throw new Error("Decision entry requires a non-empty string id.");
    }
    const raw = readJsonOrDefault(paths.queue, { items: [] });
    const items = Array.isArray(raw.items) ? raw.items : [];
    const filtered = items.filter((item) => item.id !== entry.id.trim());
    filtered.push({
      id: entry.id.trim(),
      question: redactText(String(entry.question || "")),
      options: Array.isArray(entry.options) ? entry.options.map((o) => redactText(String(o))) : [],
      recommendation: entry.recommendation ? redactText(String(entry.recommendation)) : null,
      riskLevel: entry.riskLevel || "medium",
      blocks: redactText(String(entry.blocks || "")),
      status: "pending",
      chosenOption: null,
      waiveReason: null,
      resolvedAt: null,
      sessionKey:
        typeof entry.sessionKey === "string" && entry.sessionKey.trim()
          ? redactText(entry.sessionKey.trim()).slice(0, 128)
          : null,
    });
    atomicWriteJson(paths.queue, { items: filtered, updatedAt: new Date().toISOString() });
    return getQueue();
  }

  function resolveDecision(id, resolution) {
    const targetId = String(id || "").trim();
    if (!targetId) throw new Error("Decision id is required.");
    const action = resolution?.status;
    if (
      action !== "approved" &&
      action !== "rejected" &&
      action !== "deferred" &&
      action !== "waived"
    ) {
      throw new Error('Resolution status must be "approved", "rejected", "deferred", or "waived".');
    }
    const raw = readJsonOrDefault(paths.queue, { items: [] });
    const items = Array.isArray(raw.items) ? raw.items : [];
    const idx = items.findIndex((item) => item.id === targetId);
    if (idx === -1) throw new Error(`Decision "${targetId}" not found.`);

    const waiveReason = resolution.reason ? redactText(String(resolution.reason)).slice(0, 240) : null;
    items[idx] = {
      ...items[idx],
      status: action,
      chosenOption: resolution.chosenOption ? redactText(String(resolution.chosenOption)) : null,
      waiveReason: action === "waived" ? waiveReason : null,
      resolvedAt: action === "deferred" ? null : new Date().toISOString(),
    };
    atomicWriteJson(paths.queue, { items, updatedAt: new Date().toISOString() });

    if (action === "waived") {
      appendAuditLog({
        decision: "allow",
        action: "waive",
        severity: "info",
        reviewerPath: "rule",
        waivedFindingId: targetId,
        guardianSummary: waiveReason || `Waived finding ${targetId}`,
      });
    }
    return getQueue();
  }

  function getAuditLogs(filters = {}) {
    const entries = [];
    let malformedLines = 0;
    const decisions = { allow: 0, deny: 0 };
    const actions = {};
    const severities = {};
    const riskLevels = {};

    if (existsSync(paths.audit)) {
      const lines = readFileSync(paths.audit, "utf8").split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const rec = JSON.parse(trimmed);
          if (!rec || typeof rec !== "object") {
            malformedLines += 1;
            continue;
          }
          if (rec.decision === "allow" || rec.decision === "deny") {
            decisions[rec.decision] += 1;
          }
          if (rec.action) actions[rec.action] = (actions[rec.action] || 0) + 1;
          if (rec.severity) severities[rec.severity] = (severities[rec.severity] || 0) + 1;
          if (rec.riskLevel) riskLevels[rec.riskLevel] = (riskLevels[rec.riskLevel] || 0) + 1;

          entries.push({
            ...rec,
            guardianSummary: redactText(String(rec.guardianSummary || rec.reason || "")),
            advisorSummary: rec.advisorSummary ? redactText(String(rec.advisorSummary)) : undefined,
          });
        } catch {
          malformedLines += 1;
        }
      }
    }

    const sessionKey = typeof filters.sessionKey === "string" ? filters.sessionKey.trim() : "";
    const q = typeof filters.query === "string" ? filters.query.trim().toLowerCase() : "";
    const sessionSet = new Set();
    for (const rec of entries) {
      if (rec.sessionKey && typeof rec.sessionKey === "string" && rec.sessionKey.trim()) {
        sessionSet.add(rec.sessionKey.trim());
      }
    }
    const filtered = entries.filter((rec) => {
      if (sessionKey && rec.sessionKey !== sessionKey) return false;
      if (filters.decision && filters.decision !== "all" && rec.decision !== filters.decision) return false;
      if (filters.severity && filters.severity !== "all" && rec.severity !== filters.severity) return false;
      if (filters.action && filters.action !== "all" && rec.action !== filters.action) return false;
      if (q) {
        const hay = `${rec.toolName || ""} ${rec.guardianSummary || ""} ${rec.advisorSummary || ""} ${rec.mode || ""} ${rec.sessionKey || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const limit = Math.min(Math.max(Number(filters.limit) || 100, 1), maxAuditEntries);
    return {
      total: entries.length,
      filteredTotal: filtered.length,
      malformedLines,
      sessionKeys: Array.from(sessionSet).sort(),
      counts: { decisions, actions, severities, riskLevels },
      entries: filtered.slice(-limit).reverse(),
    };
  }

  function getSnapshot(auditFilters = {}) {
    const cfg = getConfig();
    const queue = getQueue({ sessionKey: auditFilters.sessionKey });
    const allQueue = getQueue();
    const audit = getAuditLogs(auditFilters);
    const sessions = new Set(audit.sessionKeys || []);
    for (const item of allQueue.items) {
      if (item.sessionKey) sessions.add(item.sessionKey);
    }
    const resetMs = cfg.roundResetAt ? Date.parse(cfg.roundResetAt) : 0;
    const roundEntries = getAuditLogs({
      sessionKey: auditFilters.sessionKey,
      limit: Math.max(cfg.maxRounds * 6, 60),
    }).entries;
    const currentRound = roundEntries.filter((rec) => {
      if (rec.action !== "nudge_continue" && rec.action !== "auto_reply") return false;
      if (resetMs && rec.timestamp) {
        const ts = Date.parse(rec.timestamp);
        if (Number.isFinite(ts) && ts < resetMs) return false;
      }
      return true;
    }).length;
    return {
      stateDir,
      activeSessionKey:
        typeof auditFilters.sessionKey === "string" && auditFilters.sessionKey.trim()
          ? auditFilters.sessionKey.trim()
          : null,
      sessions: Array.from(sessions).sort(),
      config: cfg,
      roundProgress: {
        current: currentRound,
        maxRounds: cfg.maxRounds,
        resetAt: cfg.roundResetAt,
      },
      exploration: getExploration(auditFilters.sessionKey),
      constraints: getConstraints(),
      queue,
      audit,
    };
  }

  return {
    stateDir,
    paths,
    getConfig,
    setMode,
    setPolicy,
    setEnforcement,
    setKillSwitch,
    resetRounds,
    getConstraints,
    saveConstraints,
    addConstraint,
    removeConstraint,
    getExploration,
    saveExploration,
    clearExploration,
    getQueue,
    enqueueDecision,
    resolveDecision,
    getAuditLogs,
    appendAuditLog,
    verifyAuditChain,
    getSnapshot,
  };
}
