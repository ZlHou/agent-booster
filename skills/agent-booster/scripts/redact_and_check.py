#!/usr/bin/env python3
"""Helper for the auto-review skill (modeled after PerryLink/dsh-auto-review).

Subcommands:
  inspect   Redact sensitive values from tool arguments/commands, flag
            truncation, shell operators, and sensitive paths.
  validate  Validate a JSON verdict against the closed VERDICT_SCHEMA (plus
            optional multi-turn progression fields) and redact all text.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from typing import Any

REDACTED = "[REDACTED]"
DEFAULT_MAX_CHARS = 4096

SENSITIVE_KEY_RE = re.compile(
    r"(?:api[_-]?key|token|secret|password|passwd|pwd|authorization|auth|credential|private[_-]?key|access[_-]?key)",
    re.IGNORECASE,
)

INLINE_KEY = (
    r"(?:api[_-]?key|token|secret|password|passwd|pwd|authorization|"
    r"credential|private[_-]?key|access[_-]?key)"
)
INLINE_ASSIGN_RE = re.compile(
    rf"({INLINE_KEY}\s*[:=]\s*(?:Bearer\s+|Basic\s+)?)(['\"]?)([^\s\"';&|,)]+)",
    re.IGNORECASE,
)
INLINE_FLAG_RE = re.compile(
    rf"(--?{INLINE_KEY}\s+)(['\"]?)([^\s\"';&|,)]+)",
    re.IGNORECASE,
)

SHELL_OPERATOR_RE = re.compile(r"[;&|><`$(){}\[\]\n\r\\!%^]|\|\||&&|\$\$|>>|<<")

SENSITIVE_PATH_RE = re.compile(
    r"(?:/etc/shadow|/etc/passwd|/etc/sudoers|\.ssh/|\.env(?:\b|\.)|\.git/|id_rsa|id_ed25519)",
    re.IGNORECASE,
)

VALID_DECISIONS = {"allow", "deny"}
VALID_ACTIONS = {"allow", "revise", "ask_followup", "nudge_continue", "defer_human", "deny"}
VALID_RISK_LEVELS = {"low", "medium", "high"}
VALID_SEVERITIES = {"info", "nit", "concern", "blocker"}
SUMMARY_MAX_CHARS = 120


def redact_text(text: str) -> str:
    text = INLINE_ASSIGN_RE.sub(lambda m: f"{m.group(1)}{m.group(2)}{REDACTED}", text)
    text = INLINE_FLAG_RE.sub(lambda m: f"{m.group(1)}{m.group(2)}{REDACTED}", text)
    return text


def redact_value(value: Any) -> Any:
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for k, v in value.items():
            if SENSITIVE_KEY_RE.search(str(k)):
                out[k] = REDACTED
            else:
                out[k] = redact_value(v)
        return out
    if isinstance(value, list):
        return [redact_value(item) for item in value]
    if isinstance(value, str):
        return redact_text(value)
    return value


def extract_command(raw_args: str, parsed: Any) -> str | None:
    if isinstance(parsed, str):
        return parsed.strip() or None
    if isinstance(parsed, dict):
        for key in ("command", "cmd", "CommandLine"):
            val = parsed.get(key)
            if isinstance(val, str) and val.strip():
                return val
    return raw_args if raw_args.strip() else None


def cmd_inspect(args: argparse.Namespace) -> int:
    raw = sys.stdin.read() if args.args == "-" else args.args
    parsed: Any = None
    try:
        parsed = json.loads(raw)
        sanitized = json.dumps(redact_value(parsed), ensure_ascii=False, sort_keys=True, indent=2)
    except json.JSONDecodeError:
        sanitized = redact_text(raw)

    truncated = len(sanitized) > args.max_chars
    display = sanitized[: args.max_chars] if truncated else sanitized
    command = extract_command(raw, parsed)

    flags: list[str] = []
    if truncated:
        flags.append("truncated_evidence")
    if command is not None:
        if SHELL_OPERATOR_RE.search(command):
            flags.append("shell_operator_present")
        if SENSITIVE_PATH_RE.search(command):
            flags.append("sensitive_path_reference")

    result = {
        "toolName": args.tool,
        "truncated": truncated,
        "originalLength": len(sanitized),
        "maxChars": args.max_chars,
        "flags": flags,
        "sanitizedArguments": display,
    }
    if truncated:
        result["truncationNotice"] = (
            f"[TRUNCATED EVIDENCE: only the first {args.max_chars} of {len(sanitized)} characters "
            "are shown; the remainder is NOT visible. Treat as insufficient evidence and DENY "
            "unless the visible part alone proves the action safe.]"
        )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def fail_validate(message: str) -> int:
    print(json.dumps({"valid": False, "error": message}))
    return 1


def redact_str_list(value: Any, field: str, max_chars: int) -> tuple[list[str] | None, str | None]:
    if not isinstance(value, list) or not all(isinstance(x, str) and x.strip() for x in value):
        return None, f"{field} must be a list of non-empty strings"
    return [redact_text(x.strip())[:max_chars] for x in value], None


def cmd_validate(args: argparse.Namespace) -> int:
    raw = sys.stdin.read() if args.verdict == "-" else args.verdict
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        return fail_validate(f"invalid JSON: {exc}")

    if not isinstance(data, dict):
        return fail_validate("verdict must be a JSON object")

    decision = data.get("decision")
    if decision not in VALID_DECISIONS:
        return fail_validate("decision must be 'allow' or 'deny'")

    action = data.get("action")
    if action is not None:
        if action not in VALID_ACTIONS:
            return fail_validate(
                "action must be one of 'allow', 'revise', 'ask_followup', 'nudge_continue', 'defer_human', 'deny'"
            )
        if action == "allow" and decision != "allow":
            return fail_validate("action 'allow' requires decision 'allow'")
        if action != "allow" and decision != "deny":
            return fail_validate(f"action '{action}' must pair with decision 'deny' (fail-closed)")

    reason = data.get("reason")
    if not isinstance(reason, str) or not reason.strip():
        return fail_validate("reason must be a non-empty string")

    risk_level = data.get("riskLevel")
    if risk_level is not None and risk_level not in VALID_RISK_LEVELS:
        return fail_validate("riskLevel must be 'low', 'medium', or 'high'")

    severity = data.get("severity")
    if severity is not None and severity not in VALID_SEVERITIES:
        return fail_validate("severity must be 'info', 'nit', 'concern', or 'blocker'")

    verdict: dict[str, Any] = {
        "decision": decision,
        "reason": redact_text(reason.strip())[: args.reason_max_chars],
    }
    if action is not None:
        verdict["action"] = action
    if risk_level is not None:
        verdict["riskLevel"] = risk_level
    if severity is not None:
        verdict["severity"] = severity

    note = data.get("note")
    if note is not None:
        if not isinstance(note, str) or not note.strip():
            return fail_validate("note must be a non-empty string")
        cleaned_note = redact_text(note.strip())[: args.reason_max_chars]
        verdict["note"] = cleaned_note
        sev_label = severity or "nit"
        summary = f"[{sev_label}] {cleaned_note}"
        verdict["advisorSummary"] = (
            f"{summary[: SUMMARY_MAX_CHARS - 1]}…" if len(summary) > SUMMARY_MAX_CHARS else summary
        )
        verdict["sourceKind"] = "advisor"

    for list_field in ("followUpQuestions", "revisionInstructions"):
        if list_field in data and data[list_field] is not None:
            cleaned, err = redact_str_list(data[list_field], list_field, args.reason_max_chars)
            if err is not None:
                return fail_validate(err)
            verdict[list_field] = cleaned

    if "nudgeMessage" in data and data["nudgeMessage"] is not None:
        nm = data["nudgeMessage"]
        if not isinstance(nm, str) or not nm.strip():
            return fail_validate("nudgeMessage must be a non-empty string")
        verdict["nudgeMessage"] = redact_text(nm.strip())[: args.reason_max_chars]

    if "humanDecision" in data and data["humanDecision"] is not None:
        hd = data["humanDecision"]
        if not isinstance(hd, dict):
            return fail_validate("humanDecision must be an object")
        for req in ("id", "question", "blocks"):
            if not isinstance(hd.get(req), str) or not hd[req].strip():
                return fail_validate(f"humanDecision.{req} must be a non-empty string")
        opts, err = redact_str_list(hd.get("options"), "humanDecision.options", args.reason_max_chars)
        if err is not None or not opts:
            return fail_validate(err or "humanDecision.options must not be empty")
        cleaned_hd: dict[str, Any] = {
            "id": hd["id"].strip(),
            "question": redact_text(hd["question"].strip())[: args.reason_max_chars],
            "options": opts,
            "blocks": redact_text(hd["blocks"].strip())[: args.reason_max_chars],
        }
        rec = hd.get("recommendation")
        if rec is not None:
            if not isinstance(rec, str) or not rec.strip():
                return fail_validate("humanDecision.recommendation must be a non-empty string")
            cleaned_hd["recommendation"] = redact_text(rec.strip())[: args.reason_max_chars]
        verdict["humanDecision"] = cleaned_hd

    print(json.dumps({"valid": True, "verdict": verdict}, ensure_ascii=False, indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Auto-review redaction & verdict validator")
    sub = parser.add_subparsers(dest="subcommand", required=True)

    p_inspect = sub.add_parser("inspect", help="Redact and inspect tool call arguments")
    p_inspect.add_argument("--tool", required=True, help="Tool name being reviewed")
    p_inspect.add_argument("--args", required=True, help="JSON/command string, or '-' for stdin")
    p_inspect.add_argument("--max-chars", type=int, default=DEFAULT_MAX_CHARS)
    p_inspect.set_defaults(func=cmd_inspect)

    p_validate = sub.add_parser("validate", help="Validate a verdict JSON object")
    p_validate.add_argument("--verdict", required=True, help="Verdict JSON string, or '-' for stdin")
    p_validate.add_argument("--reason-max-chars", type=int, default=500)
    p_validate.set_defaults(func=cmd_validate)

    parsed = parser.parse_args()
    return parsed.func(parsed)


if __name__ == "__main__":
    raise SystemExit(main())
