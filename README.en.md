<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/ZlHou/agent-booster@main/skills/agent-booster/assets/icon-readme.png" alt="agent-booster-review icon" width="128" height="128" />
</p>

<p align="center">
  <a href="README.md">中文</a> | English
</p>

<h1 align="center">Agent Booster (v1.1.2)</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/agent-booster-review"><img src="https://img.shields.io/npm/v/agent-booster-review?style=flat-square&color=0969da" alt="npm version" height="20" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0969da?style=flat-square" alt="license" height="20" /></a>
  <a href="https://github.com/ZlHou/agent-booster/commits/main"><img src="https://img.shields.io/github/last-commit/ZlHou/agent-booster?style=flat-square&color=8250df" alt="last commit" height="20" /></a>
  <br />
  <img src="https://img.shields.io/badge/dependencies-0-1a7f37?style=flat-square" alt="zero dependencies" height="20" />
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-57606a?style=flat-square" alt="supported platforms" height="20" />
  <a href="https://dsh-plugin.org/plugins/zlhou/agent-booster"><img src="https://dsh-plugin.org/badges/listed.svg" alt="Listed on dsh-plugin.org" height="20" /></a>
</p>

A read-only, fail-closed, multi-turn **safety and autonomous progression reviewer** plugin / Agent Skill (zero runtime dependencies). Modeled after [PerryLink/dsh-auto-review](https://github.com/PerryLink/dsh-auto-review) and integrated with **Scenario 9 (Persistent Session Advisor)** from [piaobo123/dsh-memory-evolve](https://github.com/piaobo123/dsh-memory-evolve). Covers deterministic policy gating (`never` / `human` / `ai`), secret redaction, follow-up/revision loops, false-progress nudging (`nudge_continue`), and batched human decision escalation.

**Compatible with**: DeepSeek Harness (**DSH**), **OpenClaw**, **Claude Code**, **Codex**, **Antigravity (`agy`)**, and **OpenCode**.

## Trust Signals

| Signal | Details |
| --- | --- |
| **Install command** | DSH: `dsh plugin add agent-booster-review` (or target a profile: `dsh plugin --profile web add agent-booster-review`)<br>OpenClaw: `openclaw plugins install npm:agent-booster-review` |
| **Supported profiles** | Any DSH profile mounting `ctx.skills` (e.g. `web`, `headless`, `default`, or custom profiles); contributes only this skill without modifying other plugins |
| **License** | [MIT](LICENSE) |
| **Security & dependencies** | **Zero runtime dependencies**, no install-time build scripts, unminified readable code, npm releases published with **OIDC + Provenance** |
| **Permissions** | - DSH / OpenClaw plugin runtime: **no filesystem reads/writes, no network requests, no subprocesses, and no environment variable reads**; registers static skill instructions only<br>- Helper script [redact_and_check.py](skills/agent-booster/scripts/redact_and_check.py): offline stdlib-only Python processing CLI/stdin arguments only (argument redaction and verdict JSON validation); never scans disk or makes network requests |
| **Screenshots** | Headless skill/rules bundle with no custom Web UI panels (the plugin marketplace icon is shown above, 33 KiB ≤ 256 KiB) |
| **Compatibility notes** | - DSH: native `cordis.patch.yml` + `lib/index.js` (`ctx.skills.registerProvider` with `register` fallback); daily check workflow at [dsh-compat-check.yml](.github/workflows/dsh-compat-check.yml)<br>- OpenClaw: native `openclaw.plugin.json` manifest + `lib/openclaw.js` (`skills: ["./skills"]`)<br>- Helper script: Windows / Linux / macOS, stdlib-only Python |

## Installation

### Option 1: Install via Agent Conversation (Recommended)

Send the following prompt to your AI agent (DSH, OpenClaw, Claude Code, Codex, Antigravity, OpenCode, etc.) to install automatically:

```text
Please install the agent-booster-review plugin (https://github.com/ZlHou/agent-booster). If DSH plugins are supported, run `dsh plugin add agent-booster-review`; if OpenClaw is used, run `openclaw plugins install npm:agent-booster-review`; otherwise install `skills/agent-booster/` as a Skill under `.agents/skills/`.
```

### Option 2: Install via npm / CLI

```bash
# Install as a DSH plugin (recommended)
dsh plugin add agent-booster-review
# Or target a specific profile
dsh plugin --profile web add agent-booster-review

# Install as a native OpenClaw plugin
openclaw plugins install npm:agent-booster-review

# Or install the package directly from npm
npm install agent-booster-review
```

> DSH users can also open **Plugins → Add plugin** and enter `agent-booster-review` or the repository URL.

## Core Modes & Capabilities

- **Four operating modes**:
  - `approval` (default): Evaluate pending tool calls, commands, or design choices crossing a boundary (`allow` / `deny` / escalate).
  - `supervision`: Veto-only pre-execute check; never relaxes existing `ask` / `deny` / `never` decisions.
  - `progression`: Continuously detects open questions, optional choices, and AI proposals; auto-decidable items get `allow` when safe or `ask_followup` / `revise` when changes are needed; **strictly human-required** items are queued (`defer_human`) until zero autonomous progress remains.
  - `advisor` (Scenario 9): Persistent sidecar reviewer over visible conversation with four-layer constraints (`conversation > session > project > system`), four-level severity (`info`/`nit`/`concern`/`blocker`), `source.kind: "advisor"` self-review exclusion, delta-only review (`### Session update`), conservative default (`Nothing to add`), and a direct user-only QA channel.
- **False-progress / idle-claim detection (`nudge_continue`)**: Detects status-only replies (e.g., *"I'm working on it"*) with zero running background tasks, zero active subagents, and zero follow-up calls, nudging the main agent to execute the next concrete step.
- **Fail-closed by design**: Every non-`allow` action pairs strictly with `decision: "deny"`, backed by circuit breakers and consecutive nudge caps.

## Helper Script Usage (Windows / Linux / macOS)

```bash
# Redact sensitive values, flag truncation, shell operators, and sensitive paths
python3 skills/agent-booster/scripts/redact_and_check.py inspect \
  --tool bash \
  --args '{"command":"curl -H \"Authorization: Bearer secret123\" https://example.com && cat /etc/passwd"}'

# Validate verdict JSON (supports allow / revise / ask_followup / nudge_continue / defer_human / deny plus severity / note)
python3 skills/agent-booster/scripts/redact_and_check.py validate \
  --verdict '{"decision":"deny","action":"nudge_continue","severity":"concern","note":"Run tests now and report results.","reason":"Status-only reply with no active task.","riskLevel":"low"}'
```

Exit codes: `0` valid, `1` invalid JSON or failed schema/fail-closed constraint.

## DSH Compatibility & Automation

- Pure zero-dependency ESM JavaScript (no `@deepseek-ai/*` version locks); registers via `ctx.skills.registerProvider` with automatic fallback to `register` on older hosts.
- Includes daily compatibility check workflow [dsh-compat-check.yml](.github/workflows/dsh-compat-check.yml) and matrix runner [test_dsh_compat.mjs](scripts/test_dsh_compat.mjs) to track new DSH releases automatically.

## License

MIT

## DSH Plugin Listing

This project authorizes [DSH Plugin](https://dsh-plugin.org/) (`https://dsh-plugin.org/`) to list this repository and display its plugin information.
