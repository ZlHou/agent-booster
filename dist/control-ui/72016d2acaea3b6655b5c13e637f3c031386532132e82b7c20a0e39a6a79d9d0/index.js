/**
 * OpenClaw Control UI native plugin entry for Agent Booster (Option C).
 *
 * Pure vanilla DOM with zero runtime dependencies.
 * All dynamic text is rendered via textContent (no innerHTML) to stay safe
 * inside OpenClaw's non-sandboxed Control UI surface.
 */

const PLUGIN_ID = "agent-booster-review";
const PAGE_ID = "agent-booster";
const VALID_MODES = ["approval", "supervision", "progression", "advisor"];
const VALID_ENFORCEMENTS = ["enforce", "audit"];
const LAYERS = ["system", "project", "session", "conversation"];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function getRpcClient(context) {
  const host = context && context.host ? context.host : null;
  if (host && typeof host.request === "function") return host;
  return null;
}

function canWrite(context) {
  const host = context && context.host ? context.host : null;
  if (!host || !host.connection) return true;
  if (typeof host.connection.canWrite === "boolean") return host.connection.canWrite;
  return true;
}

function notify(context, message, severity = "info") {
  const host = context && context.host ? context.host : null;
  if (host && host.ui && typeof host.ui.showToast === "function") {
    host.ui.showToast({ message, severity, placement: "action" });
  }
}

function mountManagementPage(container, context) {
  let currentContext = context;
  let disposed = false;
  let snapshot = null;
  let chainResult = null;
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
      "只读、失败关闭的多轮安全评审与自主推进管理台（共享 .agent-booster 状态存储）",
    ),
  );
  const actionsWrap = el("div", "ab-oc-header-actions");
  const refreshBtn = el("button", "ab-oc-btn", "刷新");
  refreshBtn.type = "button";
  const verifyBtn = el("button", "ab-oc-btn", "校验审计链");
  verifyBtn.type = "button";
  const killBtn = el("button", "ab-oc-btn ab-oc-btn-danger", "急停开关");
  killBtn.type = "button";
  actionsWrap.append(refreshBtn, verifyBtn, killBtn);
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
    killBtn.disabled = busy || !writable || !snapshot;
    root.querySelectorAll("button[data-ab-write='1'], select[data-ab-write='1']").forEach((node) => {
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
      ["执行策略", cfg.enforcement || "-"],
      ["待人工裁决", String(pendingCount)],
      ["审计记录", `${audit.total || 0}（允许 ${decisions.allow || 0} / 拦截 ${decisions.deny || 0}）`],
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
    controlsCard.append(el("h2", "ab-oc-card-title", "模式与执行策略"));
    const cfg = (snapshot && snapshot.config) || {};
    const writable = canWrite(currentContext);

    const row = el("div", "ab-oc-controls-row");

    const modeGroup = el("label", "ab-oc-field");
    modeGroup.append(el("span", "ab-oc-field-label", "运行模式"));
    const modeSelect = el("select", "ab-oc-select");
    modeSelect.setAttribute("data-ab-write", "1");
    modeSelect.disabled = busy || !writable;
    for (const mode of VALID_MODES) {
      const opt = el("option", "", mode);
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

    row.append(modeGroup, enfGroup);
    controlsCard.append(row);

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
      meta.append(el("span", "ab-oc-badge", `${item.status} · ${item.riskLevel || "medium"}`));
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
    for (const rec of entries.slice(0, 20)) {
      const row = el("article", "ab-oc-list-item");
      const meta = el("div", "ab-oc-list-meta");
      meta.append(el("strong", "", `${rec.decision || "-"} / ${rec.action || "-"}`));
      meta.append(el("span", "ab-oc-badge", rec.timestamp || ""));
      row.append(meta);
      const summary = rec.guardianSummary || rec.toolName || "";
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
    const data = await callRpc("agent-booster.snapshot", { limit: 50 });
    if (!isAlive()) return;
    snapshot = data;
    renderAll();
  }

  refreshBtn.onclick = () => runAction("刷新状态", loadSnapshot);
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
