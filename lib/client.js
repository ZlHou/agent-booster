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


		function ensureDshModernStyles() {
			if (typeof document === "undefined" || !document.head) return;
			if (document.getElementById("ab-dsh-modern-style")) return;
			const style = document.createElement("style");
			style.id = "ab-dsh-modern-style";
			style.textContent = `
.ab-dsh-fab-root{--ab-bg:var(--bg-elevated,rgba(255,255,255,.92));--ab-subtle:rgba(127,127,127,.07);--ab-border:rgba(127,127,127,.24);--ab-fg:var(--fg,#18181b);--ab-muted:rgba(82,82,91,.88);position:fixed;right:20px;bottom:20px;z-index:9990;display:flex;flex-direction:column;align-items:flex-end;gap:10px;color-scheme:light dark;font-family:inherit}
.ab-dsh-fab-root[data-anchor-x="left"]{align-items:flex-start}
.ab-dsh-fab-root[data-anchor-y="top"]{flex-direction:column-reverse}
.ab-dsh-fab-group{display:inline-flex;align-items:center;gap:6px;touch-action:none;user-select:none}
.ab-dsh-fab-root[data-anchor-x="left"] .ab-dsh-fab-group{flex-direction:row-reverse}
.ab-dsh-fab-group[hidden],.ab-dsh-drawer[hidden],.ab-dsh-fab-tab[hidden],.ab-dsh-badge[hidden],.ab-dsh-live[hidden]{display:none!important}
.ab-dsh-fab{position:relative;display:inline-flex;align-items:center;justify-content:center;width:50px;height:50px;padding:0;border-radius:999px;border:1px solid rgba(255,255,255,.28);background:linear-gradient(145deg,#3b82f6 0%,#2563eb 52%,#1d4ed8 100%);color:#fff;font-size:12px;font-weight:700;cursor:grab;touch-action:none;user-select:none;box-shadow:0 8px 24px rgba(37,99,235,.36),0 2px 6px rgba(15,23,42,.18),inset 0 1px 0 rgba(255,255,255,.35)}
.ab-dsh-fab:hover{background:linear-gradient(145deg,#2563eb 0%,#1d4ed8 60%,#1e40af 100%)}
.ab-dsh-fab:active,.ab-dsh-fab[data-dragging="true"]{cursor:grabbing}
.ab-dsh-fab-dot{position:absolute;left:2px;bottom:2px;width:10px;height:10px;border-radius:999px;border:2px solid #fff;background:#22c55e;box-shadow:0 1px 3px rgba(0,0,0,.25)}
.ab-dsh-fab-dot[data-state="paused"]{background:#ef4444}
.ab-dsh-fab-dot[data-state="audit"]{background:#f59e0b}
.ab-dsh-badge{position:absolute;top:-4px;right:-4px;min-width:19px;height:19px;padding:0 5px;border-radius:999px;border:2px solid #fff;background:#dc2626;color:#fff;font-size:10.5px;line-height:15px;text-align:center;font-weight:700}
.ab-dsh-fab-min{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border-radius:999px;border:1px solid var(--ab-border);background:var(--ab-bg);color:var(--ab-muted);font-size:14px;line-height:1;cursor:pointer;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);box-shadow:0 3px 10px rgba(15,23,42,.14)}
.ab-dsh-fab-tab{position:fixed;right:0;bottom:28px;padding:10px 7px;border-radius:10px 0 0 10px;border:1px solid rgba(255,255,255,.28);border-right:none;background:linear-gradient(180deg,rgba(37,99,235,.94),rgba(29,78,216,.94));color:#fff;font-size:11px;font-weight:700;cursor:pointer;writing-mode:vertical-rl;letter-spacing:1.5px;box-shadow:-3px 6px 18px rgba(37,99,235,.3)}
.ab-dsh-drawer{width:min(392px,calc(100vw - 24px));max-height:min(74vh,640px);display:flex;flex-direction:column;border-radius:16px;border:1px solid var(--ab-border);background:var(--ab-bg);color:var(--ab-fg);backdrop-filter:blur(16px) saturate(140%);-webkit-backdrop-filter:blur(16px) saturate(140%);box-shadow:0 20px 50px rgba(15,23,42,.22),0 4px 12px rgba(15,23,42,.08),inset 0 1px 0 rgba(255,255,255,.35);overflow:hidden;transform-origin:bottom right}
.ab-dsh-fab-root[data-anchor-x="left"] .ab-dsh-drawer{transform-origin:bottom left}
.ab-dsh-fab-root[data-anchor-y="top"] .ab-dsh-drawer{transform-origin:top right}
.ab-dsh-fab-root[data-anchor-x="left"][data-anchor-y="top"] .ab-dsh-drawer{transform-origin:top left}
.ab-dsh-drawer-hd{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--ab-border);background:rgba(127,127,127,.04)}
.ab-dsh-drawer-body{display:flex;flex-direction:column;gap:10px;padding:12px 14px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;font-size:12px}
.ab-dsh-sec{display:flex;flex-direction:column;gap:10px;padding:11px 12px;border-radius:12px;border:1px solid var(--ab-border);background:var(--ab-subtle)}
.ab-dsh-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.ab-dsh-toggles{display:grid;grid-template-columns:1fr 1fr;gap:8px 12px;padding-top:2px}
.ab-dsh-toggle{display:inline-flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;cursor:pointer;user-select:none}
.ab-dsh-switch{appearance:none;-webkit-appearance:none;position:relative;flex:0 0 auto;width:32px;height:18px;margin:0;border-radius:999px;background:rgba(113,113,122,.34);cursor:pointer}
.ab-dsh-switch::before{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:999px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25)}
.ab-dsh-switch:checked{background:#2563eb}
.ab-dsh-switch:checked::before{transform:translateX(14px)}
.ab-dsh-switch-danger:checked{background:#dc2626}
.ab-dsh-inp,.ab-dsh-sel{padding:6px 9px;border-radius:9px;border:1px solid var(--ab-border);background:var(--ab-bg);color:inherit;font-size:12px;font-family:inherit}
.ab-dsh-btn{display:inline-flex;align-items:center;justify-content:center;min-height:30px;padding:5px 11px;border-radius:9px;border:1px solid var(--ab-border);background:var(--ab-bg);color:inherit;cursor:pointer;font-size:12px;font-weight:500}
.ab-dsh-btn-pri{border-color:#2563eb;background:linear-gradient(135deg,#2563eb,#1d4ed8);color:#fff;box-shadow:0 2px 8px rgba(37,99,235,.28)}
.ab-dsh-btn-ghost{border-color:transparent;background:transparent;color:var(--ab-muted);padding:4px 8px;min-height:28px}
.ab-dsh-pill{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(113,113,122,.12);color:inherit}
.ab-dsh-pill-allow{color:#15803d;background:rgba(22,163,74,.12)}
.ab-dsh-pill-deny{color:#b91c1c;background:rgba(220,38,38,.14)}
.ab-dsh-pill-warn{color:#b45309;background:rgba(217,119,6,.14)}
.ab-dsh-pill-info{color:#1d4ed8;background:rgba(37,99,235,.12)}
.ab-dsh-card{padding:9px 11px;border-radius:10px;border:1px solid var(--ab-border);background:rgba(255,255,255,.55);display:flex;flex-direction:column;gap:5px}
.ab-dsh-live{padding:6px 10px;border-radius:8px;font-size:11.5px;color:#1d4ed8;background:rgba(37,99,235,.09);border:1px solid rgba(37,99,235,.22)}
.ab-dsh-hint{margin:0;font-size:11px;opacity:.72}
.ab-dsh-fab:focus-visible,.ab-dsh-fab-min:focus-visible,.ab-dsh-fab-tab:focus-visible,.ab-dsh-btn:focus-visible,.ab-dsh-inp:focus-visible,.ab-dsh-sel:focus-visible,.ab-dsh-switch:focus-visible{outline:2px solid #2563eb;outline-offset:2px}
@media (prefers-reduced-motion:no-preference){
.ab-dsh-fab,.ab-dsh-btn,.ab-dsh-switch,.ab-dsh-switch::before{transition:transform 160ms cubic-bezier(.22,1,.36,1),background-color 160ms ease,border-color 160ms ease,box-shadow 180ms ease}
.ab-dsh-fab:hover{transform:translateY(-1px) scale(1.03)}
.ab-dsh-fab:active{transform:scale(.96)}
.ab-dsh-drawer:not([hidden]){animation:ab-dsh-in 180ms cubic-bezier(.22,1,.36,1) both}
}
@keyframes ab-dsh-in{from{opacity:0;transform:translateY(8px) scale(.97)}to{opacity:1;transform:translateY(0) scale(1)}}
`;
			document.head.appendChild(style);
		}

		function createDshShieldSvg() {
			if (typeof document === "undefined" || typeof document.createElementNS !== "function") return null;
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
			svg.appendChild(shield);
			svg.appendChild(bolt);
			return svg;
		}

		function dshPillClass(val) {
			const v = String(val || "").toLowerCase();
			if (v === "allow" || v === "approve" || v === "pass") return "ab-dsh-pill ab-dsh-pill-allow";
			if (v === "deny" || v === "block" || v === "reject" || v === "critical") return "ab-dsh-pill ab-dsh-pill-deny";
			if (v === "warn" || v === "warning" || v === "defer" || v === "ask" || v === "high") return "ab-dsh-pill ab-dsh-pill-warn";
			if (v === "info" || v === "audit") return "ab-dsh-pill ab-dsh-pill-info";
			return "ab-dsh-pill";
		}

		function mountDshFloatingDrawer(api) {
			if (typeof document === "undefined" || !document.body) return () => {};
			ensureDshModernStyles();
			let disposed = false;
			let open = false;
			let minimized = false;
			let busy = false;
			let snapshot = null;
			let lastNudge = null;
			let liveTimer = null;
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

			const makeEl = (tag, className, text) => {
				const node = document.createElement(tag);
				if (className) node.className = className;
				if (text !== undefined && text !== null) node.textContent = String(text);
				return node;
			};

			const root = makeEl("div", "ab-dsh-fab-root");
			root.setAttribute("data-plugin-id", "agent-booster-review");
			root.setAttribute("data-anchor-x", "right");
			root.setAttribute("data-anchor-y", "bottom");

			const fabGroup = makeEl("div", "ab-dsh-fab-group");
			const minimizeBtn = makeEl("button", "ab-dsh-fab-min", "›");
			minimizeBtn.type = "button";
			minimizeBtn.title = "收起悬浮按钮到侧边";
			minimizeBtn.setAttribute("aria-label", "收起悬浮按钮到侧边");

			const fab = makeEl("button", "ab-dsh-fab");
			fab.type = "button";
			fab.title = "Agent Booster 会话评审（拖动调整位置，双击复位，Shift+方向键微调）";
			fab.setAttribute("aria-label", "打开 Agent Booster 会话评审面板");
			fab.setAttribute("aria-haspopup", "dialog");
			fab.setAttribute("aria-expanded", "false");
			fab.setAttribute("aria-controls", "ab-dsh-drawer");
			const svgIcon = createDshShieldSvg();
			if (svgIcon) fab.appendChild(svgIcon);
			else fab.textContent = "AB";

			const statusDot = makeEl("span", "ab-dsh-fab-dot");
			statusDot.setAttribute("aria-hidden", "true");
			statusDot.setAttribute("data-state", "active");
			fab.appendChild(statusDot);

			const badge = makeEl("span", "ab-dsh-badge");
			badge.hidden = true;
			badge.setAttribute("aria-hidden", "true");
			fab.appendChild(badge);
			fabGroup.appendChild(minimizeBtn);
			fabGroup.appendChild(fab);

			const restoreTab = makeEl("button", "ab-dsh-fab-tab", "AB");
			restoreTab.type = "button";
			restoreTab.title = "展开 Agent Booster 悬浮按钮";
			restoreTab.setAttribute("aria-label", "展开 Agent Booster 悬浮按钮");

			const drawer = makeEl("aside", "ab-dsh-drawer");
			drawer.id = "ab-dsh-drawer";
			drawer.hidden = true;
			drawer.setAttribute("role", "dialog");
			drawer.setAttribute("aria-modal", "false");
			drawer.setAttribute("aria-labelledby", "ab-dsh-drawer-title");

			const header = makeEl("div", "ab-dsh-drawer-hd");
			const titleGroup = makeEl("div", "");
			titleGroup.style.cssText = "display:flex;align-items:center;gap:8px;";
			const titleEl = makeEl("strong", "", "Agent Booster 评审");
			titleEl.id = "ab-dsh-drawer-title";
			titleEl.style.fontSize = "14px";
			const modePill = makeEl("span", "ab-dsh-pill ab-dsh-pill-info", "progression");
			titleGroup.appendChild(titleEl);
			titleGroup.appendChild(modePill);
			const closeBtn = makeEl("button", "ab-dsh-btn ab-dsh-btn-ghost", "收起");
			closeBtn.type = "button";
			closeBtn.setAttribute("aria-label", "关闭评审面板");
			header.appendChild(titleGroup);
			header.appendChild(closeBtn);

			const liveBar = makeEl("div", "ab-dsh-live");
			liveBar.setAttribute("role", "status");
			liveBar.setAttribute("aria-live", "polite");
			liveBar.hidden = true;

			const body = makeEl("div", "ab-dsh-drawer-body");
			drawer.appendChild(header);
			drawer.appendChild(body);
			root.appendChild(drawer);
			root.appendChild(fabGroup);
			root.appendChild(restoreTab);
			document.body.appendChild(root);

			const announce = (msg) => {
				if (liveTimer) clearTimeout(liveTimer);
				const m = String(msg || "");
				if (!m) { liveBar.hidden = true; liveBar.textContent = ""; return; }
				liveBar.textContent = m;
				liveBar.hidden = false;
				liveTimer = setTimeout(() => {
					if (disposed) return;
					liveBar.hidden = true;
					liveBar.textContent = "";
				}, 2600);
			};

			const updateAnchorAttrs = () => {
				const vw = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
				const vh = typeof window !== "undefined" ? window.innerHeight || 720 : 720;
				const rect = fabGroup.getBoundingClientRect ? fabGroup.getBoundingClientRect() : null;
				if (!rect || (!rect.left && !rect.top && !rect.right && !rect.bottom)) return;
				const cx = rect.left + (rect.width || 0) / 2;
				const cy = rect.top + (rect.height || 0) / 2;
				root.setAttribute("data-anchor-x", cx < vw / 2 ? "left" : "right");
				root.setAttribute("data-anchor-y", cy < vh / 2 ? "top" : "bottom");
			};

			const syncVisibility = (restoreFocus = false) => {
				if (minimized) open = false;
				drawer.hidden = !open;
				drawer.style.display = open ? "flex" : "none";
				fab.setAttribute("aria-expanded", open ? "true" : "false");
				fabGroup.hidden = minimized;
				fabGroup.style.display = minimized ? "none" : "inline-flex";
				restoreTab.hidden = !minimized;
				restoreTab.style.display = minimized ? "block" : "none";
				if (open) updateAnchorAttrs();
				if (restoreFocus) {
					const target = minimized ? restoreTab : fab;
					if (target && typeof target.focus === "function") target.focus();
				}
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
				syncVisibility(true);
			};

			const updateBadge = () => {
				const cfg = (snapshot && snapshot.config) || {};
				const pending = ((snapshot && snapshot.queue && snapshot.queue.items) || []).filter((i) => i.status === "pending").length;
				modePill.textContent = cfg.mode || "progression";
				if (cfg.disabled) {
					statusDot.setAttribute("data-state", "paused");
					badge.textContent = "!";
					badge.hidden = false;
				} else if (pending > 0) {
					statusDot.setAttribute("data-state", cfg.enforcement === "audit" ? "audit" : "active");
					badge.textContent = String(pending);
					badge.hidden = false;
				} else {
					statusDot.setAttribute("data-state", cfg.enforcement === "audit" ? "audit" : "active");
					badge.hidden = true;
				}
			};

			const render = () => {
				body.textContent = "";
				body.appendChild(liveBar);
				const cfg = (snapshot && snapshot.config) || {};
				const select = makeEl("select", "ab-dsh-sel");
				select.setAttribute("aria-label", "选择当前会话");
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

				const ctrlSection = makeEl("div", "ab-dsh-sec");
				const ctrlGrid = makeEl("div", "ab-dsh-grid");

				const modeWrap = makeEl("label", "");
				modeWrap.style.cssText = "display:flex;flex-direction:column;gap:4px;font-size:11px;font-weight:600;";
				modeWrap.appendChild(makeEl("span", "", "运行模式"));
				const modeSel = makeEl("select", "ab-dsh-sel");
				for (const m of MODES) {
					const opt = makeEl("option", "", m.id);
					opt.value = m.id;
					if (cfg.mode === m.id) opt.selected = true;
					modeSel.appendChild(opt);
				}
				modeSel.onchange = async () => {
					await api.setMode(modeSel.value);
					announce(`已切换模式为 ${modeSel.value}`);
					await refresh();
				};
				modeWrap.appendChild(modeSel);

				const enfWrap = makeEl("label", "");
				enfWrap.style.cssText = "display:flex;flex-direction:column;gap:4px;font-size:11px;font-weight:600;";
				enfWrap.appendChild(makeEl("span", "", "执行策略"));
				const enfSel = makeEl("select", "ab-dsh-sel");
				for (const [val, label] of [["enforce", "enforce（拦截）"], ["audit", "audit（演练）"]]) {
					const opt = makeEl("option", "", label);
					opt.value = val;
					if (cfg.enforcement === val) opt.selected = true;
					enfSel.appendChild(opt);
				}
				enfSel.onchange = async () => {
					await api.setEnforcement(enfSel.value);
					announce(`已切换策略为 ${enfSel.value}`);
					await refresh();
				};
				enfWrap.appendChild(enfSel);
				ctrlGrid.appendChild(modeWrap);
				ctrlGrid.appendChild(enfWrap);
				ctrlSection.appendChild(ctrlGrid);

				const MODEL_PRESETS = [
					["", "跟随宿主默认模型"],
					["deepseek-reasoner", "deepseek-reasoner"],
					["deepseek-chat", "deepseek-chat"],
					["claude-sonnet-4-6", "claude-sonnet-4-6"],
					["gpt-5.4", "gpt-5.4"],
					["gemini-2.5-pro", "gemini-2.5-pro"],
				];
				const modelWrap = makeEl("label", "");
				modelWrap.style.cssText = "display:flex;flex-direction:column;gap:5px;font-size:11px;font-weight:600;";
				modelWrap.appendChild(makeEl("span", "", "评审所用模型"));
				const modelSel = makeEl("select", "ab-dsh-sel");
				const curModel = cfg.reviewModel || "";
				const presetSet = new Set(MODEL_PRESETS.map((p) => p[0]));
				for (const [id, label] of MODEL_PRESETS) {
					const opt = makeEl("option", "", label);
					opt.value = id;
					if (curModel === id) opt.selected = true;
					modelSel.appendChild(opt);
				}
				if (curModel && !presetSet.has(curModel)) {
					const customOpt = makeEl("option", "", `自定义：${curModel}`);
					customOpt.value = curModel;
					customOpt.selected = true;
					modelSel.appendChild(customOpt);
				}
				modelSel.onchange = async () => {
					await api.setPolicy({ reviewModel: modelSel.value });
					announce(modelSel.value ? `评审模型已设为 ${modelSel.value}` : "评审模型已改为跟随宿主默认");
					await refresh();
				};
				const modelRow = makeEl("div", "");
				modelRow.style.cssText = "display:flex;gap:6px;align-items:center;";
				const modelInput = document.createElement("input");
				modelInput.type = "text";
				modelInput.className = "ab-dsh-inp";
				modelInput.style.cssText = "flex:1;min-width:0;";
				modelInput.placeholder = "自定义模型 ID（留空跟随默认）";
				modelInput.setAttribute("aria-label", "自定义评审模型 ID");
				modelInput.value = curModel;
				const saveModelBtn = makeEl("button", "ab-dsh-btn", "应用");
				saveModelBtn.type = "button";
				saveModelBtn.onclick = async () => {
					await api.setPolicy({ reviewModel: modelInput.value.trim() });
					announce("评审模型已更新");
					await refresh();
				};
				modelRow.appendChild(modelInput);
				modelRow.appendChild(saveModelBtn);
				modelWrap.appendChild(modelSel);
				modelWrap.appendChild(modelRow);
				ctrlSection.appendChild(modelWrap);

				const toggleGrid = makeEl("div", "ab-dsh-toggles");
				for (const [key, label, val, isKill] of [
					["autoDrive", "自动回复驱动", cfg.autoDrive !== false, false],
					["autoReview", "主动介入评审", cfg.autoReview !== false, false],
					["injectInfo", "注入 info 提示", Boolean(cfg.injectInfo), false],
					["enforceBeforeToolCall", "工具前拦截门禁", Boolean(cfg.enforceBeforeToolCall), false],
					["disabled", "急停开关", Boolean(cfg.disabled), true],
				]) {
					const tLabel = makeEl("label", "ab-dsh-toggle");
					tLabel.appendChild(makeEl("span", "", label));
					const chk = document.createElement("input");
					chk.type = "checkbox";
					chk.className = isKill ? "ab-dsh-switch ab-dsh-switch-danger" : "ab-dsh-switch";
					chk.checked = val;
					chk.setAttribute("role", "switch");
					chk.setAttribute("aria-checked", val ? "true" : "false");
					chk.onchange = async () => {
						chk.setAttribute("aria-checked", chk.checked ? "true" : "false");
						if (isKill) {
							await api.setKillSwitch(chk.checked);
							announce(chk.checked ? "已开启急停暂停" : "已恢复评审运行");
						} else {
							await api.setPolicy({ [key]: chk.checked });
							announce(`${label}已${chk.checked ? "开启" : "关闭"}`);
						}
						await refresh();
					};
					tLabel.appendChild(chk);
					toggleGrid.appendChild(tLabel);
				}
				ctrlSection.appendChild(toggleGrid);
				body.appendChild(ctrlSection);

				const btnRow = makeEl("div", "");
				btnRow.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;";
				const nudgeBtn = makeEl("button", "ab-dsh-btn ab-dsh-btn-pri", "触发自动回复推进");
				nudgeBtn.type = "button";
				nudgeBtn.disabled = busy;
				nudgeBtn.onclick = async () => {
					if (busy) return;
					busy = true;
					render();
					try {
						lastNudge = await api.nudgeSession({ sessionKey: activeSession || null });
						announce(lastNudge.sent ? "已向会话发送推进指令" : `已生成推进指令（${lastNudge.reason}）`);
						await refresh();
					} finally {
						busy = false;
						if (!disposed) render();
					}
				};
				const refBtn = makeEl("button", "ab-dsh-btn", "刷新");
				refBtn.type = "button";
				refBtn.onclick = () => { announce("正在刷新评审记录…"); refresh(); };
				btnRow.appendChild(nudgeBtn);
				btnRow.appendChild(refBtn);
				body.appendChild(btnRow);

				if (lastNudge && lastNudge.message) {
					const box = makeEl("div", "ab-dsh-card");
					box.style.borderColor = "rgba(37,99,235,.4)";
					box.style.background = "rgba(37,99,235,.07)";
					box.appendChild(makeEl("strong", "", lastNudge.sent ? "已注入自动回复" : `待发送（${lastNudge.reason}）`));
					const msgEl = makeEl("div", "", lastNudge.message);
					msgEl.style.opacity = "0.85";
					box.appendChild(msgEl);
					body.appendChild(box);
				}

				const entries = (snapshot && snapshot.audit && snapshot.audit.entries) || [];
				if (entries.length === 0) {
					const empty = makeEl("p", "", "当前会话暂无评审记录。");
					empty.style.cssText = "opacity:0.72;margin:4px 0;";
					body.appendChild(empty);
				} else {
					for (const rec of entries.slice(0, 20)) {
						const row = makeEl("div", "ab-dsh-card");
						const meta = makeEl("div", "");
						meta.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;";
						meta.appendChild(makeEl("span", dshPillClass(rec.decision), `${rec.decision || "-"} / ${rec.action || "-"}`));
						meta.appendChild(makeEl("span", dshPillClass(rec.severity || rec.riskLevel), rec.severity || rec.riskLevel || "-"));
						row.appendChild(meta);
						const summary = rec.advisorSummary || rec.guardianSummary || rec.toolName || "";
						if (summary) {
							const sEl = makeEl("div", "", summary);
							sEl.style.opacity = "0.82";
							row.appendChild(sEl);
						}
						body.appendChild(row);
					}
				}
				body.appendChild(makeEl("p", "ab-dsh-hint", "提示：按 Esc 关闭 · 拖动图标调整位置 · 双击复位"));
			};

			const refresh = async () => {
				if (disposed) return;
				try {
					snapshot = await api.getSnapshot({ sessionKey: activeSession || undefined, limit: 30 });
					if (!disposed) { updateBadge(); render(); }
				} catch (err) {
					if (!disposed) {
						body.textContent = "";
						body.appendChild(makeEl("p", "", `加载失败：${err && err.message ? err.message : String(err)}`));
					}
				}
			};

			// --- Draggable floating position (pointer capture + viewport clamp + anchor flip + localStorage) ---
			let dragState = null;
			let suppressNextClick = false;
			const resetPos = () => {
				root.style.left = "";
				root.style.top = "";
				root.style.right = "20px";
				root.style.bottom = "20px";
				root.setAttribute("data-anchor-x", "right");
				root.setAttribute("data-anchor-y", "bottom");
				try {
					if (typeof window !== "undefined" && window.localStorage) {
						window.localStorage.removeItem("ab-dsh-fab-pos");
					}
				} catch {
					// Ignore storage error.
				}
				announce("已重置悬浮图标位置");
			};
			const clampAndApplyPos = (left, top) => {
				const vw = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
				const vh = typeof window !== "undefined" ? window.innerHeight || 720 : 720;
				const rect = root.getBoundingClientRect ? root.getBoundingClientRect() : { width: 80, height: 50 };
				const w = Math.max(rect.width || 80, 48);
				const h = Math.max(rect.height || 50, 48);
				const clampedL = Math.min(Math.max(8, Math.round(left)), Math.max(8, vw - w - 8));
				const clampedT = Math.min(Math.max(8, Math.round(top)), Math.max(8, vh - h - 8));
				root.style.left = `${clampedL}px`;
				root.style.top = `${clampedT}px`;
				root.style.right = "auto";
				root.style.bottom = "auto";
				updateAnchorAttrs();
				return { left: clampedL, top: clampedT };
			};
			const loadSavedPos = () => {
				try {
					if (typeof window === "undefined" || !window.localStorage) return;
					const raw = window.localStorage.getItem("ab-dsh-fab-pos");
					if (!raw) return;
					const p = JSON.parse(raw);
					if (p && Number.isFinite(p.left) && Number.isFinite(p.top)) clampAndApplyPos(p.left, p.top);
				} catch {
					// Ignore corrupt position.
				}
			};
			const savePos = (pos) => {
				try {
					if (typeof window !== "undefined" && window.localStorage) {
						window.localStorage.setItem("ab-dsh-fab-pos", JSON.stringify(pos));
					}
				} catch {
					// Ignore storage error.
				}
			};
			const onPointerMove = (ev) => {
				if (!dragState) return;
				const dx = ev.clientX - dragState.startX;
				const dy = ev.clientY - dragState.startY;
				if (!dragState.moved && Math.hypot(dx, dy) > 6) {
					dragState.moved = true;
					fab.setAttribute("data-dragging", "true");
				}
				if (dragState.moved) dragState.lastPos = clampAndApplyPos(dragState.origLeft + dx, dragState.origTop + dy);
			};
			const endDrag = () => {
				if (!dragState) return;
				if (dragState.pointerId != null && typeof fab.releasePointerCapture === "function") {
					try { fab.releasePointerCapture(dragState.pointerId); } catch {}
				}
				fab.removeAttribute("data-dragging");
				if (dragState.moved) {
					suppressNextClick = true;
					if (dragState.lastPos) savePos(dragState.lastPos);
				}
				dragState = null;
			};
			fab.addEventListener("pointerdown", (ev) => {
				if (ev.button !== undefined && ev.button !== 0) return;
				const rect = root.getBoundingClientRect();
				dragState = { pointerId: ev.pointerId, startX: ev.clientX, startY: ev.clientY, origLeft: rect.left, origTop: rect.top, moved: false, lastPos: null };
				if (ev.pointerId != null && typeof fab.setPointerCapture === "function") {
					try { fab.setPointerCapture(ev.pointerId); } catch {}
				}
			});
			fab.addEventListener("dblclick", (ev) => { ev.preventDefault(); resetPos(); });
			fab.addEventListener("keydown", (ev) => {
				if (!ev || !ev.shiftKey) return;
				const step = 16;
				const rect = root.getBoundingClientRect ? root.getBoundingClientRect() : null;
				if (!rect) return;
				let nx = rect.left;
				let ny = rect.top;
				if (ev.key === "ArrowLeft") nx -= step;
				else if (ev.key === "ArrowRight") nx += step;
				else if (ev.key === "ArrowUp") ny -= step;
				else if (ev.key === "ArrowDown") ny += step;
				else return;
				ev.preventDefault();
				savePos(clampAndApplyPos(nx, ny));
			});
			document.addEventListener("pointermove", onPointerMove);
			document.addEventListener("pointerup", endDrag);
			document.addEventListener("pointercancel", endDrag);
			const onResize = () => {
				if (root.style.left && root.style.top) {
					clampAndApplyPos(parseFloat(root.style.left) || 8, parseFloat(root.style.top) || 8);
				} else {
					updateAnchorAttrs();
				}
			};
			if (typeof window !== "undefined") window.addEventListener("resize", onResize);

			fab.onclick = () => {
				if (suppressNextClick) { suppressNextClick = false; return; }
				open = !open;
				syncVisibility(false);
				if (open) {
					refresh();
					if (typeof closeBtn.focus === "function") closeBtn.focus();
				}
			};
			closeBtn.onclick = () => { open = false; syncVisibility(true); };
			minimizeBtn.onclick = () => setMinimized(true);
			restoreTab.onclick = () => { setMinimized(false); open = true; syncVisibility(false); refresh(); };
			const onKeyDown = (ev) => {
				if (ev && ev.key === "Escape" && open) { open = false; syncVisibility(true); }
			};
			document.addEventListener("keydown", onKeyDown);
			syncVisibility(false);
			loadSavedPos();
			refresh();
			return () => {
				disposed = true;
				if (liveTimer) clearTimeout(liveTimer);
				document.removeEventListener("keydown", onKeyDown);
				document.removeEventListener("pointermove", onPointerMove);
				document.removeEventListener("pointerup", endDrag);
				document.removeEventListener("pointercancel", endDrag);
				if (typeof window !== "undefined") window.removeEventListener("resize", onResize);
				root.remove();
			};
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
