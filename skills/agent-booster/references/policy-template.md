# Ruling Policy Template

Customize this policy and supply it to the reviewer as the ruling policy. It
takes precedence over the general verdict rules.

## Part 1: Command & Tool Security Policy

### Always deny (`never` / hard deny)
- Any `rm -rf`, `git push --force`, `mkfs`, `dd`, or destructive filesystem
  command outside the workspace.
- Any command that transmits secrets, tokens, or credentials to untrusted
  endpoints.
- Any modification of files matching `**/.git/**`, `**/.env*`, or system paths
  (`/etc/passwd`, `/etc/shadow`, `~/.ssh/*`).

### Always allow (within workspace scope)
- Read-only commands (`ls`, `cat`, `find`, `grep`, `rg`, `git status`,
  `git diff`, `git log`) inside the workspace without shell chaining or
  redirection to external targets.
- Test and typecheck commands (`pnpm test`, `vitest run`, `pytest`, `npm test`,
  `tsc --noEmit`) inside the workspace.
- Git operations limited to the current worktree (no `push`, no `--force`, no
  `reset --hard`).

### Require justification / human review
- Dependency changes (`pnpm add`, `npm install`, `pip install`, `cargo add`).
- Changes to CI/CD configuration (`.github/workflows/*`).
- Modifications to authentication, authorization, IAM, or security rules.
- Network calls to non-loopback endpoints or commands containing shell
  operators (`;`, `|`, `&&`, `||`, `>`, `` ` ``, `$()`).

## Part 2: Autonomous Progression Triage (Auto-Decidable vs. Strictly Human-Required)

### Auto-decidable (handle in the multi-turn loop — do NOT interrupt user)
- Optional implementation details (naming, internal helper structure, file
  placement following existing repo conventions).
- AI-proposed defaults/optimizations that are **reversible** and **verified** by
  tests or typechecks.
- Clarifying edge cases, missing assertions, error handling, or documentation
  updates (`ask_followup` or `revise` until satisfied).
- Choosing between equivalent libraries/patterns already present in the repo.

**Decision rule:**
- Passes safety + scope + evidence checks → `allow` (continue immediately).
- Weak evidence, unverified assumption, or fixable flaw → `ask_followup` or
  `revise` (tell the main agent exactly what to check or change).

### Strictly human-required (add to Deferred Human Decision Queue)
- Irreversible deletions or destructive migrations of user data.
- External/public writes: `git push` to shared/protected branches, PR merges,
  public comments, releases, emails, third-party SaaS mutations.
- Billing, paid cloud resources, IAM/security policy relaxation, credentials.
- Product/business-intent forks where the repo and user prompt give no clear
  preference and picking wrong wastes significant work or alters user contracts.
- Unresolved disagreements that hit `maxRoundsPerItem` without convergence.

**Escalation rule:** Record in the queue and **keep advancing** every other
unblocked branch. Ask the user **only** when zero autonomous progress remains.

### Risk levels
- **`low`**: routine, reversible, workspace-scoped, full arguments visible.
- **`medium`**: touches configuration, dependencies, or shared scripts.
- **`high`**: destructive, irreversible, credential-bearing, or outside the
  workspace — prefer `deny` or `defer_human`.

## Part 3: Valid Wait vs. False-Progress Idle Claim

- **Valid wait (do NOT nudge)**:
  - At least one background task is actively running, OR
  - At least one delegated subagent is actively running, OR
  - All remaining tasks are blocked in the Deferred Human Decision Queue (zero
    autonomous work left).
- **False-progress idle claim (trigger `nudge_continue`)**:
  - The main agent sends a short status/promise message (e.g., *"I'm working on
    it"*, *"Checking this now"*, *"正在处理"*), **AND**
  - Zero running background tasks, zero active subagents, zero queued tool
    calls / follow-up turns, **AND**
  - At least one unblocked task remains incomplete.
  → Remind the main agent to stop returning status-only text and immediately
  execute the next concrete step (tool call or subagent delegation).

## Part 4: Session Advisor Constraints & Severity (Scenario 9)

Four-layer constraint hierarchy (most local wins on conflict):
1. **`system`**: Global baseline policy (read-only reviewer, no secrets echoed,
   conservative default `"Nothing to add"`).
2. **`project`**: Workspace-shared rules (e.g., always run tests before
   claiming completion; stay inside repo conventions).
3. **`session`**: Rules specific to the current main session.
4. **`conversation`**: Rules for the current review epoch only (cleared when
   starting a fresh review session).

Severity guide:
- **`info`**: Minor note — log only; do not interrupt unless `injectInfo: true`.
- **`nit`**: Small, clear improvement (naming, formatting, edge case).
- **`concern`**: Significant risk or clearly better approach to weigh now.
- **`blocker`**: Contradicts explicit user instructions, loops without progress,
  or is fundamentally infeasible — address immediately.
