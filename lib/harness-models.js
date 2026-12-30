/**
 * Zero-dependency harness model discovery for Agent Booster.
 *
 * Reads model definitions from the active harness configuration files
 * (OpenClaw, DSH / DeepSeek Harness, OpenCode, or custom config path) and
 * returns normalized `{provider}/{model_name}` entries.
 *
 * Security:
 * - Read-only; never reads `.credentials.yaml` or `.env`.
 * - Never exposes raw API keys or secrets; all returned fields are redacted.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { redactText } from "./store.js";

const MAX_CONFIG_BYTES = 2 * 1024 * 1024;

function cleanScalar(raw) {
  if (typeof raw !== "string") return "";
  let s = raw.trim();
  if (!s) return "";
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    s = s.slice(1, -1);
  }
  return redactText(s.trim()).slice(0, 128);
}

/**
 * Normalize a (provider, modelName) pair or combined `provider/model_name` string
 * into `{ id: "{provider}/{model_name}", provider, model, label, source }`.
 * Returns null if either provider or model is missing.
 */
export function normalizeHarnessModel(providerRaw, modelRaw, { label, source } = {}) {
  let provider = cleanScalar(typeof providerRaw === "string" ? providerRaw : "");
  let model = cleanScalar(typeof modelRaw === "string" ? modelRaw : "");

  if (!provider && model.includes("/")) {
    const idx = model.indexOf("/");
    provider = model.slice(0, idx).trim();
    model = model.slice(idx + 1).trim();
  }

  if (!provider || !model) return null;
  // Strip duplicate leading `${provider}/` if the config already prefixed it.
  if (model.startsWith(`${provider}/`)) {
    model = model.slice(provider.length + 1).trim();
  }
  if (!model) return null;
  // Reject template placeholders like `{env:...}` or `${...}` or wildcards `*`.
  if (
    provider.includes("*") ||
    model.includes("*") ||
    provider.startsWith("{") ||
    provider.startsWith("${") ||
    model.startsWith("{") ||
    model.startsWith("${")
  ) {
    return null;
  }

  const id = `${provider}/${model}`;
  const cleanLabel = label ? cleanScalar(label) : "";
  return {
    id,
    provider,
    model,
    label: cleanLabel && cleanLabel !== id && cleanLabel !== model ? `${id} (${cleanLabel})` : id,
    source: source || "harness",
  };
}

/**
 * Relaxed JSON / JSONC / JSON5 parser with zero dependencies.
 * Handles `//` line comments, `/* ... *\/` block comments, trailing commas,
 * single-quoted strings, and unquoted identifier keys.
 */
export function parseJsonRelaxed(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) return null;
  try {
    return JSON.parse(rawText);
  } catch {
    // Fall through to relaxed JSONC/JSON5 normalization.
  }

  let out = "";
  let i = 0;
  const n = rawText.length;
  let inDouble = false;
  let inSingle = false;

  while (i < n) {
    const ch = rawText[i];
    const next = i + 1 < n ? rawText[i + 1] : "";

    if (inDouble) {
      out += ch;
      if (ch === "\\" && i + 1 < n) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i += 1;
      continue;
    }

    if (inSingle) {
      if (ch === "\\" && i + 1 < n) {
        out += next === "'" ? "'" : `\\${next}`;
        i += 2;
        continue;
      }
      if (ch === '"') {
        out += '\\"';
        i += 1;
        continue;
      }
      if (ch === "'") {
        out += '"';
        inSingle = false;
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += '"';
      i += 1;
      continue;
    }
    // Line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && rawText[i] !== "\n") i += 1;
      continue;
    }
    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(rawText[i] === "*" && rawText[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }

  // Remove trailing commas before } or ] (outside strings)
  let cleaned = "";
  let inStr = false;
  for (let j = 0; j < out.length; j += 1) {
    const ch = out[j];
    if (inStr) {
      cleaned += ch;
      if (ch === "\\" && j + 1 < out.length) {
        cleaned += out[j + 1];
        j += 1;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k += 1;
      if (out[k] === "}" || out[k] === "]") {
        continue;
      }
    }
    cleaned += ch;
  }

  // Quote unquoted object keys: `{ key:` or `, key:` (only outside strings)
  let quoted = "";
  inStr = false;
  for (let j = 0; j < cleaned.length; j += 1) {
    const ch = cleaned[j];
    if (inStr) {
      quoted += ch;
      if (ch === "\\" && j + 1 < cleaned.length) {
        quoted += cleaned[j + 1];
        j += 1;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      quoted += ch;
      continue;
    }
    if (ch === "{" || ch === ",") {
      quoted += ch;
      const rest = cleaned.slice(j + 1);
      const match = rest.match(/^(\s*)([A-Za-z_$][A-Za-z0-9_$-]*)(\s*):/);
      if (match) {
        quoted += `${match[1]}"${match[2]}"${match[3]}:`;
        j += match[0].length;
      }
      continue;
    }
    quoted += ch;
  }

  try {
    return JSON.parse(quoted);
  } catch {
    return null;
  }
}

function addFromProvidersMap(providersObj, source, add) {
  if (!providersObj || typeof providersObj !== "object" || Array.isArray(providersObj)) return;
  for (const [providerId, providerCfg] of Object.entries(providersObj)) {
    if (!providerCfg || typeof providerCfg !== "object") continue;
    if (providerCfg.disabled === true || providerCfg.enabled === false) continue;
    const models = providerCfg.models;
    if (Array.isArray(models)) {
      for (const item of models) {
        if (typeof item === "string") {
          add(providerId, item, { source });
        } else if (item && typeof item === "object") {
          if (item.disabled === true || item.enabled === false) continue;
          const modelId = item.id || item.modelID || item.model || item.name;
          if (typeof modelId === "string") {
            add(providerId, modelId, { label: item.name, source });
          }
        }
      }
    } else if (models && typeof models === "object") {
      for (const [modelKey, modelCfg] of Object.entries(models)) {
        if (modelCfg && typeof modelCfg === "object" && (modelCfg.disabled === true || modelCfg.enabled === false)) {
          continue;
        }
        const label = modelCfg && typeof modelCfg === "object" ? modelCfg.name : "";
        add(providerId, modelKey, { label, source });
      }
    }
  }
}

function addFromModelRef(ref, source, add, fallbackProvider = "") {
  if (!ref) return;
  if (typeof ref === "string") {
    add(fallbackProvider, ref, { source });
    return;
  }
  if (Array.isArray(ref)) {
    for (const item of ref) addFromModelRef(item, source, add, fallbackProvider);
    return;
  }
  if (typeof ref === "object") {
    if (typeof ref.primary === "string") add(fallbackProvider, ref.primary, { source });
    if (Array.isArray(ref.fallbacks)) {
      for (const fb of ref.fallbacks) {
        if (typeof fb === "string") add(fallbackProvider, fb, { source });
      }
    }
    if (typeof ref.provider === "string" && typeof ref.model === "string") {
      add(ref.provider, ref.model, { source });
    } else if (typeof ref.model === "string") {
      add(fallbackProvider, ref.model, { source });
    }
  }
}

/**
 * Extract `{provider}/{model_name}` entries from a parsed JSON/JS config object
 * supporting OpenClaw, OpenCode, DSH cordis patch objects, and generic configs.
 */
export function extractModelsFromObject(obj, source = "config") {
  const results = [];
  const add = (provider, model, meta = {}) => {
    const entry = normalizeHarnessModel(provider, model, meta);
    if (entry) results.push(entry);
  };

  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }

    // DSH cordis.patch.yml item: { id: "llm-pi-ai", config: { providers: ... } }
    if (typeof node.id === "string" && node.config && typeof node.config === "object") {
      if (node.id === "llm-pi-ai" && node.config.providers) {
        addFromProvidersMap(node.config.providers, source, add);
      } else if (node.id === "llm-deepseek" && Array.isArray(node.config.models)) {
        for (const m of node.config.models) {
          if (typeof m === "string") add("deepseek", m, { source });
          else if (m && typeof m === "object" && typeof m.id === "string") {
            add("deepseek", m.id, { label: m.name, source });
          }
        }
      } else if (node.id === "agent-default-model") {
        addFromModelRef(node.config, source, add);
      }
    }

    // DSH settings.yaml top-level namespaces
    if (node["llm-pi-ai"] && typeof node["llm-pi-ai"] === "object") {
      addFromProvidersMap(node["llm-pi-ai"].providers, source, add);
    }
    if (node["llm-deepseek"] && typeof node["llm-deepseek"] === "object" && Array.isArray(node["llm-deepseek"].models)) {
      for (const m of node["llm-deepseek"].models) {
        if (typeof m === "string") add("deepseek", m, { source });
        else if (m && typeof m === "object" && typeof m.id === "string") {
          add("deepseek", m.id, { label: m.name, source });
        }
      }
    }

    // OpenClaw: models.providers.<provider>.models
    if (node.models && typeof node.models === "object" && !Array.isArray(node.models)) {
      if (node.models.providers) {
        addFromProvidersMap(node.models.providers, source, add);
      }
    }

    // OpenClaw: agents.defaults.{model, models} & agents.entries.<id>.model
    if (node.agents && typeof node.agents === "object") {
      const defaults = node.agents.defaults;
      if (defaults && typeof defaults === "object") {
        addFromModelRef(defaults.model, source, add);
        if (defaults.models && typeof defaults.models === "object" && !Array.isArray(defaults.models)) {
          for (const [k, v] of Object.entries(defaults.models)) {
            if (k.includes("/")) {
              const alias = v && typeof v === "object" ? v.alias : "";
              add("", k, { label: alias, source });
            } else if (typeof v === "string" && v.includes("/")) {
              // e.g. models: { fast: "openai/gpt-5.2#low" }
              add("", v.split("#")[0], { label: k, source });
            }
          }
        }
      }
      if (node.agents.entries && typeof node.agents.entries === "object") {
        for (const agentCfg of Object.values(node.agents.entries)) {
          if (agentCfg && typeof agentCfg === "object") {
            addFromModelRef(agentCfg.model, source, add);
          }
        }
      }
    }

    // OpenCode / generic: providers.<provider>.models or provider.<provider>.models
    if (node.providers && typeof node.providers === "object") {
      addFromProvidersMap(node.providers, source, add);
    }
    if (node.provider && typeof node.provider === "object" && !Array.isArray(node.provider)) {
      addFromProvidersMap(node.provider, source, add);
    }

    // Top-level model / small_model (OpenCode)
    if (typeof node.model === "string" && node.model.includes("/")) {
      add("", node.model, { source });
    }
    if (typeof node.small_model === "string" && node.small_model.includes("/")) {
      add("", node.small_model, { source });
    }
  }

  visit(obj);
  return results;
}

function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * Lightweight zero-dependency extractor for DSH YAML configs
 * (`settings.yaml`, `cordis.patch.yml`, `cordis.yml`).
 * Handles both indented block YAML and inline JSON lines (`- {"id":"llm-pi-ai",...}`).
 */
export function extractModelsFromDshYaml(rawText, source = "dsh.yml") {
  if (typeof rawText !== "string" || !rawText.trim()) return [];
  const results = [];
  const add = (provider, model, meta = {}) => {
    const entry = normalizeHarnessModel(provider, model, meta);
    if (entry) results.push(entry);
  };

  const lines = rawText.split(/\r?\n/);

  // Track hierarchical YAML state by indentation level.
  let providersIndent = -1;
  let currentProvider = "";
  let providerIndent = -1;
  let modelsIndent = -1;
  let inDeepseekBlock = false;
  let deepseekIndent = -1;
  let pendingModelIdx = -1;
  let pendingModelIndent = -1;

  // Also track standalone provider + model pairs (e.g. agent-default-model).
  let blockProvider = "";
  let blockModel = "";
  let blockBaseIndent = -1;

  function flushBlockPair() {
    if (blockModel) {
      add(blockProvider, blockModel, { source });
    }
    blockProvider = "";
    blockModel = "";
    blockBaseIndent = -1;
  }

  for (const rawLine of lines) {
    const noComment = stripYamlComment(rawLine);
    const trimmed = noComment.trim();
    if (!trimmed) continue;

    // 1. Inline JSON object line (common in cordis.patch.yml)
    if (trimmed.startsWith("- {") || trimmed.startsWith("{")) {
      const jsonStr = trimmed.startsWith("- ") ? trimmed.slice(2).trim() : trimmed;
      const parsed = parseJsonRelaxed(jsonStr);
      if (parsed) {
        results.push(...extractModelsFromObject(parsed, source));
      }
      continue;
    }

    const indent = rawLine.length - rawLine.trimStart().length;

    // Reset scopes when indentation dedents.
    if (pendingModelIndent !== -1 && indent <= pendingModelIndent) {
      pendingModelIdx = -1;
      pendingModelIndent = -1;
    }
    if (modelsIndent !== -1 && indent <= modelsIndent) {
      modelsIndent = -1;
    }
    if (providerIndent !== -1 && indent <= providerIndent) {
      currentProvider = "";
      providerIndent = -1;
      modelsIndent = -1;
    }
    if (providersIndent !== -1 && indent <= providersIndent) {
      providersIndent = -1;
      currentProvider = "";
      providerIndent = -1;
      modelsIndent = -1;
    }
    if (inDeepseekBlock && indent <= deepseekIndent) {
      inDeepseekBlock = false;
      deepseekIndent = -1;
      modelsIndent = -1;
    }
    if (blockBaseIndent !== -1 && indent < blockBaseIndent) {
      flushBlockPair();
    }

    // Track `llm-deepseek:` top-level or patch block
    if (/^llm-deepseek\s*:\s*$/.test(trimmed) || /^-\s+id\s*:\s*['"]?llm-deepseek['"]?\s*$/.test(trimmed)) {
      inDeepseekBlock = true;
      deepseekIndent = indent;
      continue;
    }

    // Track `providers:` block
    if (/^providers\s*:\s*$/.test(trimmed)) {
      providersIndent = indent;
      currentProvider = "";
      providerIndent = -1;
      modelsIndent = -1;
      continue;
    }

    // Inside `providers:`, detect `<providerId>:`
    if (providersIndent !== -1 && indent > providersIndent && (providerIndent === -1 || indent === providerIndent)) {
      const m = trimmed.match(/^(['"]?)([A-Za-z0-9._-]+)\1\s*:\s*$/);
      if (m && m[2] !== "models" && m[2] !== "compat" && m[2] !== "headers" && m[2] !== "settings") {
        currentProvider = m[2];
        providerIndent = indent;
        modelsIndent = -1;
        continue;
      }
    }

    // Detect `models:` under a provider or under `llm-deepseek`
    if ((currentProvider || inDeepseekBlock) && /^models\s*:\s*(\[\s*\])?\s*$/.test(trimmed)) {
      if (trimmed.endsWith("[]")) {
        modelsIndent = -1;
      } else {
        modelsIndent = indent;
      }
      continue;
    }

    // Inside `models:`, parse `- id: <model>`, `- <model>`, or `name: <label>`
    if (modelsIndent !== -1 && indent > modelsIndent) {
      const activeProv = currentProvider || (inDeepseekBlock ? "deepseek" : "");
      const idMatch = trimmed.match(/^-\s+id\s*:\s*(.+)$/);
      if (idMatch) {
        const entry = normalizeHarnessModel(activeProv, idMatch[1], { source });
        if (entry) {
          results.push(entry);
          pendingModelIdx = results.length - 1;
          pendingModelIndent = indent;
        }
        continue;
      }
      const scalarItemMatch = trimmed.match(/^-\s+([^:]+)$/);
      if (scalarItemMatch) {
        add(activeProv, scalarItemMatch[1], { source });
        continue;
      }
      if (pendingModelIdx !== -1 && indent > pendingModelIndent) {
        const nameMatch = trimmed.match(/^name\s*:\s*(.+)$/);
        if (nameMatch) {
          const lbl = cleanScalar(nameMatch[1]);
          const prev = results[pendingModelIdx];
          if (prev && lbl && lbl !== prev.id && lbl !== prev.model) {
            prev.label = `${prev.id} (${lbl})`;
          }
        }
        continue;
      }
    }

    // Standalone `provider:` / `model:` pair (e.g. agent-default-model)
    const provMatch = trimmed.match(/^provider\s*:\s*(.+)$/);
    if (provMatch && providersIndent === -1) {
      blockProvider = cleanScalar(provMatch[1]);
      blockBaseIndent = blockBaseIndent === -1 ? indent : Math.min(blockBaseIndent, indent);
      continue;
    }
    const modMatch = trimmed.match(/^model\s*:\s*(.+)$/);
    if (modMatch && providersIndent === -1) {
      blockModel = cleanScalar(modMatch[1]);
      blockBaseIndent = blockBaseIndent === -1 ? indent : Math.min(blockBaseIndent, indent);
      if (blockProvider || blockModel.includes("/")) {
        flushBlockPair();
      }
    }
  }

  flushBlockPair();
  return results;
}

function readConfigFileSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    const st = statSync(filePath);
    if (!st.isFile() || st.size > MAX_CONFIG_BYTES) return null;
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function collectCandidatePaths({ harness = "auto", configPaths, cwd, homeDir, env }) {
  const candidates = [];
  const push = (p, label) => {
    if (!p || typeof p !== "string") return;
    const abs = resolve(p);
    if (!candidates.some((c) => c.path === abs)) {
      candidates.push({ path: abs, label: label || basename(abs) });
    }
  };

  if (Array.isArray(configPaths)) {
    for (const p of configPaths) push(p, basename(String(p)));
  }

  if (env && typeof env.AGENT_BOOSTER_HARNESS_CONFIG === "string" && env.AGENT_BOOSTER_HARNESS_CONFIG.trim()) {
    for (const p of env.AGENT_BOOSTER_HARNESS_CONFIG.split(",").map((s) => s.trim()).filter(Boolean)) {
      push(p, basename(p));
    }
  }

  const wantOpenClaw = harness === "auto" || harness === "openclaw";
  const wantDsh = harness === "auto" || harness === "dsh";
  const wantOpenCode = harness === "auto" || harness === "opencode";

  if (wantOpenClaw) {
    if (env && env.OPENCLAW_CONFIG_PATH) {
      push(env.OPENCLAW_CONFIG_PATH, basename(env.OPENCLAW_CONFIG_PATH));
    }
    const ocStateDir = (env && env.OPENCLAW_STATE_DIR) || join(homeDir, ".openclaw");
    push(join(ocStateDir, "openclaw.json"), "openclaw.json");
    push(join(cwd, "openclaw.json"), "openclaw.json");
    const agentsDir = join(ocStateDir, "agents");
    try {
      if (existsSync(agentsDir)) {
        for (const agentName of readdirSync(agentsDir).sort()) {
          push(join(agentsDir, agentName, "agent", "models.json"), `agents/${agentName}/models.json`);
        }
      }
    } catch {
      // Ignore unreadable agents directory.
    }
  }

  if (wantDsh) {
    const dshHome = (env && env.DSH_HOME) || join(homeDir, ".dsh");
    push(join(dshHome, "settings.yaml"), "dsh/settings.yaml");
    push(join(dshHome, "settings.yml"), "dsh/settings.yml");
    push(join(dshHome, "cordis.patch.yml"), "dsh/cordis.patch.yml");
    push(join(dshHome, "cordis.patch.yaml"), "dsh/cordis.patch.yaml");
    const profilesDir = join(dshHome, "profiles");
    try {
      if (existsSync(profilesDir)) {
        for (const prof of readdirSync(profilesDir).sort()) {
          push(join(profilesDir, prof, "cordis.patch.yml"), `dsh/profiles/${prof}/cordis.patch.yml`);
          push(join(profilesDir, prof, "cordis.patch.yaml"), `dsh/profiles/${prof}/cordis.patch.yaml`);
        }
      }
    } catch {
      // Ignore unreadable profiles directory.
    }
    push(join(cwd, "cordis.yml"), "cordis.yml");
    push(join(cwd, "cordis.patch.yml"), "cordis.patch.yml");
  }

  if (wantOpenCode) {
    if (env && env.OPENCODE_CONFIG) {
      push(env.OPENCODE_CONFIG, basename(env.OPENCODE_CONFIG));
    }
    push(join(cwd, "opencode.jsonc"), "opencode.jsonc");
    push(join(cwd, "opencode.json"), "opencode.json");
    push(join(homeDir, ".config", "opencode", "opencode.jsonc"), "opencode.jsonc");
    push(join(homeDir, ".config", "opencode", "opencode.json"), "opencode.json");
  }

  return candidates;
}

/**
 * Discover models configured in the harness's configuration files and/or
 * in-memory host config. Returns deduplicated `{provider}/{model_name}` entries.
 */
export function discoverHarnessModels(options = {}) {
  const harness = options.harness || "auto";
  const cwd = options.cwd || process.cwd();
  const homeDir = options.homeDir || homedir();
  const env = options.env || process.env;
  const dedup = new Map();
  const matchedSources = [];

  const register = (entries, sourceLabel) => {
    let added = false;
    for (const item of entries) {
      if (!item || !item.id) continue;
      if (!dedup.has(item.id)) {
        dedup.set(item.id, item);
        added = true;
      }
    }
    if (added && sourceLabel && !matchedSources.includes(sourceLabel)) {
      matchedSources.push(sourceLabel);
    }
  };

  if (options.hostConfig && typeof options.hostConfig === "object") {
    register(extractModelsFromObject(options.hostConfig, "host-config"), "host-config");
  }

  const candidates = collectCandidatePaths({
    harness,
    configPaths: options.configPaths,
    cwd,
    homeDir,
    env,
  });

  for (const cand of candidates) {
    const raw = readConfigFileSafe(cand.path);
    if (!raw) continue;
    const lower = cand.path.toLowerCase();
    if (lower.endsWith(".yaml") || lower.endsWith(".yml")) {
      register(extractModelsFromDshYaml(raw, cand.label), cand.label);
    } else {
      const parsed = parseJsonRelaxed(raw);
      if (parsed) {
        register(extractModelsFromObject(parsed, cand.label), cand.label);
      }
    }
  }

  const models = Array.from(dedup.values()).sort((a, b) => a.id.localeCompare(b.id));
  return {
    models,
    sources: matchedSources,
  };
}
