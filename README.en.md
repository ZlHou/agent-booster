# Agent Booster (自动评审推进器)

**中文**: [README.md](./README.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A read-only, fail-closed safety and autonomous progression reviewer plugin & cross-platform Agent Skill. Modeled after [PerryLink/dsh-auto-review](https://github.com/PerryLink/dsh-auto-review) and extended with a **multi-turn follow-up/revision loop**, **false-progress / idle-claim nudging (`nudge_continue`)**, and **batched human decision escalation**.

## Key Capabilities

- **Deterministic policy gate**: Evaluates `never` / `human` / `ai` rules before invoking model review.
- **Secret redaction & risk flags**: Zero-dependency script `skills/agent-booster/scripts/redact_and_check.py` redacts sensitive keys and inline credentials to `[REDACTED]`, flags shell operators and sensitive paths, and treats truncated arguments as insufficient evidence.
- **Multi-turn autonomous progression (`progression`)**:
  - Detects explicit/implicit questions, optional choices, and proposals in the conversation.
  - Auto-decidable items: `allow` when safe and verified; `ask_followup` or `revise` when evidence is incomplete or changes are needed.
  - Strictly human-required items: queued via `defer_human` while other unblocked work continues; escalated in one consolidated packet only when zero autonomous progress remains.
- **False-progress / idle-claim detection (`nudge_continue`)**: Detects status-only replies with zero running background tasks, zero active subagents, and zero follow-up calls, automatically nudging the main agent to execute the next concrete step.
- **Scenario 9 persistent session advisor (`advisor`)**: Integrated from [piaobo123/dsh-memory-evolve](https://github.com/piaobo123/dsh-memory-evolve), adding four-layer constraints (`conversation > session > project > system`), four-level severity (`info`/`nit`/`concern`/`blocker`), `source.kind: "advisor"` self-review exclusion, delta-only review (`### Session update`), conservative default (`Nothing to add`), and a direct user-only QA channel.
- **Fail-closed by design**: Every non-`allow` action pairs with `decision: "deny"`, with configurable timeouts, circuit breakers, and stall caps.

## Multi-Harness Compatibility

| Harness | Entry / Manifest | Install |
| --- | --- | --- |
| **DeepSeek Harness (DSH)** | `lib/index.js` + `cordis.patch.yml` | `dsh plugin add agent-booster-review` |
| **OpenClaw** | `lib/openclaw.js` + `openclaw.plugin.json` | Via ClawHub / npm |
| **Claude Code** | `.claude-plugin/plugin.json` + `skills/` | Load `.claude-plugin` / `skills/agent-booster` |
| **Codex / OpenCode / Antigravity (agy)** | `skills/agent-booster/SKILL.md` | Place in `.agents/skills/agent-booster/` or global skills dir |

## Verification

```bash
# Build and verify lib/skill-content.js
npm run build
npm run check:bundle

# Run Python unit tests
npm test

# Dry-run npm tarball
npm pack --dry-run
```

## Automated Publishing (npm / ClawHub)

- **npm Trusted Publishing (OIDC)**: `.github/workflows/publish.yml` runs tests, verifies the skill bundle and release tag, and publishes via `npm publish --provenance --access public` on GitHub Release publication (or manual dispatch).
- **ClawHub**: `.github/workflows/clawhub-publish.yml` publishes the OpenClaw plugin package when `CLAWHUB_TOKEN` is configured (dry-run otherwise).
- **Daily DSH compatibility check**: `.github/workflows/dsh-compat-check.yml` checks new `@deepseek-ai/dsh` releases daily.

## License

[MIT](./LICENSE) © 2026 ZlHou
