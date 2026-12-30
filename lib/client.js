window.__ModuleLoader__.load({
	id: "agent-booster-review",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const react = require("react");
		const { createElement: h, useState, useEffect, useCallback } = react;

		const MODES = [
			{ id: "approval", title: "approval（默认）", desc: "对越过风险边界的工具调用、命令或方案做 allow / deny / 升级裁决。" },
			{ id: "supervision", title: "supervision（只否决）", desc: "仅可否决预执行复核，绝不放宽既有 ask / deny / never 规则。" },
			{ id: "progression", title: "progression（持续评审 + 自主推进）", desc: "已合并原 advisor 持续评审：四层约束、四级严重度、自评审排除、追问修订闭环、假进度催办与延迟人工队列。" },
		];

		const LAYERS = [
			{ id: "conversation", label: "conversation（当前评审周期，最高优先级）" },
			{ id: "session", label: "session（当前主会话）" },
			{ id: "project", label: "project（当前项目/工作区）" },
			{ id: "system", label: "system（全局默认基线）" },
		];

		const TABS = [
			{ id: "mode", label: "模式切换" },
			{ id: "constraints", label: "四层约束" },
			{ id: "queue", label: "延迟人工裁决队列" },
			{ id: "audit", label: "JSONL 审计日志" },
		];

		const SUMMARY_TEXT = "自动评审推进器：只读、失败关闭的多轮安全评审（模式切换 / 四层约束 / 人工裁决队列 / 哈希链审计）";

		function createClientTransport(ctx) {
			const remote = typeof ctx.get === "function" ? ctx.get("remote") : null;
			const rpc = remote && remote.agentBoosterUi ? remote.agentBoosterUi : null;

			async function httpJson(path, options) {
				const res = await fetch(path, {
					headers: { "Content-Type": "application/json" },
					...options,
				});
				const data = await res.json();
				if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
				return data;
			}

			return {
				mode: rpc ? "rpc" : "http",
				async getSnapshot(filters = {}) {
					if (rpc && typeof rpc.getSnapshot === "function") return rpc.getSnapshot(filters);
					const q = new URLSearchParams({
						decision: filters.decision || "all",
						severity: filters.severity || "all",
						query: filters.query || "",
						limit: String(filters.limit || 100),
					});
					if (filters.sessionKey) q.set("sessionKey", filters.sessionKey);
					return httpJson(`/api/agent-booster/snapshot?${q.toString()}`);
				},
				async setMode(nextMode) {
					if (rpc && typeof rpc.setMode === "function") return rpc.setMode({ mode: nextMode });
					return httpJson("/api/agent-booster/mode", {
						method: "POST",
						body: JSON.stringify({ mode: nextMode }),
					});
				},
				async saveConstraints(layers) {
					if (rpc && typeof rpc.saveConstraints === "function") return rpc.saveConstraints({ layers });
					return httpJson("/api/agent-booster/constraints", {
						method: "POST",
						body: JSON.stringify({ layers }),
					});
				},
				async setEnforcement(enforcement) {
					if (rpc && typeof rpc.setEnforcement === "function") return rpc.setEnforcement({ enforcement });
					return httpJson("/api/agent-booster/enforcement", {
						method: "POST",
						body: JSON.stringify({ enforcement }),
					});
				},
				async setKillSwitch(disabled) {
					if (rpc && typeof rpc.setKillSwitch === "function") return rpc.setKillSwitch({ disabled });
					return httpJson("/api/agent-booster/kill-switch", {
						method: "POST",
						body: JSON.stringify({ disabled }),
					});
				},
				async verifyAuditChain() {
					if (rpc && typeof rpc.verifyAuditChain === "function") return rpc.verifyAuditChain();
					return httpJson("/api/agent-booster/audit/verify");
				},
				async setPolicy(patch = {}) {
					if (rpc && typeof rpc.setPolicy === "function") return rpc.setPolicy(patch);
					return httpJson("/api/agent-booster/policy", {
						method: "POST",
						body: JSON.stringify(patch),
					});
				},
				async nudgeSession({ sessionKey = null, reason = "", force = false } = {}) {
					if (rpc && typeof rpc.nudgeSession === "function") {
						return rpc.nudgeSession({ sessionKey, reason, force, harness: "dsh" });
					}
					return httpJson("/api/agent-booster/session/nudge", {
						method: "POST",
						body: JSON.stringify({ sessionKey, reason, force, harness: "dsh" }),
					});
				},
				async resolveDecision(id, status, chosenOption = null, reason = null) {
					if (rpc && typeof rpc.resolveDecision === "function") {
						return rpc.resolveDecision({ id, status, chosenOption, reason });
					}
					return httpJson(`/api/agent-booster/queue/${encodeURIComponent(id)}/resolve`, {
						method: "POST",
						body: JSON.stringify({ status, chosenOption, reason }),
					});
				},
			};
		}

		const styles = {
			wrap: { padding: "16px", fontFamily: "inherit", fontSize: "13px", lineHeight: 1.5 },
			header: { display: "flex", flexWrap: "wrap", gap: "8px", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" },
			title: { margin: 0, fontSize: "16px", fontWeight: 600 },
			muted: { fontSize: "12px", opacity: 0.72 },
			tabRow: { display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "12px" },
			btn: (active) => ({
				padding: "6px 12px",
				borderRadius: "6px",
				border: "1px solid currentColor",
				background: active ? "#0969da" : "transparent",
				color: active ? "#ffffff" : "inherit",
				cursor: "pointer",
				fontSize: "13px",
			}),
			grid: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "10px" },
			modeCard: (active) => ({
				textAlign: "left",
				padding: "12px",
				borderRadius: "8px",
				border: active ? "2px solid #0969da" : "1px solid rgba(127,127,127,0.35)",
				background: active ? "rgba(9,105,218,0.10)" : "transparent",
				color: "inherit",
				cursor: "pointer",
			}),
			panel: { border: "1px solid rgba(127,127,127,0.28)", borderRadius: "8px", padding: "12px" },
			textarea: {
				width: "100%",
				minHeight: "72px",
				padding: "8px",
				borderRadius: "6px",
				border: "1px solid rgba(127,127,127,0.4)",
				background: "transparent",
				color: "inherit",
				fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
				fontSize: "12px",
				marginBottom: "10px",
			},
			table: { width: "100%", borderCollapse: "collapse", fontSize: "12px" },
			th: { textAlign: "left", borderBottom: "1px solid rgba(127,127,127,0.3)", padding: "6px" },
			td: { textAlign: "left", borderBottom: "1px solid rgba(127,127,127,0.18)", padding: "6px", verticalAlign: "top" },
			notice: { padding: "10px 12px", borderRadius: "8px", border: "1px solid rgba(154,103,0,0.45)", background: "rgba(255,248,197,0.35)", marginBottom: "12px", fontSize: "12px" },
			stats: { display: "flex", flexWrap: "wrap", gap: "12px", marginBottom: "10px", fontSize: "12px" },
			badge: (bg, fg) => ({ display: "inline-block", padding: "1px 8px", borderRadius: "999px", background: bg, color: fg, fontSize: "11px", marginRight: "6px" }),
		};

		function AgentBoosterSettingsPage(props) {
			if (props && props.view === "summary") {
				return SUMMARY_TEXT;
			}
			const api = props && props.api;
			const [tab, setTab] = useState("mode");
			const [snapshot, setSnapshot] = useState(null);
			const [error, setError] = useState("");
			const [toast, setToast] = useState("");
			const [draftLayers, setDraftLayers] = useState({ conversation: "", session: "", project: "", system: "" });
			const [decisionFilter, setDecisionFilter] = useState("all");
			const [severityFilter, setSeverityFilter] = useState("all");
			const [queryFilter, setQueryFilter] = useState("");
			const [verifyResult, setVerifyResult] = useState(null);

			const flash = useCallback((msg) => {
				setToast(msg);
				setTimeout(() => setToast(""), 2400);
			}, []);

			const load = useCallback(async () => {
				if (!api) return;
				try {
					setError("");
					const data = await api.getSnapshot({
						decision: decisionFilter,
						severity: severityFilter,
						query: queryFilter,
					});
					setSnapshot(data);
					const layers = (data && data.constraints && data.constraints.layers) || {};
					setDraftLayers({
						conversation: (layers.conversation || []).join("\n"),
						session: (layers.session || []).join("\n"),
						project: (layers.project || []).join("\n"),
						system: (layers.system || []).join("\n"),
					});
				} catch (err) {
					setError(err && err.message ? err.message : String(err));
				}
			}, [api, decisionFilter, severityFilter, queryFilter]);

			useEffect(() => {
				load();
			}, [load]);

			async function handleSetMode(modeId) {
				try {
					await api.setMode(modeId);
					flash(`已切换为 ${modeId} 模式`);
					await load();
				} catch (err) {
					setError(err && err.message ? err.message : String(err));
				}
			}

			async function handleSaveConstraints() {
				const layers = {};
				for (const l of LAYERS) {
					layers[l.id] = (draftLayers[l.id] || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
				}
				try {
					await api.saveConstraints(layers);
					flash("已保存四层约束");
					await load();
				} catch (err) {
					setError(err && err.message ? err.message : String(err));
				}
			}

			async function handleSetEnforcement(nextEnforcement) {
				try {
					await api.setEnforcement(nextEnforcement);
					flash(`已切换策略为 ${nextEnforcement}`);
					await load();
				} catch (err) {
					setError(err && err.message ? err.message : String(err));
				}
			}

			async function handleToggleKillSwitch(nextDisabled) {
				try {
					await api.setKillSwitch(nextDisabled);
					flash(nextDisabled ? "已开启应急暂停" : "已恢复运行");
					await load();
				} catch (err) {
					setError(err && err.message ? err.message : String(err));
				}
			}

			async function handleVerifyChain() {
				try {
					const res = await api.verifyAuditChain();
					setVerifyResult(res);
					flash(res && res.valid ? "哈希链校验通过" : "检测到哈希链异常");
				} catch (err) {
					setError(err && err.message ? err.message : String(err));
				}
			}

			async function handleResolve(id, status, chosenOption, reason) {
				try {
					await api.resolveDecision(id, status, chosenOption || null, reason || null);
					flash(`已处理裁决项 ${id}`);
					await load();
				} catch (err) {
					setError(err && err.message ? err.message : String(err));
				}
			}

			const activeMode = (snapshot && snapshot.config && snapshot.config.mode) || "approval";
			const activeEnforcement = (snapshot && snapshot.config && snapshot.config.enforcement) || "enforce";
			const isDisabled = Boolean(snapshot && snapshot.config && snapshot.config.disabled);
			const queueItems = (snapshot && snapshot.queue && snapshot.queue.items) || [];
			const audit = (snapshot && snapshot.audit) || { total: 0, malformedLines: 0, counts: { decisions: {} }, entries: [] };

			return h("div", { style: styles.wrap },
				h("div", { style: styles.header },
					h("div", null,
						h("h2", { style: styles.title }, "Agent Booster 自动评审推进器"),
						h("div", { style: styles.muted },
							snapshot ? `状态目录：${snapshot.stateDir} ｜ 当前模式：${activeMode}` : "正在连接本地状态层…"
						)
					),
					h("div", { style: { display: "flex", gap: "8px", alignItems: "center" } },
						toast ? h("span", { style: styles.badge("#dafbe1", "#1a7f37") }, toast) : null,
						h("button", { type: "button", style: styles.btn(false), onClick: load }, "刷新")
					)
				),
				error ? h("div", { style: styles.notice },
					`暂无法读取宿主状态接口（${error}）。若当前 DSH 版本未启用插件 HTTP/Remote 通道，可在仓库目录运行 npm run ui:preview 打开 http://127.0.0.1:4780。`
				) : null,
				h("div", { style: styles.tabRow },
					TABS.map((t) =>
						h("button", {
							key: t.id,
							type: "button",
							style: styles.btn(tab === t.id),
							onClick: () => setTab(t.id),
						}, t.label)
					)
				),
				tab === "mode" ? h("div", { style: styles.panel },
					h("div", { style: styles.grid },
						MODES.map((m) =>
							h("button", {
								key: m.id,
								type: "button",
								style: styles.modeCard(activeMode === m.id),
								onClick: () => handleSetMode(m.id),
							},
								h("div", { style: { fontWeight: 600, marginBottom: "4px" } }, m.title),
								h("div", { style: styles.muted }, m.desc)
							)
						)
					),
					h("div", { style: { display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "12px", alignItems: "center" } },
						h("span", { style: styles.muted }, "执行策略："),
						h("button", { type: "button", style: styles.btn(activeEnforcement === "enforce"), onClick: () => handleSetEnforcement("enforce") }, "enforce（强制）"),
						h("button", { type: "button", style: styles.btn(activeEnforcement === "audit"), onClick: () => handleSetEnforcement("audit") }, "audit（演练）"),
						h("button", { type: "button", style: styles.btn(isDisabled), onClick: () => handleToggleKillSwitch(!isDisabled) }, isDisabled ? "恢复运行（关闭应急暂停）" : "应急暂停（Kill Switch）")
					)
				) : null,
				tab === "constraints" ? h("div", { style: styles.panel },
					LAYERS.map((l) =>
						h("div", { key: l.id },
							h("div", { style: { fontWeight: 600, marginBottom: "4px" } }, l.label),
							h("textarea", {
								value: draftLayers[l.id] || "",
								onChange: (e) => setDraftLayers((prev) => ({ ...prev, [l.id]: e.target.value })),
								style: styles.textarea,
								placeholder: "每行一条规则…",
							})
						)
					),
					h("button", { type: "button", style: styles.btn(true), onClick: handleSaveConstraints }, "保存四层约束")
				) : null,
				tab === "queue" ? h("div", { style: styles.panel },
					queueItems.length === 0
						? h("div", { style: styles.muted }, "当前没有延迟人工裁决项。")
						: queueItems.map((item) =>
							h("div", { key: item.id, style: { ...styles.panel, marginBottom: "8px" } },
								h("div", { style: { marginBottom: "4px" } },
									h("span", { style: styles.badge(item.status === "approved" ? "#dafbe1" : item.status === "rejected" ? "#ffebe9" : "#fff8c5", item.status === "approved" ? "#1a7f37" : item.status === "rejected" ? "#cf222e" : "#9a6700") }, item.status),
									h("strong", null, item.id)
								),
								h("div", { style: { marginBottom: "4px" } }, item.question),
								h("div", { style: { ...styles.muted, marginBottom: "8px" } },
									`阻塞项：${item.blocks || "未标注"}${item.recommendation ? ` ｜ 建议：${item.recommendation}` : ""}`
								),
								h("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px" } },
									(item.options || []).map((opt) =>
										h("button", {
											key: opt,
											type: "button",
											style: styles.btn(false),
											onClick: () => handleResolve(item.id, "approved", opt),
										}, `采用：${opt}`)
									),
									h("button", {
										type: "button",
										style: styles.btn(false),
										onClick: () => handleResolve(item.id, "rejected", null),
									}, "拒绝"),
									h("button", {
										type: "button",
										style: styles.btn(false),
										onClick: () => handleResolve(item.id, "waived", null, "Operator waived from settings UI"),
									}, "豁免（waive）")
								)
							)
						)
				) : null,
				tab === "audit" ? h("div", { style: styles.panel },
					h("div", { style: styles.stats },
						h("span", null, `总记录：${audit.total}`),
						h("span", { style: { color: "#1a7f37" } }, `allow：${(audit.counts.decisions && audit.counts.decisions.allow) || 0}`),
						h("span", { style: { color: "#cf222e" } }, `deny：${(audit.counts.decisions && audit.counts.decisions.deny) || 0}`),
						h("span", null, `异常行：${audit.malformedLines}`)
					),
					h("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "10px" } },
						h("select", { value: decisionFilter, onChange: (e) => setDecisionFilter(e.target.value) },
							h("option", { value: "all" }, "全部裁决"),
							h("option", { value: "allow" }, "allow"),
							h("option", { value: "deny" }, "deny")
						),
						h("select", { value: severityFilter, onChange: (e) => setSeverityFilter(e.target.value) },
							h("option", { value: "all" }, "全部严重度"),
							h("option", { value: "info" }, "info"),
							h("option", { value: "nit" }, "nit"),
							h("option", { value: "concern" }, "concern"),
							h("option", { value: "blocker" }, "blocker")
						),
						h("input", {
							type: "search",
							placeholder: "搜索工具名/摘要…",
							value: queryFilter,
							onChange: (e) => setQueryFilter(e.target.value),
						}),
						h("button", { type: "button", style: styles.btn(false), onClick: load }, "筛选"),
						h("button", { type: "button", style: styles.btn(false), onClick: handleVerifyChain }, "校验哈希链"),
						verifyResult ? h("span", { style: styles.badge(verifyResult.valid ? "#dafbe1" : "#ffebe9", verifyResult.valid ? "#1a7f37" : "#cf222e") }, verifyResult.valid ? `哈希链完整 (${verifyResult.verified}/${verifyResult.total})` : `检测到异常 (${verifyResult.tampered.length})`) : null
					),
					audit.entries.length === 0
						? h("div", { style: styles.muted }, "暂无匹配的审计记录。")
						: h("table", { style: styles.table },
							h("thead", null,
								h("tr", null,
									h("th", { style: styles.th }, "时间"),
									h("th", { style: styles.th }, "裁决 / 动作"),
									h("th", { style: styles.th }, "严重度"),
									h("th", { style: styles.th }, "工具 / 模式"),
									h("th", { style: styles.th }, "脱敏摘要")
								)
							),
							h("tbody", null,
								audit.entries.map((r, idx) =>
									h("tr", { key: `${r.timestamp || "t"}-${idx}` },
										h("td", { style: styles.td }, r.timestamp || "-"),
										h("td", { style: styles.td }, `${r.decision} / ${r.action || "-"}`),
										h("td", { style: styles.td }, r.severity || "-"),
										h("td", { style: styles.td }, `${r.toolName || "-"} (${r.mode || "-"})`),
										h("td", { style: styles.td }, r.guardianSummary || r.advisorSummary || "")
									)
								)
							)
						)
				) : null
			);
		}


		function mountDshFloatingDrawer(api) {
			if (typeof document === "undefined" || !document.body) return () => {};
			let disposed = false;
			let open = false;
			let minimized = false;
			let busy = false;
			let snapshot = null;
			let lastNudge = null;
			let activeSession = "";
			try {
				const qs = new URLSearchParams((typeof window !== "undefined" && window.location && window.location.search) || "");
				activeSession = qs.get("sessionKey") || qs.get("session") || qs.get("sessionId") || "";
			} catch {
				activeSession = "";
			}
			try {
				if (typeof window !== "undefined" && window.localStorage) {
					minimized = window.localStorage.getItem("ab-dsh-fab-minimized") === "1";
				}
			} catch {
				minimized = false;
			}

			const existing = document.querySelector(".ab-dsh-fab-root");
			if (existing) existing.remove();

			const makeEl = (tag, styleText, text) => {
				const node = document.createElement(tag);
				if (styleText) node.style.cssText = styleText;
				if (text !== undefined && text !== null) node.textContent = String(text);
				return node;
			};

			const root = makeEl("div", "position:fixed;right:20px;bottom:20px;z-index:9990;display:flex;flex-direction:column;align-items:flex-end;gap:10px;font-family:inherit;");
			root.className = "ab-dsh-fab-root";
			root.setAttribute("data-plugin-id", "agent-booster-review");

			const fabGroup = makeEl("div", "display:inline-flex;align-items:center;gap:6px;");
			const minimizeBtn = makeEl("button", "width:24px;height:24px;padding:0;border-radius:999px;border:1px solid rgba(128,128,128,.35);background:var(--bg-elevated,#fff);color:var(--fg,#57606a);font-size:13px;line-height:1;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.14);", "›");
			minimizeBtn.type = "button";
			minimizeBtn.title = "收起悬浮按钮到侧边";
			minimizeBtn.setAttribute("aria-label", "收起悬浮按钮到侧边");

			const fab = makeEl("button", "position:relative;width:46px;height:46px;border-radius:999px;border:1px solid rgba(255,255,255,.25);background:#0969da;color:#fff;font-size:13px;font-weight:700;cursor:pointer;box-shadow:0 6px 20px rgba(9,105,218,.35);", "AB");
			fab.type = "button";
			fab.title = "Agent Booster 会话评审记录";
			const badge = makeEl("span", "position:absolute;top:-4px;right:-4px;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:#cf222e;color:#fff;font-size:11px;line-height:18px;text-align:center;font-weight:600;display:none;");
			badge.hidden = true;
			fab.appendChild(badge);
			fabGroup.appendChild(minimizeBtn);
			fabGroup.appendChild(fab);

			const restoreTab = makeEl("button", "position:fixed;right:0;bottom:28px;padding:8px 6px;border-radius:8px 0 0 8px;border:1px solid rgba(255,255,255,.25);border-right:none;background:rgba(9,105,218,.9);color:#fff;font-size:11px;font-weight:700;cursor:pointer;box-shadow:-2px 4px 14px rgba(9,105,218,.28);writing-mode:vertical-rl;letter-spacing:1px;display:none;", "AB");
			restoreTab.type = "button";
			restoreTab.title = "展开 Agent Booster 悬浮按钮";
			restoreTab.setAttribute("aria-label", "展开 Agent Booster 悬浮按钮");

			const drawer = makeEl("aside", "width:min(380px,calc(100vw - 32px));max-height:min(72vh,600px);display:none;flex-direction:column;border-radius:12px;border:1px solid rgba(128,128,128,.3);background:var(--bg-elevated,#fff);color:var(--fg,#1f2328);box-shadow:0 16px 40px rgba(0,0,0,.2);overflow:hidden;");
			drawer.hidden = true;
			const header = makeEl("div", "display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-bottom:1px solid rgba(128,128,128,.2);");
			header.appendChild(makeEl("strong", "font-size:14px;", "Agent Booster 会话评审"));
			const closeBtn = makeEl("button", "padding:4px 10px;border-radius:6px;border:1px solid rgba(128,128,128,.35);background:transparent;color:inherit;cursor:pointer;font-size:12px;", "收起");
			closeBtn.type = "button";
			header.appendChild(closeBtn);
			const body = makeEl("div", "display:flex;flex-direction:column;gap:8px;padding:12px 14px;overflow-y:auto;font-size:12px;");
			drawer.appendChild(header);
			drawer.appendChild(body);
			root.appendChild(drawer);
			root.appendChild(fabGroup);
			root.appendChild(restoreTab);
			document.body.appendChild(root);

			const syncVisibility = () => {
				if (minimized) open = false;
				drawer.hidden = !open;
				drawer.style.display = open ? "flex" : "none";
				fabGroup.hidden = minimized;
				fabGroup.style.display = minimized ? "none" : "inline-flex";
				restoreTab.hidden = !minimized;
				restoreTab.style.display = minimized ? "block" : "none";
			};

			const setMinimized = (next) => {
				minimized = Boolean(next);
				try {
					if (typeof window !== "undefined" && window.localStorage) {
						window.localStorage.setItem("ab-dsh-fab-minimized", minimized ? "1" : "0");
					}
				} catch {
					// Ignore storage failures.
				}
				syncVisibility();
			};

			const updateBadge = () => {
				const cfg = (snapshot && snapshot.config) || {};
				const pending = ((snapshot && snapshot.queue && snapshot.queue.items) || []).filter((i) => i.status === "pending").length;
				if (cfg.disabled) { badge.textContent = "!"; badge.hidden = false; badge.style.display = "inline-block"; }
				else if (pending > 0) { badge.textContent = String(pending); badge.hidden = false; badge.style.display = "inline-block"; }
				else { badge.hidden = true; badge.style.display = "none"; }
			};

			const render = () => {
				body.textContent = "";
				const cfg = (snapshot && snapshot.config) || {};
				const select = makeEl("select", "padding:6px 8px;border-radius:6px;border:1px solid rgba(128,128,128,.35);background:transparent;color:inherit;");
				const allOpt = makeEl("option", "", "全部会话");
				allOpt.value = "";
				if (!activeSession) allOpt.selected = true;
				select.appendChild(allOpt);
				for (const k of (snapshot && snapshot.sessions) || []) {
					const opt = makeEl("option", "", k);
					opt.value = k;
					if (activeSession === k) opt.selected = true;
					select.appendChild(opt);
				}
				select.onchange = () => { activeSession = select.value; refresh(); };
				body.appendChild(select);

				body.appendChild(makeEl("div", "opacity:0.8;", `模式：${cfg.disabled ? "已急停" : cfg.mode || "-"} · 自动驱动：${cfg.autoDrive === false ? "关" : "开"}`));

				const btnRow = makeEl("div", "display:flex;gap:8px;flex-wrap:wrap;");
				const nudgeBtn = makeEl("button", "padding:6px 12px;border-radius:6px;border:1px solid #0969da;background:#0969da;color:#fff;cursor:pointer;font-size:12px;", "触发自动回复推进");
				nudgeBtn.type = "button";
				nudgeBtn.disabled = busy;
				nudgeBtn.onclick = async () => {
					if (busy) return;
					busy = true;
					render();
					try {
						lastNudge = await api.nudgeSession({ sessionKey: activeSession || null });
						await refresh();
					} finally {
						busy = false;
						if (!disposed) render();
					}
				};
				const refBtn = makeEl("button", "padding:6px 12px;border-radius:6px;border:1px solid rgba(128,128,128,.35);background:transparent;color:inherit;cursor:pointer;font-size:12px;", "刷新");
				refBtn.type = "button";
				refBtn.onclick = () => refresh();
				btnRow.appendChild(nudgeBtn);
				btnRow.appendChild(refBtn);
				body.appendChild(btnRow);

				if (lastNudge && lastNudge.message) {
					const box = makeEl("div", "padding:8px 10px;border-radius:8px;border:1px solid #0969da;background:rgba(9,105,218,.08);display:flex;flex-direction:column;gap:4px;");
					box.appendChild(makeEl("strong", "", lastNudge.sent ? "已注入自动回复" : `待发送（${lastNudge.reason}）`));
					box.appendChild(makeEl("div", "opacity:0.85;", lastNudge.message));
					body.appendChild(box);
				}

				const entries = (snapshot && snapshot.audit && snapshot.audit.entries) || [];
				if (entries.length === 0) {
					body.appendChild(makeEl("p", "opacity:0.7;margin:4px 0;", "当前会话暂无评审记录。"));
				} else {
					for (const rec of entries.slice(0, 20)) {
						const row = makeEl("div", "padding:8px 10px;border-radius:8px;border:1px solid rgba(128,128,128,.25);display:flex;flex-direction:column;gap:2px;");
						row.appendChild(makeEl("strong", "", `${rec.decision || "-"} / ${rec.action || "-"} · ${rec.severity || rec.riskLevel || "-"}`));
						const summary = rec.advisorSummary || rec.guardianSummary || rec.toolName || "";
						if (summary) row.appendChild(makeEl("div", "opacity:0.8;", summary));
						body.appendChild(row);
					}
				}
			};

			const refresh = async () => {
				if (disposed) return;
				try {
					snapshot = await api.getSnapshot({ sessionKey: activeSession || undefined, limit: 30 });
					if (!disposed) { updateBadge(); render(); }
				} catch (err) {
					if (!disposed) {
						body.textContent = "";
						body.appendChild(makeEl("p", "opacity:0.7;", `加载失败：${err && err.message ? err.message : String(err)}`));
					}
				}
			};

			fab.onclick = () => { open = !open; syncVisibility(); if (open) refresh(); };
			closeBtn.onclick = () => { open = false; syncVisibility(); };
			minimizeBtn.onclick = () => setMinimized(true);
			restoreTab.onclick = () => { setMinimized(false); open = true; syncVisibility(); refresh(); };
			const onKeyDown = (ev) => {
				if (ev && ev.key === "Escape" && open) { open = false; syncVisibility(); }
			};
			document.addEventListener("keydown", onKeyDown);
			syncVisibility();
			refresh();
			return () => { disposed = true; document.removeEventListener("keydown", onKeyDown); root.remove(); };
		}

		function registerIntoSlot(slots, disposers, descriptor, component) {
			if (!slots || typeof slots.register !== "function") return;
			const doRegister = () => {
				try {
					const d = slots.register(descriptor, component);
					if (typeof d === "function") {
						disposers.push(d);
						return d;
					}
					if (d && typeof d.dispose === "function") {
						const fn = () => d.dispose();
						disposers.push(fn);
						return fn;
					}
				} catch {
					// Slot name or contract not present in this DSH release — skip safely.
				}
				return () => {};
			};

			// Preferred DSH 0.3.x / 0.4.x contract: wait for the target slot declaration.
			if (typeof slots.inject === "function") {
				try {
					const d = slots.inject(descriptor.name, doRegister);
					if (typeof d === "function") disposers.push(d);
					else if (d && typeof d.dispose === "function") disposers.push(() => d.dispose());
					return;
				} catch {
					// Fall back to direct register on older slot hosts.
				}
			}
			doRegister();
		}

		const inject = ["slots"];

		function apply(ctx) {
			const disposers = [];
			const api = createClientTransport(ctx);
			const slots = ctx.slots || (typeof ctx.get === "function" ? ctx.get("slots") : null);

			const sharedProps = () => ({ api });

			// 1. Settings → Navigation section (real DSH 0.2.x / 0.3.x / 0.4.x slot).
			registerIntoSlot(slots, disposers, {
				name: "settings.section",
				id: "agent-booster",
				order: 60,
				label: () => "Agent Booster",
				inject: sharedProps,
			}, AgentBoosterSettingsPage);

			// 2. Plugins page item card (real DSH 0.4.x slot; supports view="summary").
			registerIntoSlot(slots, disposers, {
				name: "plugins.item",
				id: "agent-booster",
				order: 60,
				label: () => "Agent Booster",
				inject: sharedProps,
			}, AgentBoosterSettingsPage);

			// 3. Persistent floating launcher icon & session review drawer (when DOM is present).
			disposers.push(mountDshFloatingDrawer(api));

			return () => {
				for (const fn of disposers) {
					try {
						fn();
					} catch {
						// ignore cleanup error
					}
				}
			};
		}

		exports.AgentBoosterSettingsPage = AgentBoosterSettingsPage;
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
