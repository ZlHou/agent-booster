# Auto-Review Policy & Configuration Reference

Distilled from `PerryLink/dsh-auto-review` and extended with multi-turn
autonomous progression controls, persistent session advisor settings, delivery
review, and redacted JSONL audit logging.

## Policy Values (`ToolReviewPolicy`)

| Value | Behavior |
|---|---|
| `ai` | Send sanitized evidence to the read-only AI reviewer (`allow` / `deny` / loop action). |
| `human` | Route to the Deferred Human Decision Queue; escalate when no unblocked work remains. |
| `never` | Reject deterministically before AI review or human escalation. |

## Progression Loop Actions (`ReviewAction`)

| Action | `decision` | Effect |
|---|---|---|
| `allow` | `allow` | Approved; main agent proceeds immediately. |
| `ask_followup` | `deny` | Do not proceed on this item yet; ask 1–3 targeted follow-up questions. |
| `revise` | `deny` | Reject the current proposal; return concrete modification instructions and re-review. |
| `nudge_continue` | `deny` | Main agent emitted a status-only reply with no running background tasks, active subagents, or follow-up calls; nudge it to execute the next concrete step immediately. |
| `defer_human` | `deny` | Enqueue in the Deferred Human Decision Queue; skip this blocked branch and keep advancing other tasks. |
| `deny` | `deny` | Hard stop for this unsafe action; report redacted reason. |

> Mapping every non-`allow` action to `decision: "deny"` keeps fail-closed
> compatibility with strict `dsh-auto-review` consumers.

## Recommended Strict Defaults

```yaml
toolsPolicy:
  default: human
  overrides:
    bash: ai

riskRules:
  - field: arguments
    pattern: '(killall|pkill|taskkill|Stop-Process)'
    policy: never
  - field: arguments
    pattern: '(sudo|chmod\s+777)'
    policy: human

reviewerTimeoutMs: 30000
fallbackPolicy: rejected      # rejected | delegate | allow-once
guardAutoAllowed: false       # when true, supervision mode is veto-only
guardFallbackPolicy: deny     # deny | allow
maxReviewsPerTurn: 5
maxFailuresPerTurn: 2

progressionLoop:
  enabled: true
  maxRoundsPerItem: 3         # max ask_followup + revise rounds before defer_human/deny
  maxTotalRounds: 12          # session-level autonomous loop cap
  batchHumanDecisions: true   # defer strictly human-required items until zero unblocked work remains

idleClaimDetection:
  enabled: true
  requireZeroActiveTasks: true     # trigger only when no background tasks are running
  requireZeroActiveSubagents: true # trigger only when no subagents are running
  requireNoFollowUpTurn: true      # trigger only when no tool call or continuation is queued
  maxConsecutiveNudges: 3          # escalate to user if main agent stalls repeatedly

advisor:                           # persistent session advisor mode
  enabled: true
  visibleSurfaceOnly: true         # observe user + agent reply text for dialogue review
  excludeAdvisorSource: true       # filter source.kind === "advisor" (no self-review)
  deltaOnly: true                  # review only "### Session update" since last round
  injectInfo: false                # info severity is record-only by default
  summaryMaxChars: 120             # user-facing folded notice summary cap
  conservativeDefault: "Nothing to add"
  constraintLayers:                # most local wins on conflict
    - system
    - project
    - session
    - conversation

deliveryReview:                    # optional second-layer review before final handoff
  enabled: false
  readOnlySubagent: true
  highSeverityAction: revise       # revise | defer_human

auditLog:                          # offline redacted JSONL audit trail
  enabled: true
  path: ".agent-booster/audit.jsonl"
  fsync: true
  guardianSummaryMaxChars: 240

riskPolicy:
  maxAutoAllow: medium        # low | medium | high
  onHighRisk: defer_human     # defer_human | reject

circuitBreaker:
  consecutiveDenies: 2
  windowDenies: 5
  windowSize: 20
  action: reject              # delegate | reject | abort-turn
```

## Deferred Human Decision Queue Schema

```json
{
  "id": "dec-001",
  "question": "Should we drop the legacy v1 API endpoint or keep it deprecated?",
  "options": [
    "Keep v1 deprecated for one release",
    "Remove v1 immediately (breaking change)"
  ],
  "recommendation": "Keep v1 deprecated for one release",
  "riskLevel": "high",
  "blocks": "Final API cleanup and release notes"
}
```

## Extended Verdict Schema

```json
{
  "type": "object",
  "properties": {
    "decision": { "type": "string", "enum": ["allow", "deny"] },
    "action": {
      "type": "string",
      "enum": ["allow", "revise", "ask_followup", "nudge_continue", "defer_human", "deny"]
    },
    "severity": {
      "type": "string",
      "enum": ["info", "nit", "concern", "blocker"]
    },
    "note": { "type": "string" },
    "reason": { "type": "string", "minLength": 1 },
    "riskLevel": { "type": "string", "enum": ["low", "medium", "high"] },
    "followUpQuestions": { "type": "array", "items": { "type": "string" } },
    "revisionInstructions": { "type": "array", "items": { "type": "string" } },
    "nudgeMessage": { "type": "string" },
    "humanDecision": {
      "type": "object",
      "properties": {
        "id": { "type": "string" },
        "question": { "type": "string" },
        "options": { "type": "array", "items": { "type": "string" } },
        "recommendation": { "type": "string" },
        "blocks": { "type": "string" }
      },
      "required": ["id", "question", "options", "blocks"]
    }
  },
  "required": ["decision", "reason"]
}
```

## Best-Effort Redaction & Truncation

- **Object keys**: `api_key`, `apikey`, `token`, `secret`, `password`, `passwd`,
  `pwd`, `authorization`, `auth`, `credential`, `private_key`, `access_key`
  (case-insensitive, `-`/`_` tolerant).
- **Inline strings**: `KEY=VALUE`, `KEY: VALUE` (including `Bearer` / `Basic`),
  and `--flag VALUE` / `-flag VALUE`.
- **Replacement token**: `[REDACTED]`.
- **Truncation rule**: If rendered arguments exceed `4096` chars, append a
  truncation notice and treat as insufficient evidence (`deny` / `ask_followup`).
