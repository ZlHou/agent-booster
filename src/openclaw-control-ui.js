/**
 * OpenClaw Control UI native plugin entry for Agent Booster (v1.5.7).
 *
 * - Unified 3 modes: approval / supervision / progression (advisor merged into progression).
 * - Management page + persistent floating launcher icon & slide-over session review drawer.
 * - Pure vanilla DOM with zero runtime dependencies; all dynamic text uses textContent.
 */

const PLUGIN_ID = "agent-booster-review";
const PAGE_ID = "agent-booster";
const VALID_MODES = ["approval", "supervision", "progression"];
const MODE_LABELS = {
  approval: "approval（单次审批）",
  supervision: "supervision（只否决监督）",
  progression: "progression（持续评审 + 自主推进）",
};
const VALID_ENFORCEMENTS = ["enforce", "audit"];
const LAYERS = ["system", "project", "session", "conversation"];
const DEFAULT_MODEL_OPTION = { id: "", label: "跟随宿主默认模型" };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function getRpcClient(hostOrCtx) {
  const host = hostOrCtx && hostOrCtx.host ? hostOrCtx.host : hostOrCtx;
  if (host && typeof host.request === "function") return host;
  return null;
}

function canWrite(hostOrCtx) {
  const host = hostOrCtx && hostOrCtx.host ? hostOrCtx.host : hostOrCtx;
  if (!host || !host.connection) return true;
  if (typeof host.connection.canWrite === "boolean") return host.connection.canWrite;
  return true;
}

function notify(hostOrCtx, message, severity = "info") {
  const host = hostOrCtx && hostOrCtx.host ? hostOrCtx.host : hostOrCtx;
  if (host && host.ui && typeof host.ui.showToast === "function") {
    host.ui.showToast({ message, severity, placement: "action" });
  }
}

function detectActiveSessionKey(hostOrCtx) {
  const host = hostOrCtx && hostOrCtx.host ? hostOrCtx.host : hostOrCtx;
  if (host && host.session && typeof host.session.key === "string" && host.session.key.trim()) {
    return host.session.key.trim();
  }
  if (host && host.session && typeof host.session.id === "string" && host.session.id.trim()) {
    return host.session.id.trim();
  }
  if (typeof window !== "undefined" && window.location) {
    try {
      const qs = new URLSearchParams(window.location.search || "");
      const candidate = qs.get("sessionKey") || qs.get("session") || qs.get("sessionId");
      if (candidate && candidate.trim()) return candidate.trim();
    } catch {
      // Ignore malformed URLs.
    }
  }
  return "";
}

function copyTextSafe(text) {
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
  }
  return Promise.resolve(false);
}

function renderPolicyToggles(container, cfg, writable, busy, onToggle) {
  const row = el("div", "ab-oc-toggle-row");
  for (const [key, label] of [
    ["autoDrive", "自动回复驱动（autoDrive）"],
    ["injectInfo", "注入 info 级提示（injectInfo）"],
  ]) {
    const wrap = el("label", "ab-oc-toggle");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = Boolean(cfg[key]);
    input.disabled = busy || !writable;
    input.setAttribute("data-ab-write", "1");
    input.onchange = () => onToggle(key, input.checked);
    wrap.append(input, el("span", "", label));
    row.append(wrap);
  }
  container.append(row);
}

function mountManagementPage(container, context) {
  let currentContext = context;
  let disposed = false;
  let snapshot = null;
  let chainResult = null;
  let selectedSession = detectActiveSessionKey(context);
  let lastNudge = null;
  let busy = false;
  let statusMessage = "";
  let statusTone = "info";

  const root = el("section", "ab-oc-root");
  root.setAttribute("data-plugin-id", PLUGIN_ID);
  container.append(root);

  const header = el("header", "ab-oc-header");
  const titleWrap = el("div", "ab-oc-title-wrap");
  titleWrap.append(el("h1", "ab-oc-title", "Agent Booster"));
  titleWrap.append(
    el(
      "p",
      "ab-oc-subtitle",
      "只读、失败关闭的多轮安全评审与自主推进管理台（progression 已合并原 advisor 持续评审模式）",
    ),
  );
  const actionsWrap = el("div", "ab-oc-header-actions");
  const nudgeBtn = el("button", "ab-oc-btn ab-oc-btn-primary", "立即推进");
  nudgeBtn.type = "button";
  const refreshBtn = el("button", "ab-oc-btn", "刷新");
  refreshBtn.type = "button";
  const verifyBtn = el("button", "ab-oc-btn", "校验审计链");
  verifyBtn.type = "button";
  const killBtn = el("button", "ab-oc-btn ab-oc-btn-danger", "急停开关");
  killBtn.type = "button";
  actionsWrap.append(nudgeBtn, refreshBtn, verifyBtn, killBtn);
  header.append(titleWrap, actionsWrap);

  const banner = el("div", "ab-oc-banner");
  banner.setAttribute("role", "status");
  banner.setAttribute("aria-live", "polite");

  const statsGrid = el("div", "ab-oc-stats");
  const controlsCard = el("section", "ab-oc-card");
  const constraintsCard = el("section", "ab-oc-card");
  const queueCard = el("section", "ab-oc-card");
  const auditCard = el("section", "ab-oc-card");

  root.append(header, banner, statsGrid, controlsCard, constraintsCard, queueCard, auditCard);

  function isAlive() {
    return !disposed && !(currentContext && currentContext.signal && currentContext.signal.aborted);
  }

  function setStatus(message, tone = "info") {
    statusMessage = message;
    statusTone = tone;
    banner.textContent = message;
    banner.className = `ab-oc-banner ab-oc-banner-${tone}`;
    banner.hidden = !message;
  }

  async function callRpc(method, params = {}) {
    const client = getRpcClient(currentContext);
    if (!client) {
      throw new Error("OpenClaw Gateway RPC 客户端不可用，请确认已连接到 Gateway。");
    }
    return client.request(method, params);
  }

  async function runAction(label, fn) {
    if (busy || !isAlive()) return;
    busy = true;
    renderBusy();
    try {
      await fn();
      if (isAlive()) {
        setStatus(`${label}完成`, "ok");
        notify(currentContext, `${label}完成`, "info");
      }
    } catch (err) {
      if (isAlive()) {
        const msg = `${label}失败：${err && err.message ? err.message : String(err)}`;
        setStatus(msg, "error");
        notify(currentContext, msg, "error");
      }
    } finally {
      busy = false;
      if (isAlive()) renderBusy();
    }
  }

  function renderBusy() {
    const writable = canWrite(currentContext);
    refreshBtn.disabled = busy;
    verifyBtn.disabled = busy;
    nudgeBtn.disabled = busy || !writable || !snapshot;
    killBtn.disabled = busy || !writable || !snapshot;
    root.querySelectorAll("button[data-ab-write='1'], select[data-ab-write='1'], input[data-ab-write='1']").forEach((node) => {
      node.disabled = busy || !writable;
    });
  }

  function renderStats() {
    statsGrid.textContent = "";
    const cfg = (snapshot && snapshot.config) || {};
    const audit = (snapshot && snapshot.audit) || {};
    const queueItems = (snapshot && snapshot.queue && snapshot.queue.items) || [];
    const pendingCount = queueItems.filter((item) => item.status === "pending").length;
    const decisions = (audit.counts && audit.counts.decisions) || { allow: 0, deny: 0 };

    const items = [
      ["运行模式", cfg.disabled ? "已急停 (disabled)" : cfg.mode || "-"],
      ["自动驱动", cfg.autoDrive === false ? "关闭" : "开启"],
      ["待人工裁决", String(pendingCount)],
      ["审计记录", `${audit.filteredTotal ?? audit.total ?? 0}/${audit.total || 0}（允许 ${decisions.allow || 0} / 拦截 ${decisions.deny || 0}）`],
      [
        "审计链状态",
        chainResult
          ? chainResult.valid
            ? `完整 (${chainResult.verified}/${chainResult.total})`
            : `异常 (${(chainResult.tampered || []).length} 处)`
          : "未校验",
      ],
    ];
    for (const [label, value] of items) {
      const tile = el("div", "ab-oc-stat");
      tile.append(el("span", "ab-oc-stat-label", label));
      tile.append(el("strong", "ab-oc-stat-value", value));
      statsGrid.append(tile);
    }
  }

  function renderControls() {
    controlsCard.textContent = "";
    controlsCard.append(el("h2", "ab-oc-card-title", "模式、会话与执行策略"));
    const cfg = (snapshot && snapshot.config) || {};
    const writable = canWrite(currentContext);
    const row = el("div", "ab-oc-controls-row");

    const modeGroup = el("label", "ab-oc-field");
    modeGroup.append(el("span", "ab-oc-field-label", "运行模式"));
    const modeSelect = el("select", "ab-oc-select");
    modeSelect.setAttribute("data-ab-write", "1");
    modeSelect.disabled = busy || !writable;
    for (const mode of VALID_MODES) {
      const opt = el("option", "", MODE_LABELS[mode] || mode);
      opt.value = mode;
      if (cfg.mode === mode) opt.selected = true;
      modeSelect.append(opt);
    }
    modeSelect.onchange = () => {
      const next = modeSelect.value;
      runAction(`切换模式为 ${next}`, async () => {
        await callRpc("agent-booster.mode.set", { mode: next });
        await loadSnapshot();
      });
    };
    modeGroup.append(modeSelect);

    const enfGroup = el("label", "ab-oc-field");
    enfGroup.append(el("span", "ab-oc-field-label", "执行模式"));
    const enfSelect = el("select", "ab-oc-select");
    enfSelect.setAttribute("data-ab-write", "1");
    enfSelect.disabled = busy || !writable;
    for (const enf of VALID_ENFORCEMENTS) {
      const opt = el("option", "", enf === "enforce" ? "enforce（拦截高危）" : "audit（仅记录）");
      opt.value = enf;
      if (cfg.enforcement === enf) opt.selected = true;
      enfSelect.append(opt);
    }
    enfSelect.onchange = () => {
      const next = enfSelect.value;
      runAction(`切换执行模式为 ${next}`, async () => {
        await callRpc("agent-booster.enforcement.set", { enforcement: next });
        await loadSnapshot();
      });
    };
    enfGroup.append(enfSelect);

    const sessionGroup = el("label", "ab-oc-field");
    sessionGroup.append(el("span", "ab-oc-field-label", "会话筛选"));
    const sessionSelect = el("select", "ab-oc-select");
    const allOpt = el("option", "", "全部会话");
    allOpt.value = "";
    if (!selectedSession) allOpt.selected = true;
    sessionSelect.append(allOpt);
    const sessions = (snapshot && snapshot.sessions) || [];
    for (const key of sessions) {
      const opt = el("option", "", key);
      opt.value = key;
      if (selectedSession === key) opt.selected = true;
      sessionSelect.append(opt);
    }
    sessionSelect.onchange = () => {
      selectedSession = sessionSelect.value;
      runAction("筛选会话记录", loadSnapshot);
    };
    sessionGroup.append(sessionSelect);

    row.append(modeGroup, enfGroup, sessionGroup);
    controlsCard.append(row);

    renderPolicyToggles(controlsCard, cfg, writable, busy, (key, checked) => {
      runAction(`更新 ${key}`, async () => {
        await callRpc("agent-booster.policy.set", { [key]: checked });
        await loadSnapshot();
      });
    });

    if (lastNudge && lastNudge.message) {
      const box = el("div", "ab-oc-nudge-box");
      box.append(el("strong", "", lastNudge.sent ? "已自动注入推进指令" : `已生成推进指令（${lastNudge.reason}）`));
      box.append(el("p", "ab-oc-muted", lastNudge.message));
      const copyBtn = el("button", "ab-oc-btn", "复制指令");
      copyBtn.type = "button";
      copyBtn.onclick = () => copyTextSafe(lastNudge.message);
      box.append(copyBtn);
      controlsCard.append(box);
    }

    killBtn.textContent = cfg.disabled ? "恢复运行" : "启用急停";
    killBtn.className = cfg.disabled ? "ab-oc-btn ab-oc-btn-primary" : "ab-oc-btn ab-oc-btn-danger";
  }

  function renderConstraints() {
    constraintsCard.textContent = "";
    constraintsCard.append(el("h2", "ab-oc-card-title", "四层约束规则（每行一条）"));
    const layers = (snapshot && snapshot.constraints && snapshot.constraints.layers) || {};
    const writable = canWrite(currentContext);
    const grid = el("div", "ab-oc-constraints-grid");
    const editors = {};

    const labels = {
      system: "System（系统）",
      project: "Project（项目）",
      session: "Session（会话）",
      conversation: "Conversation（对话）",
    };

    for (const layer of LAYERS) {
      const field = el("label", "ab-oc-field");
      field.append(el("span", "ab-oc-field-label", labels[layer] || layer));
      const textarea = el("textarea", "ab-oc-textarea");
      textarea.rows = 4;
      textarea.value = Array.isArray(layers[layer]) ? layers[layer].join("\n") : "";
      textarea.disabled = !writable;
      editors[layer] = textarea;
      field.append(textarea);
      grid.append(field);
    }

    const saveBtn = el("button", "ab-oc-btn ab-oc-btn-primary", "保存约束规则");
    saveBtn.type = "button";
    saveBtn.setAttribute("data-ab-write", "1");
    saveBtn.disabled = busy || !writable;
    saveBtn.onclick = () => {
      const payload = {};
      for (const layer of LAYERS) {
        payload[layer] = editors[layer].value
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
      }
      runAction("保存四层约束", async () => {
        await callRpc("agent-booster.constraints.save", { layers: payload });
        await loadSnapshot();
      });
    };

    constraintsCard.append(grid, saveBtn);
  }

  function renderQueue() {
    queueCard.textContent = "";
    queueCard.append(el("h2", "ab-oc-card-title", "延迟人工裁决队列"));
    const items = (snapshot && snapshot.queue && snapshot.queue.items) || [];
    if (items.length === 0) {
      queueCard.append(el("p", "ab-oc-empty", "当前没有待处理的人工裁决项。"));
      return;
    }
    const list = el("div", "ab-oc-list");
    const writable = canWrite(currentContext);
    for (const item of items) {
      const row = el("article", "ab-oc-list-item");
      const meta = el("div", "ab-oc-list-meta");
      meta.append(el("strong", "", item.question || item.id));
      meta.append(el("span", "ab-oc-badge", `${item.status} · ${item.riskLevel || "medium"}${item.sessionKey ? ` · ${item.sessionKey}` : ""}`));
      row.append(meta);
      if (item.blocks) row.append(el("p", "ab-oc-muted", `阻塞：${item.blocks}`));
      if (item.status === "pending") {
        const btns = el("div", "ab-oc-btn-row");
        for (const [status, label] of [
          ["approved", "批准"],
          ["rejected", "拒绝"],
          ["waived", "豁免"],
        ]) {
          const btn = el("button", "ab-oc-btn", label);
          btn.type = "button";
          btn.setAttribute("data-ab-write", "1");
          btn.disabled = busy || !writable;
          btn.onclick = () => {
            runAction(`裁决 ${item.id} 为 ${status}`, async () => {
              await callRpc("agent-booster.queue.resolve", {
                id: item.id,
                status,
                reason: `Resolved via OpenClaw Control UI (${status})`,
              });
              await loadSnapshot();
            });
          };
          btns.append(btn);
        }
        row.append(btns);
      }
      list.append(row);
    }
    queueCard.append(list);
  }

  function renderAudit() {
    auditCard.textContent = "";
    auditCard.append(el("h2", "ab-oc-card-title", "最近审计日志（SHA-256 哈希链，已脱敏）"));
    const entries = (snapshot && snapshot.audit && snapshot.audit.entries) || [];
    if (entries.length === 0) {
      auditCard.append(el("p", "ab-oc-empty", "暂无审计记录。"));
      return;
    }
    const list = el("div", "ab-oc-list");
    for (const rec of entries.slice(0, 30)) {
      const row = el("article", "ab-oc-list-item");
      const meta = el("div", "ab-oc-list-meta");
      const sev = rec.severity ? ` · ${rec.severity}` : "";
      const sess = rec.sessionKey ? ` · ${rec.sessionKey}` : "";
      meta.append(el("strong", "", `${rec.decision || "-"} / ${rec.action || "-"}${sev}`));
      meta.append(el("span", "ab-oc-badge", `${rec.timestamp || ""}${sess}`));
      row.append(meta);
      const summary = rec.advisorSummary || rec.guardianSummary || rec.toolName || "";
      if (summary) row.append(el("p", "ab-oc-muted", summary));
      list.append(row);
    }
    auditCard.append(list);
  }

  function renderAll() {
    if (!isAlive()) return;
    if (!statusMessage) banner.hidden = true;
    renderStats();
    renderControls();
    renderConstraints();
    renderQueue();
    renderAudit();
    renderBusy();
  }

  async function loadSnapshot() {
    const data = await callRpc("agent-booster.snapshot", {
      sessionKey: selectedSession || undefined,
      limit: 50,
    });
    if (!isAlive()) return;
    snapshot = data;
    renderAll();
  }

  refreshBtn.onclick = () => runAction("刷新状态", loadSnapshot);
  nudgeBtn.onclick = () =>
    runAction("触发自动推进", async () => {
      lastNudge = await callRpc("agent-booster.session.nudge", {
        sessionKey: selectedSession || undefined,
      });
      await loadSnapshot();
    });
  verifyBtn.onclick = () =>
    runAction("校验审计链", async () => {
      chainResult = await callRpc("agent-booster.audit.verify", {});
      renderAll();
    });
  killBtn.onclick = () => {
    const nextDisabled = !(snapshot && snapshot.config && snapshot.config.disabled);
    runAction(nextDisabled ? "启用急停" : "恢复运行", async () => {
      await callRpc("agent-booster.kill-switch.set", { disabled: nextDisabled });
      await loadSnapshot();
    });
  };

  setStatus("正在加载 Agent Booster 状态…", "info");
  loadSnapshot()
    .then(() => {
      if (isAlive()) setStatus("", "info");
    })
    .catch((err) => {
      if (isAlive()) {
        setStatus(`无法读取状态：${err && err.message ? err.message : String(err)}`, "error");
        renderAll();
      }
    });

  return {
    update(nextContext) {
      currentContext = nextContext;
      renderBusy();
    },
    dispose() {
      disposed = true;
      root.remove();
    },
  };
}

/**
 * Floating bottom-right launcher button + slide-over session review drawer.
 * Displays review records scoped to the active session and triggers auto-reply nudges.
 */
function createShieldIconSvg() {
  if (typeof document === "undefined" || typeof document.createElementNS !== "function") {
    return null;
  }
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "22");
  svg.setAttribute("height", "22");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  const shield = document.createElementNS(NS, "path");
  shield.setAttribute("d", "M12 2.5L4.5 5.8v5.9c0 4.8 3.2 9.1 7.5 10.3 4.3-1.2 7.5-5.5 7.5-10.3V5.8L12 2.5z");
  shield.setAttribute("stroke", "currentColor");
  shield.setAttribute("stroke-width", "1.9");
  shield.setAttribute("stroke-linejoin", "round");
  const bolt = document.createElementNS(NS, "path");
  bolt.setAttribute("d", "M12.9 7.2L8.9 13h3.2l-1 4.1 4-5.8h-3.2l1-4.1z");
  bolt.setAttribute("fill", "currentColor");
  svg.append(shield, bolt);
  return svg;
}

const STRATEGY_LABELS = {
  select_best: "择优引导",
  explore_all: "多路线逐条尝试",
  explore_remaining: "补全剩余路线实测",
  converge_best: "实测收敛最优路线",
  fix_error: "排障修复",
  execute_plan: "落地执行",
  custom: "自定义指令",
  continue: "持续推进",
};

function appendGroupedModelOptions(selectEl, discoveredModels, currentModel) {
  const defaultOpt = el("option", "", "跟随宿主默认模型");
  defaultOpt.value = "";
  if (!currentModel) defaultOpt.selected = true;
  selectEl.append(defaultOpt);

  const byProvider = new Map();
  const knownIds = new Set([""]);
  for (const m of discoveredModels) {
    if (!m || !m.id) continue;
    knownIds.add(m.id);
    const prov = m.provider || (m.id.includes("/") ? m.id.split("/")[0] : "default");
    if (!byProvider.has(prov)) byProvider.set(prov, []);
    byProvider.get(prov).push(m);
  }

  for (const [prov, list] of byProvider.entries()) {
    const group = el("optgroup", "");
    group.label = prov;
    for (const m of list) {
      const opt = el("option", "", m.label || m.id);
      opt.value = m.id;
      if (currentModel === m.id) opt.selected = true;
      group.append(opt);
    }
    selectEl.append(group);
  }

  if (discoveredModels.length === 0) {
    const emptyOpt = el("option", "", "（未在宿主配置中检测到已配置模型）");
    emptyOpt.value = "";
    emptyOpt.disabled = true;
    selectEl.append(emptyOpt);
  }
  if (currentModel && !knownIds.has(currentModel)) {
    const customOpt = el("option", "", `当前已配置：${currentModel}`);
    customOpt.value = currentModel;
    customOpt.selected = true;
    selectEl.append(customOpt);
  }
}

function decisionBadgeClass(decision) {
  const v = String(decision || "").toLowerCase();
  if (v === "allow" || v === "approve" || v === "pass") return "ab-oc-badge ab-oc-badge-allow";
  if (v === "deny" || v === "block" || v === "reject" || v === "critical") return "ab-oc-badge ab-oc-badge-deny";
  if (v === "warn" || v === "warning" || v === "defer" || v === "ask" || v === "high") return "ab-oc-badge ab-oc-badge-warn";
  if (v === "info" || v === "audit") return "ab-oc-badge ab-oc-badge-info";
  return "ab-oc-badge";
}

function mountFloatingDrawer(host) {
  if (typeof document === "undefined" || !document.body) return () => {};
  let disposed = false;
  let open = false;
  let minimized = false;
  let busy = false;
  let snapshot = null;
  let lastNudge = null;
  let liveMessage = "";
  let liveTimer = null;
  let pollTimer = null;
  let activeTab = "reviews";
  let decisionFilter = "all";
  let searchQuery = "";
  let expandedAuditKey = "";
  let nudgeInputVal = "";
  let advisorQ = "";
  let lastAdvisorAns = null;
  let activeSession = detectActiveSessionKey(host);

  try {
    if (typeof window !== "undefined" && window.localStorage) {
      minimized = window.localStorage.getItem("ab-oc-fab-minimized") === "1";
    }
  } catch {
    minimized = false;
  }

  const existingFab = document.querySelector(".ab-oc-fab-root");
  if (existingFab) existingFab.remove();

  const wrapper = el("div", "ab-oc-fab-root");
  wrapper.setAttribute("data-plugin-id", PLUGIN_ID);
  wrapper.setAttribute("data-anchor-x", "right");
  wrapper.setAttribute("data-anchor-y", "bottom");

  const fabGroup = el("div", "ab-oc-fab-group");
  const minimizeBtn = el("button", "ab-oc-fab-minimize", "›");
  minimizeBtn.type = "button";
  minimizeBtn.title = "收起悬浮按钮到侧边";
  minimizeBtn.setAttribute("aria-label", "收起悬浮按钮到侧边");

  const fab = el("button", "ab-oc-fab");
  fab.type = "button";
  fab.title = "Agent Booster 会话评审（拖动调整位置，双击复位，Shift+方向键微调）";
  fab.setAttribute("aria-label", "打开 Agent Booster 会话评审面板");
  fab.setAttribute("aria-haspopup", "dialog");
  fab.setAttribute("aria-expanded", "false");
  fab.setAttribute("aria-controls", "ab-oc-drawer");
  const svgIcon = createShieldIconSvg();
  if (svgIcon) fab.append(svgIcon);
  else fab.textContent = "AB";

  const statusDot = el("span", "ab-oc-fab-status-dot");
  statusDot.setAttribute("aria-hidden", "true");
  statusDot.setAttribute("data-state", "active");
  fab.append(statusDot);

  const badge = el("span", "ab-oc-fab-badge");
  badge.hidden = true;
  badge.style.display = "none";
  badge.setAttribute("aria-hidden", "true");
  fab.append(badge);
  fabGroup.append(minimizeBtn, fab);

  const restoreTab = el("button", "ab-oc-fab-tab", "AB");
  restoreTab.type = "button";
  restoreTab.title = "展开 Agent Booster 悬浮按钮";
  restoreTab.setAttribute("aria-label", "展开 Agent Booster 悬浮按钮");

  const drawer = el("aside", "ab-oc-drawer");
  drawer.id = "ab-oc-drawer";
  drawer.hidden = true;
  drawer.style.display = "none";
  drawer.setAttribute("role", "dialog");
  drawer.setAttribute("aria-modal", "false");
  drawer.setAttribute("aria-labelledby", "ab-oc-drawer-title");

  const drawerHeader = el("div", "ab-oc-drawer-header");
  const headingWrap = el("div", "ab-oc-drawer-heading");
  const titleEl = el("h2", "ab-oc-drawer-title", "Agent Booster 评审");
  titleEl.id = "ab-oc-drawer-title";
  headingWrap.append(titleEl);
  const modePill = el("span", "ab-oc-badge ab-oc-badge-info", "progression");
  headingWrap.append(modePill);
  const headerBtns = el("div", "ab-oc-btn-row");
  const resetPosBtn = el("button", "ab-oc-btn ab-oc-btn-ghost", "⌖");
  resetPosBtn.type = "button";
  resetPosBtn.title = "重置面板与图标位置";
  resetPosBtn.setAttribute("aria-label", "重置面板与图标位置");
  const closeBtn = el("button", "ab-oc-btn ab-oc-btn-ghost ab-oc-close-btn", "收起");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "关闭评审面板");
  headerBtns.append(resetPosBtn, closeBtn);
  drawerHeader.append(headingWrap, headerBtns);

  const tabBar = el("div", "ab-oc-drawer-tabs");
  tabBar.setAttribute("role", "tablist");

  const liveBar = el("div", "ab-oc-live-status");
  liveBar.setAttribute("role", "status");
  liveBar.setAttribute("aria-live", "polite");
  liveBar.hidden = true;

  const drawerBody = el("div", "ab-oc-drawer-body");
  drawer.append(drawerHeader, tabBar, drawerBody);
  wrapper.append(drawer, fabGroup, restoreTab);
  document.body.append(wrapper);

  function announce(msg) {
    liveMessage = String(msg || "");
    if (liveTimer) clearTimeout(liveTimer);
    if (!liveMessage) {
      liveBar.hidden = true;
      liveBar.textContent = "";
      return;
    }
    liveBar.textContent = liveMessage;
    liveBar.hidden = false;
    liveTimer = setTimeout(() => {
      if (disposed) return;
      liveMessage = "";
      liveBar.hidden = true;
      liveBar.textContent = "";
    }, 2600);
  }

  function updateAnchorAttrs() {
    const vw = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight || 720 : 720;
    const rect = fabGroup.getBoundingClientRect ? fabGroup.getBoundingClientRect() : null;
    if (!rect || (!rect.left && !rect.top && !rect.right && !rect.bottom)) return;
    const cx = rect.left + (rect.width || 0) / 2;
    const cy = rect.top + (rect.height || 0) / 2;
    wrapper.setAttribute("data-anchor-x", cx < vw / 2 ? "left" : "right");
    wrapper.setAttribute("data-anchor-y", cy < vh / 2 ? "top" : "bottom");
  }

  function syncVisibility(restoreFocus = false) {
    if (minimized) open = false;
    drawer.hidden = !open;
    drawer.style.display = open ? "flex" : "none";
    fab.setAttribute("aria-expanded", open ? "true" : "false");
    fabGroup.hidden = minimized;
    fabGroup.style.display = minimized ? "none" : "inline-flex";
    restoreTab.hidden = !minimized;
    restoreTab.style.display = minimized ? "block" : "none";
    if (open) {
      updateAnchorAttrs();
      positionDrawerSafely();
    }
    if (restoreFocus) {
      const target = minimized ? restoreTab : fab;
      if (target && typeof target.focus === "function") target.focus();
    }
  }

  function setMinimized(next) {
    minimized = Boolean(next);
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem("ab-oc-fab-minimized", minimized ? "1" : "0");
      }
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    syncVisibility(true);
  }

  function updateBadge() {
    const cfg = (snapshot && snapshot.config) || {};
    const queueItems = (snapshot && snapshot.queue && snapshot.queue.items) || [];
    const pending = queueItems.filter((item) => item.status === "pending").length;
    modePill.textContent = cfg.mode || "progression";
    if (cfg.disabled) {
      statusDot.setAttribute("data-state", "paused");
      badge.textContent = "!";
      badge.hidden = false;
      badge.style.display = "inline-block";
    } else if (pending > 0) {
      statusDot.setAttribute("data-state", cfg.enforcement === "audit" ? "audit" : "active");
      badge.textContent = String(pending);
      badge.hidden = false;
      badge.style.display = "inline-block";
    } else {
      statusDot.setAttribute("data-state", cfg.enforcement === "audit" ? "audit" : "active");
      badge.hidden = true;
      badge.style.display = "none";
    }
  }

  async function refresh() {
    const client = getRpcClient(host);
    if (!client || disposed) return;
    const detected = detectActiveSessionKey(host);
    if (!activeSession && detected) activeSession = detected;
    try {
      snapshot = await client.request("agent-booster.snapshot", {
        sessionKey: activeSession || undefined,
        limit: 30,
      });
      if (!disposed) {
        updateBadge();
        renderDrawer();
      }
    } catch (err) {
      if (!disposed) {
        drawerBody.textContent = "";
        drawerBody.append(el("p", "ab-oc-empty", `加载失败：${err && err.message ? err.message : String(err)}`));
      }
    }
  }

  function renderTabs(pendingCount) {
    tabBar.textContent = "";
    const tabs = [
      ["reviews", "评审"],
      ["queue", "裁决与约束"],
      ["settings", "策略"],
    ];
    for (const [id, label] of tabs) {
      const btn = el("button", "ab-oc-tab-btn");
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", activeTab === id ? "true" : "false");
      btn.append(el("span", "", label));
      if (id === "queue" && pendingCount > 0) {
        btn.append(el("span", "ab-oc-tab-count", String(pendingCount)));
      }
      btn.onclick = () => {
        activeTab = id;
        renderDrawer();
      };
      tabBar.append(btn);
    }
  }

  function renderDrawer() {
    const cfg = (snapshot && snapshot.config) || {};
    const writable = canWrite(host);
    const pendingItems = ((snapshot && snapshot.queue && snapshot.queue.items) || []).filter(
      (item) => item.status === "pending",
    );
    renderTabs(pendingItems.length);
    drawerBody.textContent = "";
    drawerBody.append(liveBar);

    if (activeTab === "reviews") {
      // 1. Round progress + adaptive nudge card
      const rp = (snapshot && snapshot.roundProgress) || { current: 0, maxRounds: cfg.maxRounds || 8 };
      const nudgeCard = el("div", "ab-oc-drawer-section");
      const progWrap = el("div", "ab-oc-progress-wrap");
      const progMeta = el("div", "ab-oc-list-meta");
      progMeta.append(el("strong", "", `自动推进进度：${rp.current} / ${rp.maxRounds} 轮`));
      const resetRoundBtn = el("button", "ab-oc-btn ab-oc-btn-ghost", "重置轮次");
      resetRoundBtn.type = "button";
      resetRoundBtn.disabled = busy || !writable;
      resetRoundBtn.onclick = async () => {
        const client = getRpcClient(host);
        if (!client) return;
        await client.request("agent-booster.rounds.reset", {});
        announce("已重置推进轮次计数");
        await refresh();
      };
      progMeta.append(resetRoundBtn);
      const bar = el("div", "ab-oc-progress-bar");
      const fill = el("div", "ab-oc-progress-fill");
      fill.style.width = `${Math.min(100, Math.round(((rp.current || 0) / Math.max(rp.maxRounds || 1, 1)) * 100))}%`;
      bar.append(fill);
      progWrap.append(progMeta, bar);
      nudgeCard.append(progWrap);

      const tplRow = el("div", "ab-oc-chip-row");
      for (const [label, promptText] of [
        ["智能择优/多路线探索", ""],
        ["逐条尝试对比", "当前候选方案尚无法确定最优，请在安全可逆前提下逐条尝试并对比实测结果，再做后续规划与收敛。"],
        ["补齐测试验证", "请为当前改动补齐单元测试与回归验证，全部通过后再继续下一步。"],
      ]) {
        const chip = el("button", "ab-oc-chip", label);
        chip.type = "button";
        chip.onclick = () => {
          nudgeInputVal = promptText;
          nudgeInput.value = promptText;
          nudgeInput.focus();
        };
        tplRow.append(chip);
      }
      nudgeCard.append(tplRow);

      const nudgeInput = el("input", "ab-oc-input");
      nudgeInput.type = "text";
      nudgeInput.placeholder = "粘贴主 Agent 回复或自定义指令（留空自动读取最新回复择优/探索）";
      nudgeInput.setAttribute("aria-label", "推进指令或主 Agent 回复");
      nudgeInput.value = nudgeInputVal;
      nudgeInput.oninput = () => { nudgeInputVal = nudgeInput.value; };
      nudgeCard.append(nudgeInput);

      const actionRow = el("div", "ab-oc-btn-row");
      const nudgeBtn = el("button", "ab-oc-btn ab-oc-btn-primary", "触发智能推进");
      nudgeBtn.type = "button";
      nudgeBtn.disabled = busy || !writable;
      nudgeBtn.onclick = async () => {
        const client = getRpcClient(host);
        if (!client || busy) return;
        busy = true;
        renderDrawer();
        try {
          const text = nudgeInputVal.trim();
          const looksLikeOptions = /\n|1\.|方案|路线|Option/i.test(text);
          lastNudge = await client.request("agent-booster.session.nudge", {
            sessionKey: activeSession || undefined,
            lastAgentReply: looksLikeOptions ? text : "",
            customPrompt: !looksLikeOptions && text ? text : "",
          });
          const strat = lastNudge.routePlan ? STRATEGY_LABELS[lastNudge.routePlan.strategy] || lastNudge.routePlan.strategy : "";
          const msg = lastNudge.sent
            ? `已注入推进指令${strat ? `（${strat}）` : ""}`
            : `已生成推进指令（${lastNudge.reason}）`;
          announce(msg);
          notify(host, msg, "info");
          await refresh();
        } catch (err) {
          const msg = `推进失败：${err && err.message ? err.message : String(err)}`;
          announce(msg);
          notify(host, msg, "error");
        } finally {
          busy = false;
          if (!disposed) renderDrawer();
        }
      };
      const refreshBtn = el("button", "ab-oc-btn", "刷新");
      refreshBtn.type = "button";
      refreshBtn.onclick = () => { announce("正在刷新评审记录…"); refresh(); };
      const verifyChainBtn = el("button", "ab-oc-btn", "校验链");
      verifyChainBtn.type = "button";
      verifyChainBtn.onclick = async () => {
        const client = getRpcClient(host);
        if (!client) return;
        const res = await client.request("agent-booster.audit.verify", {});
        announce(res && res.valid ? `哈希链完整 (${res.verified}/${res.total})` : `检测到哈希链异常 (${(res && res.tampered && res.tampered.length) || 0})`);
      };
      actionRow.append(nudgeBtn, refreshBtn, verifyChainBtn);
      nudgeCard.append(actionRow);
      drawerBody.append(nudgeCard);

      const askCard = el("div", "ab-oc-drawer-section");
      const askHd = el("div", "ab-oc-list-meta");
      askHd.append(el("strong", "", "向评审员提问（不注入主会话）"));
      const newAdvBtn = el("button", "ab-oc-btn ab-oc-btn-ghost", "新建评审");
      newAdvBtn.type = "button";
      newAdvBtn.onclick = async () => {
        const client = getRpcClient(host);
        if (!client) return;
        await client.request("agent-booster.advisor.reset", { sessionKey: activeSession || null });
        lastAdvisorAns = null;
        announce("已新建评审会话（上下文已清空）");
        renderDrawer();
      };
      askHd.append(newAdvBtn);
      askCard.append(askHd);
      const askRow = el("div", "ab-oc-btn-row");
      const askInp = el("input", "ab-oc-input");
      askInp.type = "text";
      askInp.style.flex = "1";
      askInp.placeholder = "直接向评审员提问当前风险或路线建议…";
      askInp.value = advisorQ;
      askInp.oninput = () => { advisorQ = askInp.value; };
      const askBtn = el("button", "ab-oc-btn", "提问");
      askBtn.type = "button";
      askBtn.onclick = async () => {
        const client = getRpcClient(host);
        const q = advisorQ.trim();
        if (!client || !q) return;
        lastAdvisorAns = await client.request("agent-booster.advisor.ask", { sessionKey: activeSession || null, question: q });
        advisorQ = "";
        announce("评审员已回复（仅在面板展示）");
        renderDrawer();
      };
      askRow.append(askInp, askBtn);
      askCard.append(askRow);
      if (lastAdvisorAns && lastAdvisorAns.answer) {
        const ansBox = el("div", "ab-oc-drawer-item");
        ansBox.append(el("div", "ab-oc-muted", `来源：${lastAdvisorAns.source || "advisor"} · 模型：${lastAdvisorAns.model || "-"}`));
        const ansBody = el("div", "", lastAdvisorAns.answer);
        ansBody.style.whiteSpace = "pre-wrap";
        ansBox.append(ansBody);
        askCard.append(ansBox);
      }
      drawerBody.append(askCard);

      const exp = snapshot && snapshot.exploration;
      if (exp && exp.status === "exploring" && Array.isArray(exp.routes) && exp.routes.length > 0) {
        const expBox = el("div", "ab-oc-nudge-box");
        const expHd = el("div", "ab-oc-list-meta");
        const triedCount = exp.routes.filter((r) => r.tried).length;
        expHd.append(el("strong", "", `多路线实测中（${triedCount}/${exp.routes.length}）`));
        const clrExpBtn = el("button", "ab-oc-btn ab-oc-btn-ghost", "清除");
        clrExpBtn.type = "button";
        clrExpBtn.onclick = async () => {
          const client = getRpcClient(host);
          if (!client) return;
          await client.request("agent-booster.exploration.clear", { sessionKey: activeSession || null });
          announce("已清除当前多路线探索状态");
          await refresh();
        };
        expHd.append(clrExpBtn);
        expBox.append(expHd);
        for (const r of exp.routes) {
          const statusIcon = r.tried ? (r.outcome === "fail" ? "✕" : "✓") : "○";
          expBox.append(el("div", "ab-oc-muted", `${statusIcon} ${r.label}：${r.text}${r.outcome ? ` [${r.outcome}]` : ""}`));
        }
        drawerBody.append(expBox);
      }

      if (lastNudge && lastNudge.message) {
        const box = el("div", "ab-oc-nudge-box");
        const topRow = el("div", "ab-oc-list-meta");
        topRow.append(el("strong", "", lastNudge.sent ? "已注入自动回复" : `待发送（${lastNudge.reason}）`));
        if (lastNudge.routePlan && lastNudge.routePlan.strategy) {
          topRow.append(el("span", "ab-oc-badge ab-oc-badge-info", STRATEGY_LABELS[lastNudge.routePlan.strategy] || lastNudge.routePlan.strategy));
        }
        box.append(topRow);
        if (lastNudge.routePlan && lastNudge.routePlan.rationale) {
          box.append(el("p", "ab-oc-muted", `决策依据：${lastNudge.routePlan.rationale}`));
        }
        box.append(el("p", "ab-oc-muted", lastNudge.message));
        const copyBtn = el("button", "ab-oc-btn", "复制指令");
        copyBtn.type = "button";
        copyBtn.onclick = async () => { await copyTextSafe(lastNudge.message); announce("已复制推进指令"); };
        box.append(copyBtn);
        drawerBody.append(box);
      }

      // 2. Audit filter & search bar
      const filterRow = el("div", "ab-oc-chip-row");
      for (const [val, label] of [
        ["all", "全部"],
        ["deny", "拦截"],
        ["warn", "告警"],
        ["allow", "放行"],
      ]) {
        const chip = el("button", "ab-oc-chip", label);
        chip.type = "button";
        chip.setAttribute("data-active", decisionFilter === val ? "true" : "false");
        chip.onclick = () => { decisionFilter = val; renderDrawer(); };
        filterRow.append(chip);
      }
      drawerBody.append(filterRow);

      const searchInp = el("input", "ab-oc-input");
      searchInp.type = "search";
      searchInp.placeholder = "搜索工具名、模型或评审摘要…";
      searchInp.setAttribute("aria-label", "搜索评审记录");
      searchInp.value = searchQuery;
      searchInp.oninput = () => { searchQuery = searchInp.value; renderDrawer(); };
      drawerBody.append(searchInp);

      const allEntries = (snapshot && snapshot.audit && snapshot.audit.entries) || [];
      const qLower = searchQuery.trim().toLowerCase();
      const filtered = allEntries.filter((rec) => {
        if (decisionFilter === "deny" && rec.decision !== "deny") return false;
        if (decisionFilter === "allow" && rec.decision !== "allow") return false;
        if (decisionFilter === "warn" && rec.severity !== "blocker" && rec.severity !== "concern" && !rec.wouldDeny) return false;
        if (qLower) {
          const hay = `${rec.toolName || ""} ${rec.guardianSummary || ""} ${rec.advisorSummary || ""} ${rec.decision || ""}`.toLowerCase();
          if (!hay.includes(qLower)) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        drawerBody.append(el("p", "ab-oc-empty", allEntries.length === 0 ? "当前会话暂无评审记录。" : "无匹配的评审记录。"));
      } else {
        for (let idx = 0; idx < Math.min(filtered.length, 25); idx += 1) {
          const rec = filtered[idx];
          const recKey = `${rec.timestamp || ""}-${idx}`;
          const row = el("article", "ab-oc-list-item ab-oc-list-item-clickable");
          const meta = el("div", "ab-oc-list-meta");
          meta.append(
            el("span", decisionBadgeClass(rec.decision), `${rec.decision || "-"} / ${rec.action || "-"}`),
            el("span", decisionBadgeClass(rec.severity || rec.riskLevel), rec.severity || rec.riskLevel || "-"),
          );
          row.append(meta);
          const summary = rec.advisorSummary || rec.guardianSummary || rec.toolName || "";
          if (summary) row.append(el("p", "ab-oc-muted", summary));
          if (expandedAuditKey === recKey) {
            const detail = el("div", "ab-oc-detail-box");
            detail.append(el("span", "", `时间：${rec.timestamp || "-"}`));
            detail.append(el("span", "", `工具/路径：${rec.toolName || "-"} · ${rec.reviewerPath || "-"} · ${rec.mode || "-"}`));
            if (rec.guardianSummary && rec.guardianSummary !== summary) {
              detail.append(el("span", "", `守护摘要：${rec.guardianSummary}`));
            }
            const cpBtn = el("button", "ab-oc-btn", "复制摘要");
            cpBtn.type = "button";
            cpBtn.onclick = async (ev) => {
              ev.stopPropagation();
              await copyTextSafe(summary || rec.guardianSummary || "");
              announce("已复制评审摘要");
            };
            detail.append(cpBtn);
            row.append(detail);
          }
          row.onclick = () => {
            expandedAuditKey = expandedAuditKey === recKey ? "" : recKey;
            renderDrawer();
          };
          drawerBody.append(row);
        }
      }
    } else if (activeTab === "queue") {
      drawerBody.append(el("h3", "ab-oc-drawer-subtitle", `待人工裁决 (${pendingItems.length})`));
      if (pendingItems.length === 0) {
        drawerBody.append(el("p", "ab-oc-empty", "当前没有待处理的人工裁决项。"));
      } else {
        for (const item of pendingItems) {
          const card = el("article", "ab-oc-list-item");
          card.append(el("strong", "", item.question || item.id));
          if (item.blocks) card.append(el("p", "ab-oc-muted", `阻塞：${item.blocks}`));
          const btns = el("div", "ab-oc-btn-row");
          for (const [status, label] of [["approved", "批准"], ["rejected", "拒绝"], ["waived", "豁免"]]) {
            const btn = el("button", "ab-oc-btn", label);
            btn.type = "button";
            btn.disabled = busy || !writable;
            btn.onclick = async () => {
              const client = getRpcClient(host);
              if (!client) return;
              await client.request("agent-booster.queue.resolve", {
                id: item.id,
                status,
                reason: `Resolved via floating drawer (${status})`,
              });
              announce(`已将裁决项标记为${label}`);
              await refresh();
            };
            btns.append(btn);
          }
          card.append(btns);
          drawerBody.append(card);
        }
      }

      // Quick Session constraints viewer & adder
      drawerBody.append(el("h3", "ab-oc-drawer-subtitle", "当前会话约束（Session 层）"));
      const sessionConstraints = (snapshot && snapshot.constraints && snapshot.constraints.layers && snapshot.constraints.layers.session) || [];
      const cSection = el("div", "ab-oc-drawer-section");
      if (sessionConstraints.length === 0) {
        cSection.append(el("p", "ab-oc-empty", "暂无会话级自定义约束。可用「禁止: 关键词」触发实时拦截。"));
      } else {
        for (const line of sessionConstraints) {
          cSection.append(el("div", "ab-oc-list-item", line));
        }
      }
      const addRow = el("div", "ab-oc-model-row");
      const addInp = el("input", "ab-oc-input");
      addInp.type = "text";
      addInp.placeholder = "新增约束（如：禁止: 修改 dist/）";
      addInp.disabled = busy || !writable;
      const addBtn = el("button", "ab-oc-btn ab-oc-btn-primary", "添加");
      addBtn.type = "button";
      addBtn.disabled = busy || !writable;
      addBtn.onclick = async () => {
        const val = addInp.value.trim();
        const client = getRpcClient(host);
        if (!client || !val) return;
        await client.request("agent-booster.constraints.addSession", { layer: "session", text: val });
        announce("已追加会话约束");
        await refresh();
      };
      addRow.append(addInp, addBtn);
      cSection.append(addRow);
      drawerBody.append(cSection);
    } else {
      // Settings tab
      const sessRow = el("label", "ab-oc-field");
      sessRow.append(el("span", "ab-oc-field-label", "当前会话"));
      const sessSelect = el("select", "ab-oc-select");
      const allOpt = el("option", "", "全部会话");
      allOpt.value = "";
      if (!activeSession) allOpt.selected = true;
      sessSelect.append(allOpt);
      for (const key of (snapshot && snapshot.sessions) || []) {
        const opt = el("option", "", key);
        opt.value = key;
        if (activeSession === key) opt.selected = true;
        sessSelect.append(opt);
      }
      sessSelect.onchange = () => { activeSession = sessSelect.value; refresh(); };
      sessRow.append(sessSelect);
      drawerBody.append(sessRow);

      const ctrlSection = el("div", "ab-oc-drawer-section");
      const ctrlGrid = el("div", "ab-oc-drawer-grid");

      const modeField = el("label", "ab-oc-field");
      modeField.append(el("span", "ab-oc-field-label", "运行模式"));
      const modeSel = el("select", "ab-oc-select");
      modeSel.disabled = busy || !writable;
      for (const m of VALID_MODES) {
        const opt = el("option", "", MODE_LABELS[m] || m);
        opt.value = m;
        if (cfg.mode === m) opt.selected = true;
        modeSel.append(opt);
      }
      modeSel.onchange = async () => {
        const client = getRpcClient(host);
        if (!client) return;
        await client.request("agent-booster.mode.set", { mode: modeSel.value });
        announce(`已切换模式为 ${modeSel.value}`);
        await refresh();
      };
      modeField.append(modeSel);

      const enfField = el("label", "ab-oc-field");
      enfField.append(el("span", "ab-oc-field-label", "执行策略"));
      const enfSel = el("select", "ab-oc-select");
      enfSel.disabled = busy || !writable;
      for (const e of VALID_ENFORCEMENTS) {
        const opt = el("option", "", e === "enforce" ? "enforce（拦截）" : "audit（仅记录）");
        opt.value = e;
        if (cfg.enforcement === e) opt.selected = true;
        enfSel.append(opt);
      }
      enfSel.onchange = async () => {
        const client = getRpcClient(host);
        if (!client) return;
        await client.request("agent-booster.enforcement.set", { enforcement: enfSel.value });
        announce(`已切换策略为 ${enfSel.value}`);
        await refresh();
      };
      enfField.append(enfSel);
      ctrlGrid.append(modeField, enfField);
      ctrlSection.append(ctrlGrid);

      const modelField = el("label", "ab-oc-field");
      modelField.append(el("span", "ab-oc-field-label", "评审所用模型（宿主配置）"));
      const modelSel = el("select", "ab-oc-select");
      modelSel.disabled = busy || !writable;
      const currentModel = cfg.reviewModel || "";
      const discoveredModels = Array.isArray(snapshot && snapshot.availableModels) ? snapshot.availableModels : [];
      appendGroupedModelOptions(modelSel, discoveredModels, currentModel);
      modelSel.onchange = async () => {
        const client = getRpcClient(host);
        if (!client) return;
        await client.request("agent-booster.policy.set", { reviewModel: modelSel.value });
        announce(modelSel.value ? `评审模型已设为 ${modelSel.value}` : "评审模型已改为跟随宿主默认");
        await refresh();
      };
      const modelRow = el("div", "ab-oc-model-row");
      const customModelInput = el("input", "ab-oc-input");
      customModelInput.type = "text";
      customModelInput.placeholder = "provider/model_name（留空跟随默认）";
      customModelInput.setAttribute("aria-label", "自定义评审模型 ID");
      customModelInput.value = currentModel;
      customModelInput.disabled = busy || !writable;
      const saveModelBtn = el("button", "ab-oc-btn", "应用");
      saveModelBtn.type = "button";
      saveModelBtn.disabled = busy || !writable;
      saveModelBtn.onclick = async () => {
        const client = getRpcClient(host);
        if (!client) return;
        await client.request("agent-booster.policy.set", { reviewModel: customModelInput.value.trim() });
        announce("评审模型已更新");
        await refresh();
      };
      modelRow.append(customModelInput, saveModelBtn);
      modelField.append(modelSel, modelRow);
      const sources = Array.isArray(snapshot && snapshot.modelSources) ? snapshot.modelSources : [];
      if (sources.length > 0) {
        modelField.append(el("span", "ab-oc-drawer-hint", `配置来源：${sources.join("、")}`));
      }
      ctrlSection.append(modelField);

      const roundField = el("label", "ab-oc-field");
      roundField.append(el("span", "ab-oc-field-label", "最大自动推进轮次（maxRounds）"));
      const roundRow = el("div", "ab-oc-model-row");
      const roundInput = el("input", "ab-oc-input");
      roundInput.type = "number";
      roundInput.min = "1";
      roundInput.max = "50";
      roundInput.value = String(cfg.maxRounds || 8);
      roundInput.disabled = busy || !writable;
      const saveRoundBtn = el("button", "ab-oc-btn", "保存");
      saveRoundBtn.type = "button";
      saveRoundBtn.disabled = busy || !writable;
      saveRoundBtn.onclick = async () => {
        const client = getRpcClient(host);
        const n = Number(roundInput.value);
        if (!client || !Number.isInteger(n) || n < 1) return;
        await client.request("agent-booster.policy.set", { maxRounds: n });
        announce(`最大推进轮次已设为 ${n}`);
        await refresh();
      };
      roundRow.append(roundInput, saveRoundBtn);
      roundField.append(roundRow);
      ctrlSection.append(roundField);

      const toggleGrid = el("div", "ab-oc-drawer-toggles");
      for (const [key, label, value, isKill] of [
        ["autoDrive", "自动回复驱动", cfg.autoDrive !== false, false],
        ["autoReview", "主动介入评审", cfg.autoReview !== false, false],
        ["injectInfo", "注入 info 提示", Boolean(cfg.injectInfo), false],
        ["enforceBeforeToolCall", "工具前拦截门禁", Boolean(cfg.enforceBeforeToolCall), false],
        ["disabled", "急停开关", Boolean(cfg.disabled), true],
      ]) {
        const wrap = el("label", "ab-oc-toggle");
        wrap.append(el("span", "", label));
        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.className = isKill ? "ab-oc-switch ab-oc-switch-danger" : "ab-oc-switch";
        chk.checked = value;
        chk.disabled = busy || !writable;
        chk.setAttribute("role", "switch");
        chk.setAttribute("aria-checked", value ? "true" : "false");
        chk.onchange = async () => {
          const client = getRpcClient(host);
          if (!client) return;
          chk.setAttribute("aria-checked", chk.checked ? "true" : "false");
          if (isKill) {
            await client.request("agent-booster.kill-switch.set", { disabled: chk.checked });
            announce(chk.checked ? "已开启急停暂停" : "已恢复评审运行");
          } else {
            await client.request("agent-booster.policy.set", { [key]: chk.checked });
            announce(`${label}已${chk.checked ? "开启" : "关闭"}`);
          }
          await refresh();
        };
        wrap.append(chk);
        toggleGrid.append(wrap);
      }
      ctrlSection.append(toggleGrid);
      drawerBody.append(ctrlSection);
    }

    drawerBody.append(el("p", "ab-oc-drawer-hint", "提示：按 Esc 关闭 · 拖动标题栏移动面板 · 点 ⌖ 复位位置"));
    if (open) clampDrawerWithinViewport();
  }

  // --- Independent fixed-layer dragging & strict viewport clamping for FAB and Drawer ---
  let fabDragState = null;
  let drawerDragState = null;
  let drawerUserPinned = false;
  let suppressNextClick = false;

  function getViewportSize() {
    const vw = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight || 720 : 720;
    return { vw, vh };
  }

  function loadStoredPos(key) {
    try {
      if (typeof window === "undefined" || !window.localStorage) return null;
      const raw = window.localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Number.isFinite(parsed.left) && Number.isFinite(parsed.top)) return parsed;
    } catch {
      // Ignore corrupt storage.
    }
    return null;
  }

  function saveStoredPos(key, pos) {
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(key, JSON.stringify(pos));
      }
    } catch {
      // Ignore storage errors.
    }
  }

  function removeStoredPos(key) {
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors.
    }
  }

  function clampAndApplyFabPos(left, top) {
    const { vw, vh } = getViewportSize();
    const rect = fabGroup.getBoundingClientRect ? fabGroup.getBoundingClientRect() : { width: 82, height: 50 };
    const w = Math.max(rect.width || 82, 48);
    const h = Math.max(rect.height || 50, 48);
    const maxL = Math.max(8, vw - w - 8);
    const maxT = Math.max(8, vh - h - 8);
    const clampedL = Math.min(Math.max(8, Math.round(left)), maxL);
    const clampedT = Math.min(Math.max(8, Math.round(top)), maxT);
    fabGroup.style.left = `${clampedL}px`;
    fabGroup.style.top = `${clampedT}px`;
    fabGroup.style.right = "auto";
    fabGroup.style.bottom = "auto";
    updateAnchorAttrs();
    return { left: clampedL, top: clampedT };
  }

  function getDrawerDimensions() {
    const { vw, vh } = getViewportSize();
    const rect = drawer.getBoundingClientRect ? drawer.getBoundingClientRect() : { width: 0, height: 0 };
    const w = Math.min(Math.max(rect.width || 392, 260), Math.max(260, vw - 16));
    const h = Math.min(Math.max(rect.height || 460, 180), Math.max(180, vh - 16));
    return { w, h };
  }

  function clampAndApplyDrawerPos(left, top) {
    const { vw, vh } = getViewportSize();
    const { w, h } = getDrawerDimensions();
    const maxL = Math.max(8, vw - w - 8);
    const maxT = Math.max(8, vh - h - 8);
    const clampedL = Math.min(Math.max(8, Math.round(left)), maxL);
    const clampedT = Math.min(Math.max(8, Math.round(top)), maxT);
    drawer.style.left = `${clampedL}px`;
    drawer.style.top = `${clampedT}px`;
    drawer.style.right = "auto";
    drawer.style.bottom = "auto";
    return { left: clampedL, top: clampedT };
  }

  function clampDrawerWithinViewport() {
    if (!open || drawer.hidden) return;
    const curL = parseFloat(drawer.style.left);
    const curT = parseFloat(drawer.style.top);
    if (Number.isFinite(curL) && Number.isFinite(curT)) {
      clampAndApplyDrawerPos(curL, curT);
    } else {
      positionDrawerSafely();
    }
  }

  function positionDrawerSafely() {
    if (!open || drawer.hidden) return;
    const saved = loadStoredPos("ab-oc-drawer-pos");
    if (saved) {
      drawerUserPinned = true;
      clampAndApplyDrawerPos(saved.left, saved.top);
      return;
    }
    const { vw, vh } = getViewportSize();
    const { w, h } = getDrawerDimensions();
    const fRect = fabGroup.getBoundingClientRect ? fabGroup.getBoundingClientRect() : null;
    const hasFabRect = fRect && (fRect.width > 0 || fRect.height > 0 || fRect.left > 0 || fRect.top > 0);
    if (!hasFabRect) {
      clampAndApplyDrawerPos(vw - w - 20, vh - h - 80);
      return;
    }
    const fabCenterX = fRect.left + fRect.width / 2;
    const preferredLeft = fabCenterX < vw / 2 ? fRect.left : fRect.right - w;
    const gap = 10;
    let preferredTop;
    if (fRect.top - h - gap >= 8) {
      preferredTop = fRect.top - h - gap;
    } else if (fRect.bottom + gap + h <= vh - 8) {
      preferredTop = fRect.bottom + gap;
    } else {
      preferredTop = fRect.top >= vh - fRect.bottom ? 8 : vh - h - 8;
    }
    clampAndApplyDrawerPos(preferredLeft, preferredTop);
  }

  function resetPos() {
    fabGroup.style.left = "";
    fabGroup.style.top = "";
    fabGroup.style.right = "20px";
    fabGroup.style.bottom = "20px";
    wrapper.setAttribute("data-anchor-x", "right");
    wrapper.setAttribute("data-anchor-y", "bottom");
    removeStoredPos("ab-oc-fab-pos");
    if (open && !drawerUserPinned) positionDrawerSafely();
    announce("已重置悬浮图标位置");
  }

  function resetDrawerPos() {
    drawerUserPinned = false;
    removeStoredPos("ab-oc-drawer-pos");
    if (open) positionDrawerSafely();
    announce("已重置评审面板位置");
  }

  function loadSavedPos() {
    const savedFab = loadStoredPos("ab-oc-fab-pos");
    if (savedFab) clampAndApplyFabPos(savedFab.left, savedFab.top);
  }

  const onPointerMove = (ev) => {
    if (fabDragState) {
      const dx = ev.clientX - fabDragState.startX;
      const dy = ev.clientY - fabDragState.startY;
      if (!fabDragState.moved && Math.hypot(dx, dy) > 6) {
        fabDragState.moved = true;
        fab.setAttribute("data-dragging", "true");
      }
      if (fabDragState.moved) {
        fabDragState.lastPos = clampAndApplyFabPos(fabDragState.origLeft + dx, fabDragState.origTop + dy);
      }
    }
    if (drawerDragState) {
      const dx = ev.clientX - drawerDragState.startX;
      const dy = ev.clientY - drawerDragState.startY;
      if (!drawerDragState.moved && Math.hypot(dx, dy) > 4) {
        drawerDragState.moved = true;
        drawerHeader.setAttribute("data-dragging", "true");
      }
      if (drawerDragState.moved) {
        drawerUserPinned = true;
        drawerDragState.lastPos = clampAndApplyDrawerPos(drawerDragState.origLeft + dx, drawerDragState.origTop + dy);
      }
    }
  };
  const endDrag = () => {
    if (fabDragState) {
      if (fabDragState.pointerId != null && typeof fab.releasePointerCapture === "function") {
        try { fab.releasePointerCapture(fabDragState.pointerId); } catch {}
      }
      fab.removeAttribute("data-dragging");
      if (fabDragState.moved) {
        suppressNextClick = true;
        if (fabDragState.lastPos) saveStoredPos("ab-oc-fab-pos", fabDragState.lastPos);
      }
      fabDragState = null;
    }
    if (drawerDragState) {
      if (drawerDragState.pointerId != null && typeof drawerHeader.releasePointerCapture === "function") {
        try { drawerHeader.releasePointerCapture(drawerDragState.pointerId); } catch {}
      }
      drawerHeader.removeAttribute("data-dragging");
      if (drawerDragState.moved && drawerDragState.lastPos) {
        saveStoredPos("ab-oc-drawer-pos", drawerDragState.lastPos);
      }
      drawerDragState = null;
    }
  };
  fab.addEventListener("pointerdown", (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    const rect = fabGroup.getBoundingClientRect();
    fabDragState = {
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      origLeft: rect.left,
      origTop: rect.top,
      moved: false,
      lastPos: null,
    };
    if (ev.pointerId != null && typeof fab.setPointerCapture === "function") {
      try { fab.setPointerCapture(ev.pointerId); } catch {}
    }
  });
  drawerHeader.addEventListener("pointerdown", (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    if (ev.target && typeof ev.target.closest === "function" && ev.target.closest("button, input, select, a")) {
      return;
    }
    const rect = drawer.getBoundingClientRect();
    drawerDragState = {
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      origLeft: rect.left,
      origTop: rect.top,
      moved: false,
      lastPos: null,
    };
    if (ev.pointerId != null && typeof drawerHeader.setPointerCapture === "function") {
      try { drawerHeader.setPointerCapture(ev.pointerId); } catch {}
    }
  });
  drawerHeader.addEventListener("dblclick", (ev) => {
    if (ev.target && typeof ev.target.closest === "function" && ev.target.closest("button, input, select, a")) {
      return;
    }
    ev.preventDefault();
    resetDrawerPos();
  });
  fab.addEventListener("dblclick", (ev) => {
    ev.preventDefault();
    resetPos();
  });
  fab.addEventListener("keydown", (ev) => {
    if (!ev || !ev.shiftKey) return;
    const step = 16;
    const rect = fabGroup.getBoundingClientRect ? fabGroup.getBoundingClientRect() : null;
    if (!rect) return;
    let nx = rect.left;
    let ny = rect.top;
    if (ev.key === "ArrowLeft") nx -= step;
    else if (ev.key === "ArrowRight") nx += step;
    else if (ev.key === "ArrowUp") ny -= step;
    else if (ev.key === "ArrowDown") ny += step;
    else return;
    ev.preventDefault();
    saveStoredPos("ab-oc-fab-pos", clampAndApplyFabPos(nx, ny));
  });
  document.addEventListener("pointermove", onPointerMove);
  document.addEventListener("pointerup", endDrag);
  document.addEventListener("pointercancel", endDrag);
  const onResize = () => {
    if (fabGroup.style.left && fabGroup.style.top) {
      clampAndApplyFabPos(parseFloat(fabGroup.style.left) || 8, parseFloat(fabGroup.style.top) || 8);
    } else {
      updateAnchorAttrs();
    }
    if (open) clampDrawerWithinViewport();
  };
  if (typeof window !== "undefined") window.addEventListener("resize", onResize);

  fab.onclick = () => {
    if (suppressNextClick) {
      suppressNextClick = false;
      return;
    }
    open = !open;
    syncVisibility(false);
    if (open) {
      refresh();
      if (typeof closeBtn.focus === "function") closeBtn.focus();
    }
  };
  resetPosBtn.onclick = () => {
    resetPos();
    resetDrawerPos();
  };
  closeBtn.onclick = () => {
    open = false;
    syncVisibility(true);
  };
  minimizeBtn.onclick = () => setMinimized(true);
  restoreTab.onclick = () => {
    setMinimized(false);
    open = true;
    syncVisibility(false);
    refresh();
  };
  const onKeyDown = (ev) => {
    if (!ev) return;
    if (ev.key === "Escape" && open) {
      open = false;
      syncVisibility(true);
      return;
    }
    if (ev.altKey && ev.shiftKey && String(ev.key || "").toLowerCase() === "a") {
      ev.preventDefault();
      if (minimized) setMinimized(false);
      open = !open;
      syncVisibility(!open);
      if (open) refresh();
    }
  };
  document.addEventListener("keydown", onKeyDown);

  const onUrlChange = () => {
    const nextKey = detectActiveSessionKey(host);
    if (nextKey && nextKey !== activeSession) {
      activeSession = nextKey;
      refresh();
    }
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("popstate", onUrlChange);
    window.addEventListener("hashchange", onUrlChange);
  }
  pollTimer = setInterval(() => {
    if (disposed || !open || busy || fabDragState || drawerDragState) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const ae = typeof document !== "undefined" ? document.activeElement : null;
    if (ae && drawer.contains && drawer.contains(ae) && ["INPUT", "TEXTAREA", "SELECT"].includes(ae.tagName)) return;
    refresh();
  }, 4000);
  if (pollTimer && typeof pollTimer.unref === "function") pollTimer.unref();

  syncVisibility(false);
  loadSavedPos();
  refresh();
  return () => {
    disposed = true;
    if (liveTimer) clearTimeout(liveTimer);
    if (pollTimer) clearInterval(pollTimer);
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", endDrag);
    document.removeEventListener("pointercancel", endDrag);
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("popstate", onUrlChange);
      window.removeEventListener("hashchange", onUrlChange);
    }
    wrapper.remove();
  };
}

export default {
  id: PLUGIN_ID,
  activate(host) {
    const disposers = [];
    if (host && host.ui && typeof host.ui.registerNavigation === "function") {
      const disposeNav = host.ui.registerNavigation({
        id: PAGE_ID,
        label: "Agent Booster",
        page: { id: PAGE_ID },
        icon: "shield",
      });
      if (typeof disposeNav === "function") disposers.push(disposeNav);
    }
    if (host && host.ui && typeof host.ui.registerPage === "function") {
      const disposePage = host.ui.registerPage({
        id: PAGE_ID,
        label: "Agent Booster",
        mount: mountManagementPage,
      });
      if (typeof disposePage === "function") disposers.push(disposePage);
    }
    disposers.push(mountFloatingDrawer(host));
    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose();
        } catch {
          // Ignore teardown errors during host reload.
        }
      }
    };
  },
};
