<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/ZlHou/agent-booster@main/skills/agent-booster/assets/icon-readme.png" alt="agent-booster-review icon" width="128" height="128" />
</p>

<p align="center">
  中文 | <a href="README.en.md">English</a>
</p>

<h1 align="center">自动评审推进器（Agent Booster v1.4.0）</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/agent-booster-review"><img src="https://img.shields.io/npm/v/agent-booster-review?style=flat-square&color=0969da" alt="npm version" height="20" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0969da?style=flat-square" alt="license" height="20" /></a>
  <a href="https://github.com/ZlHou/agent-booster/commits/main"><img src="https://img.shields.io/github/last-commit/ZlHou/agent-booster?style=flat-square&color=8250df" alt="last commit" height="20" /></a>
  <br />
  <img src="https://img.shields.io/badge/dependencies-0-1a7f37?style=flat-square" alt="zero dependencies" height="20" />
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-57606a?style=flat-square" alt="supported platforms" height="20" />
  <a href="https://dsh-plugin.org/plugins/zlhou/agent-booster"><img src="https://dsh-plugin.org/badges/listed.svg" alt="Listed on dsh-plugin.org" height="20" /></a>
</p>

只读、失败关闭的多轮**安全评审与自主推进**插件 / Agent Skill（零运行时依赖）。灵感来自 [PerryLink/dsh-auto-review](https://github.com/PerryLink/dsh-auto-review)，内置**持续会话评审（`advisor` 模式）**、风险规则分流（`never` / `human` / `ai`）、秘密脱敏、追问与修订闭环、假进度空转催办（`nudge_continue`）、延迟人工裁决批量汇总、离线 JSONL 审计日志以及**内建管理台与 DSH Web UI 服务骨架**。

**同时兼容**：DeepSeek Harness (**DSH**)、**OpenClaw**、**Claude Code**、**Codex**、**Antigravity (`agy`)**、**OpenCode**。

## Trust Signals（安装、权限与可信信息）

| 维度 | 说明 |
| --- | --- |
| **安装命令（Install）** | DSH：`dsh plugin add agent-booster-review`（指定 profile：`dsh plugin --profile web add agent-booster-review`）<br>OpenClaw：`openclaw plugins install npm:agent-booster-review` |
| **支持 Profile（Supported Profiles）** | 支持任意挂载 `ctx.skills` 服务的 DSH profile（如 `web`、`headless`、`default` / 自定义 profile） |
| **许可证（License）** | [MIT](LICENSE) |
| **安全与依赖** | **0 运行时依赖**、无安装期构建脚本、无压缩/混淆代码、npm 发布启用 **OIDC + Provenance** |
| **权限边界（Permissions）** | - 技能注册路径：仅注册静态技能说明，**无网络请求、无子进程调用、无环境变量读取**<br>- 可选本地状态与管理台（`lib/store.js` / `bin/preview-server.mjs` / `redact_and_check.py`）：仅读写 `.agent-booster/`（或用户显式指定路径）下的 `config.json`、`constraints.json`、`queue.json`、`audit.jsonl`，预览服务仅绑定 `127.0.0.1` |
| **管理台（Management UI）** | 内置 `lib/client.js`（DSH Web Client 插件）+ `ui/index.html` + `bin/preview-server.mjs`，支持模式切换、四层约束编辑、延迟人工裁决队列与 JSONL 审计日志查看 |
| **兼容性说明（Compatibility）** | - DSH：原生 `cordis.patch.yml` + `dsh.client`、`lib/index.js`（`ctx.skills.registerProvider` / `register` 回退 + 可选 `agentBoosterUi` 与 HTTP `/api/agent-booster/*` 路由）及 `lib/client.js`（`window.__ModuleLoader__` 自动适配 `settings.section` / `settings.plugins.tab` / `settings.plugin.item`）<br>- OpenClaw：原生 `openclaw.plugin.json` 与 `lib/openclaw.js`（`skills: ["./skills"]`）<br>- 辅助脚本与管理台：兼容 Windows / Linux / macOS，纯标准库 Python / Node 18+ |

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

## 内建管理台（v1.4.0：DSH 0.2.x–0.4.x 多版本兼容）

直接运行以下命令即可在本机打开管理台（仅监听 `127.0.0.1`，不对外网开放）：

```bash
npm run ui:preview
# 可自定义状态目录与端口：
# AGENT_BOOSTER_STATE_DIR=.agent-booster AGENT_BOOSTER_UI_PORT=4780 npm run ui:preview
```

管理台包含四个模块，与 CLI 共享同一套 `.agent-booster/` 原子落盘文件：
- **模式切换**：一键在 `approval` / `supervision` / `progression` / `advisor` 间切换（临时文件 + `fsync` + 原子替换）。
- **四层约束编辑**：在线维护 `conversation > session > project > system` 规则，保存时自动对常见凭据脱敏。
- **延迟人工裁决队列**：查看阻塞项、采纳推荐选项或拒绝。
- **JSONL 审计日志查看**：展示 `allow`/`deny`/异常行统计卡片，支持按裁决、严重度、关键字筛选与脱敏摘要预览。

> DSH Web 宿主集成入口位于 `lib/index.js`（保留 `inject = ["skills"]` 兼容 headless/旧版，可选挂载 `agentBoosterUi` 服务与 `/api/agent-booster/*` 路由）与 `lib/client.js`（基于 `window.__ModuleLoader__` 与纯 `react.createElement`，自动兼容 DSH `0.2.x`–`0.4.x` 的 `settings.section`、`settings.plugins.tab` 与 `settings.plugin.item` 插槽，零运行时依赖）。

## 核心模式与能力

- **四种运行模式**：
  - `approval`（默认）：对越过风险边界的工具调用、命令或方案做 `allow` / `deny` / 升级裁决。
  - `supervision`：只否决预执行复核，绝不放宽既有 `ask` / `deny` / `never`。
  - `progression`：持续识别会话中的问题、可选项与 AI 建议；可自动裁决项通过则 `allow`，不通过则 `ask_followup` 追问或 `revise` 要求修改；**必须人工裁决**项写入延迟队列（`defer_human`），直到零自主推进空间时一次性汇总请用户拍板。
  - `advisor`（持续会话评审）：持续旁听会话可见对话，支持四层约束（`conversation > session > project > system`）、四级严重度（`info`/`nit`/`concern`/`blocker`）、`source.kind: "advisor"` 自评审排除、增量评审（`### Session update`）、保守默认（`Nothing to add`）及仅对用户可见的 QA 通道。
- **可选交付时复核**：长耗时任务完成修改后、向用户汇报前，可增加一层只读深度复核，高风险项强制返回 `revise` 或 `defer_human`。
- **假进度 / 空转检测（`nudge_continue`）**：当主会话仅回复状态文本（如“正在处理”）且没有任何运行中的后台任务、活跃子代理或后续工具调用时，自动触发催办并指明下一步具体动作。
- **脱敏摘要与失败关闭**：所有非 `allow` 动作一律强制配对 `decision: "deny"`，自动生成 `<= 240` 字符的脱敏 `guardianSummary`（及 `<= 120` 字符的 `advisorSummary`），支持熔断器与连续催办上限。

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

# 查看当前模式、裁决统计与最近记录
python3 skills/agent-booster/scripts/redact_and_check.py status \
  --config .agent-booster/config.json --log-file .agent-booster/audit.jsonl --recent 5
```

## 测试与校验

```bash
npm run check:bundle   # 校验 lib/skill-content.js 与 SKILL.md 同步
npm test               # Python 辅助脚本单元测试
npm run test:ui        # Node 本地状态层与 DSH Web Client 契约测试
```

## License

MIT

## DSH Plugin Listing

This project authorizes [DSH Plugin](https://dsh-plugin.org/) (`https://dsh-plugin.org/`) to list this repository and display its plugin information.

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库并展示插件信息。
