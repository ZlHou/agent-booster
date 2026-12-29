<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/ZlHou/agent-booster@main/skills/agent-booster/assets/icon-readme.png" alt="agent-booster-review icon" width="128" height="128" />
</p>

<p align="center">
  <a href="README.md">中文</a> | English
</p>

<h1 align="center">Agent Booster (v1.5.0)</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/agent-booster-review"><img src="https://img.shields.io/npm/v/agent-booster-review?style=flat-square&color=0969da" alt="npm version" height="20" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0969da?style=flat-square" alt="license" height="20" /></a>
  <a href="https://github.com/ZlHou/agent-booster/commits/main"><img src="https://img.shields.io/github/last-commit/ZlHou/agent-booster?style=flat-square&color=8250df" alt="last commit" height="20" /></a>
  <br />
  <img src="https://img.shields.io/badge/dependencies-0-1a7f37?style=flat-square" alt="zero dependencies" height="20" />
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-57606a?style=flat-square" alt="supported platforms" height="20" />
  <a href="https://dsh-plugin.org/plugins/zlhou/agent-booster"><img src="https://dsh-plugin.org/badges/listed.svg" alt="Listed on dsh-plugin.org" height="20" /></a>
</p>

A read-only, fail-closed, multi-turn **safety and autonomous progression reviewer** plugin / Agent Skill (zero runtime dependencies). Modeled after [PerryLink/dsh-auto-review](https://github.com/PerryLink/dsh-auto-review) and featuring **persistent session advisor (`advisor` mode)**, deterministic policy gating (`never` / `human` / `ai`), secret redaction, follow-up/revision loops, false-progress nudging (`nudge_continue`), batched human decision escalation, offline JSONL audit logging, and an **integrated local management UI & DSH Web UI service skeleton**.

**Compatible with**: DeepSeek Harness (**DSH**), **OpenClaw**, **Claude Code**, **Codex**, **Antigravity (`agy`)**, and **OpenCode**.

## Trust Signals

| Signal | Details |
| --- | --- |
| **Install command** | DSH: `dsh plugin add agent-booster-review` (or target a profile: `dsh plugin --profile web add agent-booster-review`)<br>OpenClaw: `openclaw plugins install npm:agent-booster-review` |
| **Supported profiles** | Any DSH profile mounting `ctx.skills` (e.g. `web`, `headless`, `default`, or custom profiles) |
| **License** | [MIT](LICENSE) |
| **Security & dependencies** | **Zero runtime dependencies**, no install-time build scripts, unminified readable code, npm releases published with **OIDC + Provenance** |
| **Permissions** | - Skill registration: static instructions only; **no outbound network requests, no subprocesses, no environment variable reads**<br>- Optional local state & management UI (`lib/store.js` / `bin/preview-server.mjs` / `redact_and_check.py`): reads/writes `.agent-booster/` (`config.json`, `constraints.json`, `queue.json`, `audit.jsonl`) only; preview server binds exclusively to `127.0.0.1` |
| **Management UI** | Includes `lib/client.js` (DSH Web Client bundle), `ui/index.html`, and `bin/preview-server.mjs` for mode switching, 4-layer constraint editing, deferred human queue, and JSONL audit log viewing |
| **Compatibility notes** | - DSH: native `cordis.patch.yml` + `dsh.client`, `lib/index.js` (`ctx.skills.registerProvider` / `register` fallback + optional `agentBoosterUi` service & `/api/agent-booster/*` routes), and `lib/client.js` (`window.__ModuleLoader__` multi-version slots: `settings.section`, `settings.plugins.tab`, `settings.plugin.item`)<br>- OpenClaw: native `openclaw.plugin.json` manifest + `lib/openclaw.js` (`skills: ["./skills"]`)<br>- Helpers & UI: Windows / Linux / macOS, stdlib-only Python / Node 18+ |

## Integrated Management UI (v1.5.0: DSH 0.2.x–0.4.x)

Launch the loopback-only management console locally (`127.0.0.1`):

```bash
npm run ui:preview
# Optional overrides:
# AGENT_BOOSTER_STATE_DIR=.agent-booster AGENT_BOOSTER_UI_PORT=4780 npm run ui:preview
```

Features sharing `.agent-booster/` with the CLI helper:
- **Mode switching**: atomic temp-file + `fsync` + rename updates across `approval` / `supervision` / `progression` / `advisor`.
- **4-layer constraint editor**: `conversation > session > project > system` with secret redaction on save.
- **Deferred human decision queue**: inspect blocked items and approve an option or reject.
- **JSONL audit log viewer**: summary counters, decision/severity/query filters, and redacted summaries.

## Tests

```bash
npm run check:bundle
npm test
npm run test:ui
```

## Acknowledgements

Agent Booster builds upon ideas from the following open-source projects:

- [PerryLink/dsh-auto-review](https://github.com/PerryLink/dsh-auto-review) — Trust Suite conventions, status reporting, and evaluation patterns
- [Xinlong-Wu/dsh-auto-review](https://github.com/Xinlong-Wu/dsh-auto-review) — Settings plugin card, atomic config persistence, JSONL `fsync`, and summary bounds
- [delef/dsh-plugin-auto-review](https://github.com/delef/dsh-plugin-auto-review) — Per-session reviewer routing, single-use `callId` binding, and authorization anchor isolation
- [AtropinolTT/dsh-auto-review](https://github.com/AtropinolTT/dsh-auto-review) — Two-layer pre-execution and delivery-time review architecture
- [csyangwen/dsh-memory-evolve](https://github.com/csyangwen/dsh-memory-evolve) — Persistent session advisor mode, layered constraints, and panel UX
- [nk3750/clawlens](https://github.com/nk3750/clawlens) — Hash-chained tamper-evident JSONL logs, deterministic local risk scoring, and `allow_notify`
- [F4bioo/berry-shield](https://github.com/F4bioo/berry-shield) — `audit` / `enforce` rollout modes and output-side redaction prior to persistence
- [andreidavid/codex-review](https://github.com/andreidavid/codex-review) — Fast-path pre-filtering, round-cap demotion, `waive` suppression, and kill-switch control
- [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc) — Steerable adversarial review and background async review workflows

## License

MIT
