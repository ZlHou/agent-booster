/**
 * OpenClaw Control UI native plugin entry for Agent Booster (v1.5.5).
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
function mountFloatingDrawer(host) {
  if (typeof document === "undefined" || !document.body) return () => {};
  let disposed = false;
  let open = false;
  let minimized = false;
  let busy = false;
  let snapshot = null;
  let lastNudge = null;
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

  const fabGroup = el("div", "ab-oc-fab-group");
  const minimizeBtn = el("button", "ab-oc-fab-minimize", "›");
  minimizeBtn.type = "button";
  minimizeBtn.title = "收起悬浮按钮到侧边";
  minimizeBtn.setAttribute("aria-label", "收起悬浮按钮到侧边");

  const fab = el("button", "ab-oc-fab", "AB");
  fab.type = "button";
  fab.title = "Agent Booster 会话评审记录";
  fab.setAttribute("aria-label", "打开 Agent Booster 会话评审抽屉");
  const badge = el("span", "ab-oc-fab-badge");
  badge.hidden = true;
  badge.style.display = "none";
  fab.append(badge);
  fabGroup.append(minimizeBtn, fab);

  const restoreTab = el("button", "ab-oc-fab-tab", "AB");
  restoreTab.type = "button";
  restoreTab.title = "展开 Agent Booster 悬浮按钮";
  restoreTab.setAttribute("aria-label", "展开 Agent Booster 悬浮按钮");

  const drawer = el("aside", "ab-oc-drawer");
  drawer.hidden = true;
  drawer.style.display = "none";
  drawer.setAttribute("aria-label", "Agent Booster 会话评审抽屉");

  const drawerHeader = el("div", "ab-oc-drawer-header");
  drawerHeader.append(el("strong", "ab-oc-drawer-title", "会话评审记录"));
  const closeBtn = el("button", "ab-oc-btn", "收起");
  closeBtn.type = "button";
  drawerHeader.append(closeBtn);

  const drawerBody = el("div", "ab-oc-drawer-body");
  drawer.append(drawerHeader, drawerBody);
  wrapper.append(drawer, fabGroup, restoreTab);
  document.body.append(wrapper);

  function syncVisibility() {
    if (minimized) open = false;
    drawer.hidden = !open;
    drawer.style.display = open ? "flex" : "none";
    fabGroup.hidden = minimized;
    fabGroup.style.display = minimized ? "none" : "inline-flex";
    restoreTab.hidden = !minimized;
    restoreTab.style.display = minimized ? "block" : "none";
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
    syncVisibility();
  }

  function updateBadge() {
    const cfg = (snapshot && snapshot.config) || {};
    const queueItems = (snapshot && snapshot.queue && snapshot.queue.items) || [];
    const pending = queueItems.filter((item) => item.status === "pending").length;
    if (cfg.disabled) {
      badge.textContent = "!";
      badge.hidden = false;
      badge.style.display = "inline-block";
    } else if (pending > 0) {
      badge.textContent = String(pending);
      badge.hidden = false;
      badge.style.display = "inline-block";
    } else {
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

  function renderDrawer() {
    drawerBody.textContent = "";
    const cfg = (snapshot && snapshot.config) || {};
    const writable = canWrite(host);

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
    sessSelect.onchange = () => {
      activeSession = sessSelect.value;
      refresh();
    };
    sessRow.append(sessSelect);
    drawerBody.append(sessRow);

    const metaRow = el("div", "ab-oc-drawer-meta");
    metaRow.append(el("span", "ab-oc-badge", `模式：${cfg.disabled ? "已急停" : cfg.mode || "-"}`));
    metaRow.append(el("span", "ab-oc-badge", `自动驱动：${cfg.autoDrive === false ? "关" : "开"}`));
    drawerBody.append(metaRow);

    const actionRow = el("div", "ab-oc-btn-row");
    const nudgeBtn = el("button", "ab-oc-btn ab-oc-btn-primary", "触发自动回复推进");
    nudgeBtn.type = "button";
    nudgeBtn.disabled = busy || !writable;
    nudgeBtn.onclick = async () => {
      const client = getRpcClient(host);
      if (!client || busy) return;
      busy = true;
      renderDrawer();
      try {
        lastNudge = await client.request("agent-booster.session.nudge", {
          sessionKey: activeSession || undefined,
        });
        notify(host, lastNudge.sent ? "已向会话发送推进指令" : `已生成推进指令（${lastNudge.reason}）`, "info");
        await refresh();
      } catch (err) {
        notify(host, `推进失败：${err && err.message ? err.message : String(err)}`, "error");
      } finally {
        busy = false;
        if (!disposed) renderDrawer();
      }
    };
    const refreshBtn = el("button", "ab-oc-btn", "刷新");
    refreshBtn.type = "button";
    refreshBtn.onclick = refresh;
    actionRow.append(nudgeBtn, refreshBtn);
    drawerBody.append(actionRow);

    if (lastNudge && lastNudge.message) {
      const box = el("div", "ab-oc-nudge-box");
      box.append(el("strong", "", lastNudge.sent ? "已注入自动回复" : `待发送（${lastNudge.reason}）`));
      box.append(el("p", "ab-oc-muted", lastNudge.message));
      const copyBtn = el("button", "ab-oc-btn", "复制指令");
      copyBtn.type = "button";
      copyBtn.onclick = () => copyTextSafe(lastNudge.message);
      box.append(copyBtn);
      drawerBody.append(box);
    }

    const queueItems = ((snapshot && snapshot.queue && snapshot.queue.items) || []).filter(
      (item) => item.status === "pending",
    );
    if (queueItems.length > 0) {
      drawerBody.append(el("h3", "ab-oc-drawer-subtitle", `待人工裁决 (${queueItems.length})`));
      for (const item of queueItems) {
        const card = el("article", "ab-oc-list-item");
        card.append(el("strong", "", item.question || item.id));
        const btns = el("div", "ab-oc-btn-row");
        for (const [status, label] of [
          ["approved", "批准"],
          ["rejected", "拒绝"],
          ["waived", "豁免"],
        ]) {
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
            await refresh();
          };
          btns.append(btn);
        }
        card.append(btns);
        drawerBody.append(card);
      }
    }

    drawerBody.append(el("h3", "ab-oc-drawer-subtitle", "评审记录"));
    const entries = (snapshot && snapshot.audit && snapshot.audit.entries) || [];
    if (entries.length === 0) {
      drawerBody.append(el("p", "ab-oc-empty", "当前会话暂无评审记录。"));
    } else {
      for (const rec of entries.slice(0, 20)) {
        const row = el("article", "ab-oc-list-item");
        const meta = el("div", "ab-oc-list-meta");
        meta.append(el("strong", "", `${rec.decision || "-"} / ${rec.action || "-"}`));
        meta.append(el("span", "ab-oc-badge", rec.severity || rec.riskLevel || "-"));
        row.append(meta);
        const summary = rec.advisorSummary || rec.guardianSummary || rec.toolName || "";
        if (summary) row.append(el("p", "ab-oc-muted", summary));
        drawerBody.append(row);
      }
    }
  }

  fab.onclick = () => {
    open = !open;
    syncVisibility();
    if (open) refresh();
  };
  closeBtn.onclick = () => {
    open = false;
    syncVisibility();
  };
  minimizeBtn.onclick = () => setMinimized(true);
  restoreTab.onclick = () => {
    setMinimized(false);
    open = true;
    syncVisibility();
    refresh();
  };
  const onKeyDown = (ev) => {
    if (ev && ev.key === "Escape" && open) {
      open = false;
      syncVisibility();
    }
  };
  document.addEventListener("keydown", onKeyDown);

  syncVisibility();
  refresh();
  return () => {
    disposed = true;
    document.removeEventListener("keydown", onKeyDown);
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
