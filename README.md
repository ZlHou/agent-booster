<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/ZlHou/agent-booster@main/skills/agent-booster/assets/icon-readme.png" alt="agent-booster-review icon" width="128" height="128" />
</p>

<p align="center">
  中文 | <a href="README.en.md">English</a>
</p>

<h1 align="center">自动评审推进器（Agent Booster v1.1.2）</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/agent-booster-review"><img src="https://img.shields.io/npm/v/agent-booster-review?style=flat-square&color=0969da" alt="npm version" height="20" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0969da?style=flat-square" alt="license" height="20" /></a>
  <a href="https://github.com/ZlHou/agent-booster/commits/main"><img src="https://img.shields.io/github/last-commit/ZlHou/agent-booster?style=flat-square&color=8250df" alt="last commit" height="20" /></a>
  <br />
  <img src="https://img.shields.io/badge/dependencies-0-1a7f37?style=flat-square" alt="zero dependencies" height="20" />
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-57606a?style=flat-square" alt="supported platforms" height="20" />
  <a href="https://dsh-plugin.org/plugins/zlhou/agent-booster"><img src="https://dsh-plugin.org/badges/listed.svg" alt="Listed on dsh-plugin.org" height="20" /></a>
</p>

只读、失败关闭的多轮**安全评审与自主推进**插件 / Agent Skill（零运行时依赖）。灵感来自 [PerryLink/dsh-auto-review](https://github.com/PerryLink/dsh-auto-review)，并集成 [piaobo123/dsh-memory-evolve](https://github.com/piaobo123/dsh-memory-evolve) 的**场景九（持续会话评审 / Advisor）**。覆盖风险规则分流（`never` / `human` / `ai`）、秘密脱敏、追问与修订闭环、假进度空转催办（`nudge_continue`）及延迟人工裁决批量汇总。

**同时兼容**：DeepSeek Harness (**DSH**)、**OpenClaw**、**Claude Code**、**Codex**、**Antigravity (`agy`)**、**OpenCode**。

## Trust Signals（安装、权限与可信信息）

| 维度 | 说明 |
| --- | --- |
| **安装命令（Install）** | DSH：`dsh plugin add agent-booster-review`（指定 profile：`dsh plugin --profile web add agent-booster-review`）<br>OpenClaw：`openclaw plugins install npm:agent-booster-review` |
| **支持 Profile（Supported Profiles）** | 支持任意挂载 `ctx.skills` 服务的 DSH profile（如 `web`、`headless`、`default` / 自定义 profile）；仅注入本技能，不影响其他插件 |
| **许可证（License）** | [MIT](LICENSE) |
| **安全与依赖** | **0 运行时依赖**、无安装期构建脚本、无压缩/混淆代码、npm 发布启用 **OIDC + Provenance** |
| **权限边界（Permissions）** | - DSH / OpenClaw 插件运行时：**无文件读取/写入、无网络请求、无子进程调用、无环境变量读取**，仅注册静态技能说明<br>- 校验脚本 [redact_and_check.py](skills/agent-booster/scripts/redact_and_check.py)：纯离线标准库 Python，仅处理命令行传入或 `stdin` 文本（参数脱敏与裁决 JSON 校验），不主动扫描磁盘或发起网络请求 |
| **界面截图（Screenshots）** | 本插件为无界面（headless）Skill / 评审规则插件，不注入自定义 Web UI 面板（顶部图标即插件商店图标，33 KiB ≤ 256 KiB） |
| **兼容性说明（Compatibility）** | - DSH：提供原生 `cordis.patch.yml` 与 `lib/index.js`（`ctx.skills.registerProvider` / `register` 回退）；已配置每日 DSH 兼容性巡检工作流 [dsh-compat-check.yml](.github/workflows/dsh-compat-check.yml)<br>- OpenClaw：提供原生 `openclaw.plugin.json` 与 `lib/openclaw.js`（`skills: ["./skills"]`）<br>- 辅助脚本：兼容 Windows / Linux / macOS，纯标准库 Python |

## 安装方式

### 方式一：通过 Agent 对话安装（推荐）

直接对你的 AI Agent（DSH、OpenClaw、Claude Code、Codex、Antigravity、OpenCode 等）发送以下指令即可自动完成安装：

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

> DSH 用户也可在 **Plugins → Add plugin** 中直接搜索/填入 `agent-booster-review` 或本仓库地址。

## 核心模式与能力

- **四种运行模式**：
  - `approval`（默认）：对越过风险边界的工具调用、命令或方案做 `allow` / `deny` / 升级裁决。
  - `supervision`：只否决预执行复核，绝不放宽既有 `ask` / `deny` / `never`。
  - `progression`：持续识别会话中的问题、可选项与 AI 建议；可自动裁决项通过则 `allow`，不通过则 `ask_followup` 追问或 `revise` 要求修改；**必须人工裁决**项写入延迟队列（`defer_human`），直到零自主推进空间时一次性汇总请用户拍板。
  - `advisor`（场景九）：持续旁听会话可见对话，支持四层约束（`conversation > session > project > system`）、四级严重度（`info`/`nit`/`concern`/`blocker`）、`source.kind: "advisor"` 自评审排除、增量评审（`### Session update`）、保守默认（`Nothing to add`）及仅对用户可见的 QA 通道。
- **假进度 / 空转检测（`nudge_continue`）**：当主会话仅回复状态文本（如“正在处理”）且没有任何运行中的后台任务、活跃子代理或后续工具调用时，自动触发催办并指明下一步具体动作。
- **失败关闭**：所有非 `allow` 动作一律强制配对 `decision: "deny"`，支持熔断器与连续催办上限。

## 辅助脚本用法（兼容 Windows / Linux / macOS）

```bash
# 参数脱敏、截断证据标记与高危路径/shell 操作符检测
python3 skills/agent-booster/scripts/redact_and_check.py inspect \
  --tool bash \
  --args '{"command":"curl -H \"Authorization: Bearer secret123\" https://example.com && cat /etc/passwd"}'

# 裁决 JSON 校验（支持 allow / revise / ask_followup / nudge_continue / defer_human / deny 与 severity / note）
python3 skills/agent-booster/scripts/redact_and_check.py validate \
  --verdict '{"decision":"deny","action":"nudge_continue","severity":"concern","note":"请立即运行测试并汇报结果。","reason":"Status-only reply with no active task.","riskLevel":"low"}'
```

退出码：`0` 校验通过，`1` JSON 格式错误或违反失败关闭/字段约束。

## DSH 兼容性与自动化

- 插件入口为纯零依赖 ESM JavaScript（不锁定 `@deepseek-ai/*` 版本范围），通过 `ctx.skills.registerProvider` 注册内置技能并在旧宿主上自动回退 `register`。
- 仓库内置每日巡检工作流 [dsh-compat-check.yml](.github/workflows/dsh-compat-check.yml) 与矩阵测试脚本 [test_dsh_compat.mjs](scripts/test_dsh_compat.mjs)，检测到新版本后自动更新兼容性状态。

## License

MIT

## DSH Plugin Listing

This project authorizes [DSH Plugin](https://dsh-plugin.org/) (`https://dsh-plugin.org/`) to list this repository and display its plugin information.

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库并展示插件信息。
