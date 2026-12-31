<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/ZlHou/agent-booster@main/skills/agent-booster/assets/icon-readme.png" alt="agent-booster-review icon" width="128" height="128" />
</p>

<p align="center">
  中文 | <a href="README.en.md">English</a>
</p>

<h1 align="center">自动评审推进器（Agent Booster v1.5.9）</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/agent-booster-review"><img src="https://img.shields.io/npm/v/agent-booster-review?style=flat-square&color=0969da" alt="npm version" height="20" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0969da?style=flat-square" alt="license" height="20" /></a>
  <a href="https://github.com/ZlHou/agent-booster/commits/main"><img src="https://img.shields.io/github/last-commit/ZlHou/agent-booster?style=flat-square&color=8250df" alt="last commit" height="20" /></a>
  <br />
  <img src="https://img.shields.io/badge/dependencies-0-1a7f37?style=flat-square" alt="zero dependencies" height="20" />
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-57606a?style=flat-square" alt="supported platforms" height="20" />
  <a href="https://dsh-plugin.org/plugins/zlhou/agent-booster"><img src="https://dsh-plugin.org/badges/listed.svg" alt="Listed on dsh-plugin.org" height="20" /></a>
</p>

只读、失败关闭的多轮**安全评审与自主推进**插件 / Agent Skill（零运行时依赖）。灵感来自 [PerryLink/dsh-auto-review](https://github.com/PerryLink/dsh-auto-review)，统一为三大核心模式（`approval` / `supervision` / `progression`，原 `advisor` 持续会话评审已并入 `progression`），内置风险规则分流（`never` / `human` / `ai`）、秘密脱敏、追问与修订闭环、多路线探索推进（`explore_all` → `explore_remaining` → `converge_best`）、假进度空转催办（`nudge_continue`）、延迟人工裁决批量汇总、离线 SHA-256 哈希链审计日志，以及 **DSH Web UI / OpenClaw 原生 Control UI 悬浮评审面板**。

**同时兼容**：DeepSeek Harness (**DSH**)、**OpenClaw**、**Claude Code**、**Codex**、**Antigravity (`agy`)**、**OpenCode**。

## Trust Signals（安装、权限与可信信息）

| 维度 | 说明 |
| --- | --- |
| **安装命令（Install）** | DSH：`dsh plugin add agent-booster-review`（指定 profile：`dsh plugin --profile web add agent-booster-review`）<br>OpenClaw：`openclaw plugins install npm:agent-booster-review` |
| **支持 Profile（Supported Profiles）** | 支持任意挂载 `ctx.skills` 服务的 DSH profile（如 `web`、`headless`、`default` / 自定义 profile） |
| **许可证（License）** | [MIT](LICENSE) |
| **安全与依赖** | **0 运行时依赖**、无安装期构建脚本、无压缩/混淆代码、npm 发布启用 **OIDC + Provenance** |
| **权限边界（Permissions）** | - 技能注册路径：仅注册静态技能说明，**无网络请求、无子进程调用、无环境变量读取**<br>- 可选本地状态与管理台（`lib/store.js` / `bin/preview-server.mjs` / `redact_and_check.py`）：仅读写 `.agent-booster/`（或用户显式指定路径）下的 `config.json`、`constraints.json`、`queue.json`、`exploration.json`、`audit.jsonl`，预览服务仅绑定 `127.0.0.1` |
| **管理台（Management UI）** | 内置 `lib/client.js`（DSH Web Client 插件与悬浮评审抽屉）、`src/openclaw-control-ui.js`（OpenClaw Control UI 页面与悬浮评审抽屉）、`ui/index.html` 与 `bin/preview-server.mjs`，支持模式切换、四层约束与实时 `禁止: ...` 编辑、模型选择、多路线探索控制、延迟人工裁决队列与 SHA-256 哈希链审计日志查看 |
| **兼容性说明（Compatibility）** | - DSH：原生 `cordis.patch.yml` + `dsh.client`、`lib/index.js`（保持 `export const inject = ["skills"]`，`safeGetHostConfig(ctx)` 兼容 Cordis 4 严格代理，支持可选 `agentBoosterUi`、HTTP `/api/agent-booster/*` 路由及 `lib/advisor-llm.js` / `lib/harness-models.js`）与 `lib/client.js`（`window.__ModuleLoader__` 自动适配 `settings.section` / `settings.plugins.tab` / `settings.plugin.item`）<br>- OpenClaw：原生 `openclaw.plugin.json`、`lib/openclaw.js`（`skills: ["./skills"]`）与 `dist/control-ui/` 构建产物<br>- 辅助脚本与管理台：兼容 Windows / Linux / macOS，纯标准库 Python / Node 18+ |

## 安装方式

### 方式一：通过 Agent 对话安装（推荐）

```text
请帮我安装 agent-booster-review 插件（https://github.com/ZlHou/agent-booster），如果当前环境支持 DSH 插件请优先使用 dsh plugin add agent-booster-review；如果是 OpenClaw 请使用 openclaw plugins install npm:agent-booster-review；否则将 skills/agent-booster/ 作为 Skill 安装到当前项目的 .agents/skills/ 目录。
```

### 方式二：通过 npm / CLI 安装

```bash
# DSH 插件安装（推荐）
dsh plugin add agent-booster-review
# 或指定 profile
dsh plugin --profile web add agent-booster-review

# OpenClaw 原生插件安装
openclaw plugins install npm:agent-booster-review

# 直接通过 npm 下载包
npm install agent-booster-review
```

## 内建管理台与悬浮评审面板（v1.5.9）

直接运行以下命令即可在本机打开独立管理台（仅监听 `127.0.0.1`，不对外网开放）：

```bash
npm run ui:preview
# 可自定义状态目录与端口：
# AGENT_BOOSTER_STATE_DIR=.agent-booster AGENT_BOOSTER_UI_PORT=4780 npm run ui:preview
```

DSH Web UI 与 OpenClaw Control UI 同时提供设置页管理台和**独立悬浮评审抽屉**，与 CLI 共享同一套 `.agent-booster/` 原子落盘文件：
- **统一三模式切换**：一键在 `approval` / `supervision` / `progression` 间切换（临时文件 + `fsync` + 原子替换；旧版 `advisor` 作为兼容别名自动映射到 `progression`）。
- **可拖拽悬浮 FAB 与抽屉**：支持自由拖拽、视口边界吸附、`Alt+Shift+A` 唤起/收起、`Esc` 关闭、`Shift+Arrow` 键盘微调、`⌖` 一键复位与边缘最小化标签。
- **Harness 模型发现与选择（`lib/harness-models.js`）**：从宿主配置自动读取并按 provider 分组展示 `{provider}/{model_name}`，供评审引擎按需选用。
- **四层约束与实时会话禁令**：在线维护 `conversation > session > project > system` 规则及实时 `禁止: ...` 条目（支持增删），保存时自动对常见凭据脱敏。
- **延迟人工裁决队列与探索面板**：查看阻塞项、采纳推荐选项或拒绝；查看多路线探索状态并支持 `clearExploration` 一键清理。
- **SHA-256 哈希链审计日志**：展示 `allow` / `deny` / 异常行统计卡片与哈希链校验状态，支持按裁决、严重度、关键字筛选与脱敏摘要预览。

> DSH Web 宿主集成入口位于 `lib/index.js`（保持 `export const inject = ["skills"]` 兼容 headless 与旧版，内置 `safeGetHostConfig(ctx)` 避免 Cordis 4 严格 Proxy 报错 `cannot get property "config" without inject`；可选挂载 `agentBoosterUi` 服务与 `/api/agent-booster/*` 路由）与 `lib/client.js`（基于 `window.__ModuleLoader__` 与纯 `react.createElement`，自动兼容 DSH `0.2.x`–`0.4.x` 插槽，零运行时依赖）。

## 核心模式与能力

- **三大统一运行模式**（兼容旧别名 `advisor` → `progression`）：
  - `approval`（默认）：对越过风险边界的工具调用、命令或方案做 `allow` / `deny` / 升级裁决。
  - `supervision`：只否决预执行复核，绝不放宽既有 `ask` / `deny` / `never`。
  - `progression`（含持续会话评审）：持续旁听会话可见对话，支持四层约束（`conversation > session > project > system`）、四级严重度（`info` / `nit` / `concern` / `blocker`）、`source.kind: "advisor"` 自评审排除、增量评审（`### Session update`）与保守默认（`Nothing to add`）；可自动裁决项通过则 `allow`，不通过则 `ask_followup` 追问或 `revise` 要求修改；**必须人工裁决**项写入延迟队列（`defer_human`），直到零自主推进空间时一次性汇总请用户拍板。
- **原生 DSH Advisor 引擎（`lib/advisor-llm.js`）**：挂载 `session/event`、`tools/pre-execute` 瀑布流及 `ctx.agents` 收件箱（`followup` / `steer` / `inject`）；支持通过 `llm.stream` 进行实时评审，并在模型不可用时自动降级到确定性规则；提供仅面板可见的 `askAdvisor`（「向评审员提问（不注入主会话）」）与 `resetAdvisorSession`（「新建评审」）。
- **多路线探索闭环**：当存在多个候选路线且无法提前确定最优解时，按 `explore_all` → `explore_remaining` → `converge_best` 状态机持久化到 `exploration.json`，配合 `agent/turn-stopping` 自动续推，直至各路线完成验证并收敛到最佳方案。
- **可选交付时复核**：长耗时任务完成修改后、向用户汇报前，可增加一层只读深度复核，高风险项强制返回 `revise` 或 `defer_human`。
- **假进度 / 空转检测（`nudge_continue`）**：当主会话仅回复状态文本（如“正在处理”）且没有任何运行中的后台任务、活跃子代理或后续工具调用时，自动触发催办并指明下一步具体动作。
- **确定性快筛与风险评分（`riskScore` / `fastPathAllow`）**：常规只读操作在本地毫秒级判定零风险放行，仅命中高危操作符、敏感路径、破坏性命令、外联网络或截断证据时升级复核。
- **渐进上线与防死锁**：内置 `enforce` / `audit`（试运行，记录 `wouldDeny` / `wouldRedact`）、`allow_notify` 仅告警放行档位、超轮次自动降级为建议（`maxRounds`，默认 8）、`waive` 显式豁免与 `.agent-booster/disabled` 应急暂停开关。
- **防篡改哈希链审计与输出脱敏**：JSONL 审计日志自动维护 SHA-256 `prevHash`/`hash` 哈希链并支持 `verify` 校验（Python 与 Node 双端兼容）；新增 `redact-output` 用于工具输出与回复持久化前脱敏，以及 `callId` 单次调用绑定。
- **脱敏摘要与失败关闭**：所有阻断类非 `allow` 动作一律强制配对 `decision: "deny"`，自动生成 `<= 240` 字符的脱敏 `guardianSummary`（及 `<= 120` 字符的 `advisorSummary`），支持熔断器与连续催办上限。

## 辅助脚本用法（兼容 Windows / Linux / macOS）

```bash
# 参数脱敏、截断证据标记与高危路径/shell 操作符检测
python3 skills/agent-booster/scripts/redact_and_check.py inspect \
  --tool bash \
  --args '{"command":"curl -H \"Authorization: Bearer secret123\" https://example.com && cat /etc/passwd"}'

# 裁决 JSON 校验
python3 skills/agent-booster/scripts/redact_and_check.py validate \
  --verdict '{"decision":"deny","action":"nudge_continue","severity":"concern","note":"请立即运行测试并汇报结果。","reason":"Status-only reply with no active task.","riskLevel":"low"}'

# 原子切换本地运行模式
python3 skills/agent-booster/scripts/redact_and_check.py set-mode \
  --config .agent-booster/config.json --mode progression

# 追加写入脱敏 JSONL 审计日志（fsync 落盘）
python3 skills/agent-booster/scripts/redact_and_check.py log \
  --log-file .agent-booster/audit.jsonl --tool bash --mode progression --reviewer-path inline \
  --verdict '{"decision":"allow","action":"allow","reason":"Read-only check inside workspace.","riskLevel":"low"}'

# 校验 JSONL 审计日志 SHA-256 哈希链完整性
python3 skills/agent-booster/scripts/redact_and_check.py verify \
  --log-file .agent-booster/audit.jsonl

# 输出侧脱敏（支持 audit 试运行模式）
python3 skills/agent-booster/scripts/redact_and_check.py redact-output \
  --text "result token=secret123" --enforcement enforce

# 记录显式豁免（waive）
python3 skills/agent-booster/scripts/redact_and_check.py waive \
  --log-file .agent-booster/audit.jsonl --finding-id dec-001 --reason "已人工确认安全"

# 查看当前模式、执行策略、应急暂停状态与最近记录
python3 skills/agent-booster/scripts/redact_and_check.py status \
  --config .agent-booster/config.json --log-file .agent-booster/audit.jsonl --recent 5
```

## 测试与校验

```bash
npm run check:bundle   # 校验 lib/skill-content.js 与 OpenClaw Control UI 构建产物同步
npm test               # Python 辅助脚本单元测试
npm run test:ui        # 9 组 Node 测试套件（store、client、openclaw、preview_server、session_driver、dsh_hooks、harness_models、floating_drawer_geometry、dsh_native_advisor）
```

## 版本更新（v1.5.7 – v1.5.9）

- **v1.5.9**：
  - 修复 DSH 上干净主 Agent 回复未触发评审与无记录的问题：在 `lib/advisor-llm.js` 递归解包嵌套 `message` / `data` / `payload` / `delta` / `response` / `turn` 与 `output_text` 块，在 `lib/index.js` 统一 `handleAssistantReply()` 覆盖 `session/event` 与旧版消息钩子、新增 2 秒去重窗口，并通过 `ctx.inject(["llm"], ...)` 可选绑定宿主 `llm.stream`（保持 `export const inject = ["skills"]`）。
  - 补充第 13 组全回复评审与去重回归测试（`tests/dsh_hooks.test.mjs`），版本号同步更新至 `1.5.9`。
- **v1.5.8**：
  - 修复 DSH Cordis 4 严格代理环境下未注入 `config` 服务导致的 `cannot get property "config" without inject` 报错：在 `lib/index.js` 新增 `safeGetHostConfig(ctx)`，保持 `export const inject = ["skills"]` 不变，并补充回归测试（`tests/dsh_hooks.test.mjs`）。
  - 同步更新 `package.json`、`.claude-plugin/plugin.json`、`openclaw.plugin.json` 与 `README.md`。
- **v1.5.7**：
  - 统一三大模式（`approval` / `supervision` / `progression`），原 `advisor` 并入 `progression` 并保留兼容别名。
  - 新增 DSH Web UI 与 OpenClaw Control UI 独立可拖拽悬浮评审抽屉（支持 `Alt+Shift+A`、`Esc`、`Shift+Arrow`、`⌖` 复位与边缘最小化标签）。
  - 新增 Harness 配置模型发现（`lib/harness-models.js`）、多路线探索闭环（`exploration.json` + `clearExploration`）与原生 DSH Advisor 引擎（`lib/advisor-llm.js`，含面板专属 `askAdvisor` / `resetAdvisorSession`）。
  - 新增实时自定义会话禁令（`禁止: ...` 增删），并扩充至 9 组 Node 契约与回归测试套件。

## 致谢与友情链接（Acknowledgements）

Agent Booster 的设计与迭代受益于以下优秀的开源项目，特此致谢：

- [PerryLink/dsh-auto-review](https://github.com/PerryLink/dsh-auto-review) — Trust Suite 展示规范、状态命令与评审评估思路
- [Xinlong-Wu/dsh-auto-review](https://github.com/Xinlong-Wu/dsh-auto-review) — 设置页折叠卡片、原子写入配置、JSONL `fsync` 与摘要长度约束
- [delef/dsh-plugin-auto-review](https://github.com/delef/dsh-plugin-auto-review) — 全局/会话级评审路由、一次性 `callId` 消费与授权锚点隔离
- [AtropinolTT/dsh-auto-review](https://github.com/AtropinolTT/dsh-auto-review) — 预执行与交付时双层复核架构
- [csyangwen/dsh-memory-evolve](https://github.com/csyangwen/dsh-memory-evolve) — 持续会话评审（`advisor`）、约束管理与悬浮面板交互思路
- [nk3750/clawlens](https://github.com/nk3750/clawlens) — 哈希链防篡改 JSONL 审计日志、确定性风险评分与 `allow_notify` 档位
- [F4bioo/berry-shield](https://github.com/F4bioo/berry-shield) — `audit` / `enforce` 双轨试运行模式与输出侧持久化前脱敏
- [andreidavid/codex-review](https://github.com/andreidavid/codex-review) — 毫秒级快筛、轮次上限降级防死锁、`waive` 豁免与应急跳过开关
- [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) — 对抗式挑战评审（`adversarial`）与后台异步复核模式

## License

MIT

## DSH Plugin Listing

This project authorizes [DSH Plugin](https://dsh-plugin.org/) (`https://dsh-plugin.org/`) to list this repository and display its plugin information.

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库并展示插件信息。
