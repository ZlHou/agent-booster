# 自动评审推进器（Agent Booster）

**English**: [README.en.md](./README.en.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

只读、失败关闭的多轮安全评审与自主推进插件及跨平台 Agent Skill，灵感来自 [PerryLink/dsh-auto-review](https://github.com/PerryLink/dsh-auto-review)，并扩展了**多轮追问/修订闭环**、**假进度空转催办（`nudge_continue`）**与**延迟人工裁决批量汇总**。

## 核心能力

- **三态确定性策略网关**：在模型评审前优先匹配 `never` / `human` / `ai` 规则。
- **秘密脱敏与风险标记**：内置零依赖脚本 `skills/agent-booster/scripts/redact_and_check.py`，自动脱敏敏感键与内联凭据（`[REDACTED]`）、检测 shell 操作符与敏感路径、将截断参数视为证据不足。
- **多轮对话与自主推进（`progression`）**：
  - 主动发现会话中的显式/隐式问题与默认建议；
  - 对可选项/可逆决策：通过则 `allow` 继续，不通过则 `ask_followup` 追问或 `revise` 要求修改并重审；
  - 对**必须人工裁决**的事项：写入延迟队列（`defer_human`），继续推进其余独立分支，直到零自主推进空间时才一次性汇总请用户拍板。
- **假进度 / 空转检测与自动催办（`nudge_continue`）**：当主会话仅回复“正在处理”等状态文本且没有任何后台任务、活跃子代理或后续工具调用时，自动触发催办，禁止空转并指明下一步具体动作。
- **场景九：持续旁听会话评审（`advisor`）**：集成自 [piaobo123/dsh-memory-evolve](https://github.com/piaobo123/dsh-memory-evolve)，支持四层约束（`conversation > session > project > system`）、四级严重度（`info`/`nit`/`concern`/`blocker`）、`source.kind: "advisor"` 自评审排除、增量评审（`### Session update`）、保守默认（`Nothing to add`）及独立用户问答（QA）通道。
- **失败关闭兼容**：所有非 `allow` 动作一律配对 `decision: "deny"`，支持超时/异常回退与连续拒绝/催办熔断。

## 多 Harness 兼容

| Harness | 入口 / 清单 | 安装方式 |
| --- | --- | --- |
| **DeepSeek Harness (DSH)** | `lib/index.js` + `cordis.patch.yml` | `dsh plugin add agent-booster-review` |
| **OpenClaw** | `lib/openclaw.js` + `openclaw.plugin.json` | 通过 ClawHub / npm 安装 |
| **Claude Code** | `.claude-plugin/plugin.json` + `skills/` | 复制或挂载 `.claude-plugin` / `skills/agent-booster` |
| **Codex / OpenCode / Antigravity (agy)** | `skills/agent-booster/SKILL.md` | 放入 `.agents/skills/agent-booster/` 或全局 skills 目录 |

## 快速验证

```bash
# 生成并检查 lib/skill-content.js
npm run build
npm run check:bundle

# 运行 Python 单元测试
npm test

# 自检包结构
npm pack --dry-run
```

## 自动发布（npm / ClawHub）

- **npm Trusted Publishing (OIDC)**：`.github/workflows/publish.yml` 在 GitHub Release 发布（或手动 `workflow_dispatch`）时自动运行测试、校验 bundle 与 tag，然后执行 `npm publish --provenance --access public`。
- **ClawHub**：`.github/workflows/clawhub-publish.yml` 在配置 `CLAWHUB_TOKEN` 后自动发布 OpenClaw 插件包（未配置时默认 dry-run）。
- **每日 DSH 兼容性巡检**：`.github/workflows/dsh-compat-check.yml` 每日检测 `@deepseek-ai/dsh` 新版本并跑矩阵测试。

## 许可证

[MIT](./LICENSE) © 2026 ZlHou
