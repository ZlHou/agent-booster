#!/usr/bin/env python3
"""Offline helper for Agent Booster (read-only, fail-closed review skill).

Subcommands:
  inspect        Redact sensitive values, compute deterministic risk score/tags,
                 and flag truncation, shell operators, and sensitive paths.
  redact-output  Scan and redact secrets/PII from tool outputs or outgoing text
                 before persistence (supports enforce / audit dry-run modes).
  validate       Validate a JSON verdict against the closed VERDICT_SCHEMA (plus
                 multi-turn progression, advisor, and allow_notify fields).
  log            Validate, redact, hash-chain (prevHash/sha256), and append an
                 audit record to a local JSONL file with fsync.
  verify         Verify SHA-256 hash-chain integrity of an audit JSONL file.
  waive          Append a hash-chained waiver record for a disputed finding ID.
  status         Summarize mode, enforcement, kill-switch, counts, and recent logs.
  mode           Read active mode, enforcement, and kill-switch state.
  set-mode       Atomically switch active mode/enforcement in local JSON config.
"""

from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from typing import Any

REDACTED = "[REDACTED]"
DEFAULT_MAX_CHARS = 4096
GENESIS_HASH = "0" * 64
DEFAULT_MAX_ROUNDS = 8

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

DESTRUCTIVE_CMD_RE = re.compile(
    r"(?:\brm\s+-[a-zA-Z]*r[a-zA-Z]*f\b|\brm\s+-[a-zA-Z]*f[a-zA-Z]*r\b|"
    r"\bgit\s+push\s+(?:--force|-f)\b|\bgit\s+reset\s+--hard\b|"
    r"\bdrop\s+(?:table|database)\b|\bmkfs\b|\bchmod\s+777\b|\bdd\s+if=)",
    re.IGNORECASE,
)

REMOTE_NET_RE = re.compile(
    r"(?:\bcurl\b|\bwget\b|\bssh\b|\bscp\b|\brsync\b|\binvoke-webrequest\b|\bnc\b)",
    re.IGNORECASE,
)

VALID_DECISIONS = {"allow", "deny"}
VALID_ACTIONS = {
    "allow",
    "allow_notify",
    "revise",
    "ask_followup",
    "nudge_continue",
    "defer_human",
    "deny",
    "waive",
}
VALID_RISK_LEVELS = {"low", "medium", "high"}
VALID_SEVERITIES = {"info", "nit", "concern", "blocker"}
VALID_MODES = {"approval", "supervision", "progression"}
LEGACY_MODE_ALIASES = {"advisor": "progression"}


def normalize_mode(mode: str | None) -> str | None:
    if not isinstance(mode, str):
        return None
    cleaned = mode.strip()
    if cleaned in VALID_MODES:
        return cleaned
    return LEGACY_MODE_ALIASES.get(cleaned)
VALID_ENFORCEMENTS = {"enforce", "audit"}
VALID_REVIEWER_PATHS = {"inline", "subagent", "advisor", "rule", "delivery"}
SUMMARY_MAX_CHARS = 120
GUARDIAN_SUMMARY_MAX_CHARS = 240
DEFAULT_MODE = "approval"
DEFAULT_ENFORCEMENT = "enforce"


def redact_text_with_count(text: str) -> tuple[str, int]:
    count = 0

    def _repl(m: re.Match[str]) -> str:
        nonlocal count
        count += 1
        return f"{m.group(1)}{m.group(2)}{REDACTED}"

    text = INLINE_ASSIGN_RE.sub(_repl, text)
    text = INLINE_FLAG_RE.sub(_repl, text)
    return text, count


def redact_text(text: str) -> str:
    cleaned, _ = redact_text_with_count(text)
    return cleaned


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


def canonical_json(obj: dict[str, Any]) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def compute_record_hash(record_without_hash: dict[str, Any]) -> str:
    payload = canonical_json(record_without_hash).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def read_last_chain_hash(log_path: Path) -> str:
    if not log_path.exists():
        return GENESIS_HASH
    last_hash = GENESIS_HASH
    try:
        with open(log_path, "r", encoding="utf-8") as fh:
            for raw_line in fh:
                stripped = raw_line.strip()
                if not stripped:
                    continue
                try:
                    rec = json.loads(stripped)
                except json.JSONDecodeError:
                    continue
                if isinstance(rec, dict) and isinstance(rec.get("hash"), str) and rec["hash"]:
                    last_hash = rec["hash"]
    except OSError:
        return GENESIS_HASH
    return last_hash


def append_chained_record(log_path: Path, record: dict[str, Any]) -> dict[str, Any]:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    prev_hash = read_last_chain_hash(log_path)
    chained = dict(record)
    chained.pop("hash", None)
    chained["prevHash"] = prev_hash
    chained["hash"] = compute_record_hash(chained)

    is_new = not log_path.exists()
    line = json.dumps(chained, ensure_ascii=False) + "\n"
    with open(log_path, "a", encoding="utf-8") as fh:
        fh.write(line)
        fh.flush()
        os.fsync(fh.fileno())
    if is_new:
        try:
            os.chmod(log_path, 0o600)
        except OSError:
            pass
    return chained


def extract_command(raw_args: str, parsed: Any) -> str | None:
    if isinstance(parsed, str):
        return parsed.strip() or None
    if isinstance(parsed, dict):
        for key in ("command", "cmd", "CommandLine"):
            val = parsed.get(key)
            if isinstance(val, str) and val.strip():
                return val
        return None
    return raw_args if raw_args.strip() else None


def truncate_summary(text: str, max_chars: int) -> str:
    if len(text) <= max_chars:
        return text
    return f"{text[: max_chars - 1]}…"


def compute_deterministic_risk(
    command: str | None,
    flags: list[str],
    has_secret: bool,
) -> tuple[int, list[str]]:
    score = 0
    tags: list[str] = []
    if "truncated_evidence" in flags:
        score += 40
        tags.append("truncated_evidence")
    if "sensitive_path_reference" in flags:
        score += 35
        tags.append("sensitive_path")
    if "shell_operator_present" in flags:
        score += 15
        tags.append("shell_operator")
    if has_secret:
        score += 25
        tags.append("secret_detected")
    if command is not None:
        if DESTRUCTIVE_CMD_RE.search(command):
            score += 60
            tags.append("destructive_command")
        if REMOTE_NET_RE.search(command):
            score += 20
            tags.append("remote_network")
    return min(score, 100), tags


def cmd_inspect(args: argparse.Namespace) -> int:
    raw = sys.stdin.read() if args.args == "-" else args.args
    parsed: Any = None
    try:
        parsed = json.loads(raw)
        sanitized = json.dumps(redact_value(parsed), ensure_ascii=False, sort_keys=True, indent=2)
    except json.JSONDecodeError:
        sanitized = redact_text(raw)

    has_secret = REDACTED in sanitized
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

    risk_score, risk_tags = compute_deterministic_risk(command, flags, has_secret)
    fast_path_allow = risk_score == 0 and len(flags) == 0

    result: dict[str, Any] = {
        "toolName": args.tool,
        "truncated": truncated,
        "originalLength": len(sanitized),
        "maxChars": args.max_chars,
        "flags": flags,
        "riskScore": risk_score,
        "riskTags": risk_tags,
        "fastPathAllow": fast_path_allow,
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


def cmd_redact_output(args: argparse.Namespace) -> int:
    raw = sys.stdin.read() if args.text == "-" else args.text
    enforcement = args.enforcement or DEFAULT_ENFORCEMENT
    if enforcement not in VALID_ENFORCEMENTS:
        return fail_validate(f"enforcement must be one of {sorted(VALID_ENFORCEMENTS)}")

    cleaned, redacted_count = redact_text_with_count(raw)
    result: dict[str, Any] = {
        "enforcement": enforcement,
        "redactedCount": redacted_count,
        "wouldRedact": redacted_count > 0 if enforcement == "audit" else False,
        "sanitizedText": raw if enforcement == "audit" else cleaned,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def fail_validate(message: str) -> int:
    print(json.dumps({"valid": False, "error": message}))
    return 1


def redact_str_list(value: Any, field: str, max_chars: int) -> tuple[list[str] | None, str | None]:
    if not isinstance(value, list) or not all(isinstance(x, str) and x.strip() for x in value):
        return None, f"{field} must be a list of non-empty strings"
    return [redact_text(x.strip())[:max_chars] for x in value], None


def parse_and_validate_verdict(
    raw: str, reason_max_chars: int
) -> tuple[dict[str, Any] | None, str | None]:
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        return None, f"invalid JSON: {exc}"

    if not isinstance(data, dict):
        return None, "verdict must be a JSON object"

    decision = data.get("decision")
    if decision not in VALID_DECISIONS:
        return None, "decision must be 'allow' or 'deny'"

    action = data.get("action")
    if action is not None:
        if action not in VALID_ACTIONS:
            return (
                None,
                "action must be one of 'allow', 'allow_notify', 'revise', 'ask_followup', 'nudge_continue', 'defer_human', 'deny', 'waive'",
            )
        if action in ("allow", "allow_notify") and decision != "allow":
            return None, f"action '{action}' requires decision 'allow'"
        if action not in ("allow", "allow_notify", "waive") and decision != "deny":
            return None, f"action '{action}' must pair with decision 'deny' (fail-closed)"

    reason = data.get("reason")
    if not isinstance(reason, str) or not reason.strip():
        return None, "reason must be a non-empty string"

    risk_level = data.get("riskLevel")
    if risk_level is not None and risk_level not in VALID_RISK_LEVELS:
        return None, "riskLevel must be 'low', 'medium', or 'high'"

    severity = data.get("severity")
    if severity is not None and severity not in VALID_SEVERITIES:
        return None, "severity must be 'info', 'nit', 'concern', or 'blocker'"

    cleaned_reason = redact_text(reason.strip())[:reason_max_chars]
    verdict: dict[str, Any] = {
        "decision": decision,
        "reason": cleaned_reason,
        "guardianSummary": truncate_summary(cleaned_reason, GUARDIAN_SUMMARY_MAX_CHARS),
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
            return None, "note must be a non-empty string"
        cleaned_note = redact_text(note.strip())[:reason_max_chars]
        verdict["note"] = cleaned_note
        sev_label = severity or "nit"
        verdict["advisorSummary"] = truncate_summary(f"[{sev_label}] {cleaned_note}", SUMMARY_MAX_CHARS)
        verdict["sourceKind"] = "advisor"

    for list_field in ("followUpQuestions", "revisionInstructions"):
        if list_field in data and data[list_field] is not None:
            cleaned, err = redact_str_list(data[list_field], list_field, reason_max_chars)
            if err is not None:
                return None, err
            verdict[list_field] = cleaned

    if "nudgeMessage" in data and data["nudgeMessage"] is not None:
        nm = data["nudgeMessage"]
        if not isinstance(nm, str) or not nm.strip():
            return None, "nudgeMessage must be a non-empty string"
        verdict["nudgeMessage"] = redact_text(nm.strip())[:reason_max_chars]

    if "humanDecision" in data and data["humanDecision"] is not None:
        hd = data["humanDecision"]
        if not isinstance(hd, dict):
            return None, "humanDecision must be an object"
        for req in ("id", "question", "blocks"):
            if not isinstance(hd.get(req), str) or not hd[req].strip():
                return None, f"humanDecision.{req} must be a non-empty string"
        opts, err = redact_str_list(hd.get("options"), "humanDecision.options", reason_max_chars)
        if err is not None or not opts:
            return None, err or "humanDecision.options must not be empty"
        cleaned_hd: dict[str, Any] = {
            "id": hd["id"].strip(),
            "question": redact_text(hd["question"].strip())[:reason_max_chars],
            "options": opts,
            "blocks": redact_text(hd["blocks"].strip())[:reason_max_chars],
        }
        rec = hd.get("recommendation")
        if rec is not None:
            if not isinstance(rec, str) or not rec.strip():
                return None, "humanDecision.recommendation must be a non-empty string"
            cleaned_hd["recommendation"] = redact_text(rec.strip())[:reason_max_chars]
        verdict["humanDecision"] = cleaned_hd

    return verdict, None


def cmd_validate(args: argparse.Namespace) -> int:
    raw = sys.stdin.read() if args.verdict == "-" else args.verdict
    verdict, err = parse_and_validate_verdict(raw, args.reason_max_chars)
    if err is not None or verdict is None:
        return fail_validate(err or "validation failed")
    print(json.dumps({"valid": True, "verdict": verdict}, ensure_ascii=False, indent=2))
    return 0


def cmd_log(args: argparse.Namespace) -> int:
    if args.mode is not None:
        normalized_mode = normalize_mode(args.mode)
        if normalized_mode is None:
            return fail_validate(f"mode must be one of {sorted(VALID_MODES)} (legacy alias: advisor)")
        args.mode = normalized_mode
    if args.reviewer_path is not None and args.reviewer_path not in VALID_REVIEWER_PATHS:
        return fail_validate(f"reviewer-path must be one of {sorted(VALID_REVIEWER_PATHS)}")
    if args.enforcement is not None and args.enforcement not in VALID_ENFORCEMENTS:
        return fail_validate(f"enforcement must be one of {sorted(VALID_ENFORCEMENTS)}")

    raw = sys.stdin.read() if args.verdict == "-" else args.verdict
    verdict, err = parse_and_validate_verdict(raw, args.reason_max_chars)
    if err is not None or verdict is None:
        return fail_validate(err or "validation failed")

    enforcement = args.enforcement or DEFAULT_ENFORCEMENT
    max_rounds = args.max_rounds if args.max_rounds is not None else DEFAULT_MAX_ROUNDS
    demote_to_advisory = (
        args.round is not None
        and args.round > max_rounds
        and verdict["decision"] == "deny"
    )

    record: dict[str, Any] = {
        "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "decision": verdict["decision"],
        "action": verdict.get("action", verdict["decision"]),
        "riskLevel": verdict.get("riskLevel"),
        "severity": verdict.get("severity"),
        "guardianSummary": verdict["guardianSummary"],
        "toolName": redact_text(args.tool.strip()) if args.tool else None,
        "mode": args.mode,
        "reviewerPath": args.reviewer_path,
        "round": args.round,
        "enforcement": enforcement,
    }
    if enforcement == "audit" and verdict["decision"] == "deny":
        record["wouldDeny"] = True
    if args.call_id:
        record["callId"] = args.call_id.strip()
    if demote_to_advisory:
        record["demoteToAdvisory"] = True
    if "advisorSummary" in verdict:
        record["advisorSummary"] = verdict["advisorSummary"]
        record["sourceKind"] = verdict.get("sourceKind", "advisor")
    if "humanDecision" in verdict:
        record["humanDecisionId"] = verdict["humanDecision"]["id"]

    log_path = Path(args.log_file).expanduser()
    chained = append_chained_record(log_path, record)

    print(json.dumps({"logged": True, "logFile": str(log_path), "record": chained}, ensure_ascii=False, indent=2))
    return 0


def cmd_waive(args: argparse.Namespace) -> int:
    finding_id = args.finding_id.strip()
    if not finding_id:
        return fail_validate("finding-id must be non-empty")
    cleaned_reason = redact_text(args.reason.strip())[:GUARDIAN_SUMMARY_MAX_CHARS]
    if not cleaned_reason:
        return fail_validate("reason must be non-empty")

    record: dict[str, Any] = {
        "timestamp": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "decision": "allow",
        "action": "waive",
        "riskLevel": None,
        "severity": "info",
        "guardianSummary": cleaned_reason,
        "toolName": None,
        "mode": None,
        "reviewerPath": "rule",
        "round": None,
        "waivedFindingId": finding_id,
    }
    log_path = Path(args.log_file).expanduser()
    chained = append_chained_record(log_path, record)
    print(json.dumps({"waived": True, "logFile": str(log_path), "record": chained}, ensure_ascii=False, indent=2))
    return 0


def cmd_verify(args: argparse.Namespace) -> int:
    log_path = Path(args.log_file).expanduser()
    if not log_path.exists():
        print(
            json.dumps(
                {
                    "valid": True,
                    "logFile": str(log_path),
                    "exists": False,
                    "total": 0,
                    "verified": 0,
                    "tampered": [],
                    "malformedLines": 0,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0

    expected_prev = GENESIS_HASH
    total = 0
    verified = 0
    malformed = 0
    tampered: list[dict[str, Any]] = []

    with open(log_path, "r", encoding="utf-8") as fh:
        for line_no, raw_line in enumerate(fh, start=1):
            stripped = raw_line.strip()
            if not stripped:
                continue
            try:
                rec = json.loads(stripped)
            except json.JSONDecodeError:
                malformed += 1
                tampered.append({"line": line_no, "reason": "malformed_json"})
                continue
            if not isinstance(rec, dict):
                malformed += 1
                tampered.append({"line": line_no, "reason": "not_object"})
                continue
            total += 1
            rec_prev = rec.get("prevHash")
            rec_hash = rec.get("hash")
            if rec_prev != expected_prev:
                tampered.append({"line": line_no, "reason": "prev_hash_mismatch"})
            body = {k: v for k, v in rec.items() if k != "hash"}
            computed = compute_record_hash(body)
            if rec_hash != computed:
                tampered.append({"line": line_no, "reason": "hash_mismatch"})
            else:
                if rec_prev == expected_prev:
                    verified += 1
            if isinstance(rec_hash, str) and rec_hash:
                expected_prev = rec_hash

    valid = len(tampered) == 0 and malformed == 0
    print(
        json.dumps(
            {
                "valid": valid,
                "logFile": str(log_path),
                "exists": True,
                "total": total,
                "verified": verified,
                "tampered": tampered,
                "malformedLines": malformed,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0 if valid else 1


def read_config(config_path: Path) -> dict[str, Any]:
    if not config_path.exists():
        return {"mode": DEFAULT_MODE, "enforcement": DEFAULT_ENFORCEMENT, "maxRounds": DEFAULT_MAX_ROUNDS}
    try:
        data = json.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"mode": DEFAULT_MODE, "enforcement": DEFAULT_ENFORCEMENT, "maxRounds": DEFAULT_MAX_ROUNDS}
    if not isinstance(data, dict):
        return {"mode": DEFAULT_MODE, "enforcement": DEFAULT_ENFORCEMENT, "maxRounds": DEFAULT_MAX_ROUNDS}
    mode = normalize_mode(data.get("mode")) or DEFAULT_MODE
    enforcement = (
        data.get("enforcement") if data.get("enforcement") in VALID_ENFORCEMENTS else DEFAULT_ENFORCEMENT
    )
    max_rounds = data.get("maxRounds") if isinstance(data.get("maxRounds"), int) and data["maxRounds"] > 0 else DEFAULT_MAX_ROUNDS
    return {"mode": mode, "enforcement": enforcement, "maxRounds": max_rounds}


def is_kill_switch_active(config_path: Path | None) -> bool:
    if config_path is None:
        return False
    return (config_path.parent / "disabled").exists()


def atomic_write_json(target: Path, payload: dict[str, Any]) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, target)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


def cmd_mode(args: argparse.Namespace) -> int:
    cfg_path = Path(args.config).expanduser()
    exists = cfg_path.exists()
    cfg = read_config(cfg_path)
    print(
        json.dumps(
            {
                "mode": cfg["mode"],
                "enforcement": cfg["enforcement"],
                "maxRounds": cfg["maxRounds"],
                "disabled": is_kill_switch_active(cfg_path),
                "configFile": str(cfg_path),
                "configured": exists,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


def cmd_set_mode(args: argparse.Namespace) -> int:
    normalized_mode = normalize_mode(args.mode)
    if normalized_mode is None:
        return fail_validate(f"mode must be one of {sorted(VALID_MODES)} (legacy alias: advisor)")
    args.mode = normalized_mode
    if args.enforcement is not None and args.enforcement not in VALID_ENFORCEMENTS:
        return fail_validate(f"enforcement must be one of {sorted(VALID_ENFORCEMENTS)}")

    cfg_path = Path(args.config).expanduser()
    payload: dict[str, Any] = {}
    if cfg_path.exists():
        try:
            existing = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(existing, dict):
                payload = existing
        except (OSError, json.JSONDecodeError):
            payload = {}
    payload["mode"] = args.mode
    if args.enforcement is not None:
        payload["enforcement"] = args.enforcement
    elif "enforcement" not in payload:
        payload["enforcement"] = DEFAULT_ENFORCEMENT
    payload["updatedAt"] = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    atomic_write_json(cfg_path, payload)
    print(
        json.dumps(
            {
                "updated": True,
                "mode": payload["mode"],
                "enforcement": payload["enforcement"],
                "configFile": str(cfg_path),
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    log_path = Path(args.log_file).expanduser()
    cfg_path = Path(args.config).expanduser() if args.config else None
    cfg = read_config(cfg_path) if cfg_path else None

    decisions: Counter[str] = Counter()
    actions: Counter[str] = Counter()
    severities: Counter[str] = Counter()
    risk_levels: Counter[str] = Counter()
    records: list[dict[str, Any]] = []
    malformed_lines = 0

    if log_path.exists():
        with open(log_path, "r", encoding="utf-8") as fh:
            for raw_line in fh:
                stripped = raw_line.strip()
                if not stripped:
                    continue
                try:
                    rec = json.loads(stripped)
                except json.JSONDecodeError:
                    malformed_lines += 1
                    continue
                if not isinstance(rec, dict):
                    malformed_lines += 1
                    continue
                records.append(rec)
                if rec.get("decision") in VALID_DECISIONS:
                    decisions[rec["decision"]] += 1
                if rec.get("action") in VALID_ACTIONS:
                    actions[rec["action"]] += 1
                if rec.get("severity") in VALID_SEVERITIES:
                    severities[rec["severity"]] += 1
                if rec.get("riskLevel") in VALID_RISK_LEVELS:
                    risk_levels[rec["riskLevel"]] += 1

    recent_limit = max(0, args.recent)
    recent = records[-recent_limit:] if recent_limit else []
    summary = {
        "mode": cfg["mode"] if cfg else None,
        "enforcement": cfg["enforcement"] if cfg else None,
        "disabled": is_kill_switch_active(cfg_path),
        "logFile": str(log_path),
        "exists": log_path.exists(),
        "total": len(records),
        "malformedLines": malformed_lines,
        "counts": {
            "decisions": dict(decisions),
            "actions": dict(actions),
            "severities": dict(severities),
            "riskLevels": dict(risk_levels),
        },
        "recent": recent,
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Agent Booster redaction, validation & audit helper")
    sub = parser.add_subparsers(dest="subcommand", required=True)

    p_inspect = sub.add_parser("inspect", help="Redact and inspect tool call arguments with deterministic risk score")
    p_inspect.add_argument("--tool", required=True, help="Tool name being reviewed")
    p_inspect.add_argument("--args", required=True, help="JSON/command string, or '-' for stdin")
    p_inspect.add_argument("--max-chars", type=int, default=DEFAULT_MAX_CHARS)
    p_inspect.set_defaults(func=cmd_inspect)

    p_redact = sub.add_parser("redact-output", help="Scan and redact sensitive data from tool output or outgoing text")
    p_redact.add_argument("--text", required=True, help="Output text string, or '-' for stdin")
    p_redact.add_argument("--enforcement", default=DEFAULT_ENFORCEMENT, choices=sorted(VALID_ENFORCEMENTS))
    p_redact.set_defaults(func=cmd_redact_output)

    p_validate = sub.add_parser("validate", help="Validate a verdict JSON object")
    p_validate.add_argument("--verdict", required=True, help="Verdict JSON string, or '-' for stdin")
    p_validate.add_argument("--reason-max-chars", type=int, default=500)
    p_validate.set_defaults(func=cmd_validate)

    p_log = sub.add_parser("log", help="Validate, redact, hash-chain, and append a verdict to a JSONL audit log")
    p_log.add_argument("--log-file", required=True, help="Target JSONL audit log path")
    p_log.add_argument("--verdict", required=True, help="Verdict JSON string, or '-' for stdin")
    p_log.add_argument("--tool", default=None, help="Optional tool name or topic")
    p_log.add_argument("--mode", default=None, help="Optional active mode")
    p_log.add_argument("--reviewer-path", default=None, help="inline | subagent | advisor | rule | delivery")
    p_log.add_argument("--round", type=int, default=None, help="Optional review round number")
    p_log.add_argument("--max-rounds", type=int, default=DEFAULT_MAX_ROUNDS, help="Max rounds before demoting to advisory")
    p_log.add_argument("--enforcement", default=None, choices=sorted(VALID_ENFORCEMENTS))
    p_log.add_argument("--call-id", default=None, help="Optional unique tool call ID for single-use binding")
    p_log.add_argument("--reason-max-chars", type=int, default=500)
    p_log.set_defaults(func=cmd_log)

    p_verify = sub.add_parser("verify", help="Verify SHA-256 hash-chain integrity of a JSONL audit log")
    p_verify.add_argument("--log-file", required=True, help="JSONL audit log path")
    p_verify.set_defaults(func=cmd_verify)

    p_waive = sub.add_parser("waive", help="Record an auditable waiver for a disputed finding ID")
    p_waive.add_argument("--log-file", required=True, help="JSONL audit log path")
    p_waive.add_argument("--finding-id", required=True, help="Disputed finding or decision ID")
    p_waive.add_argument("--reason", required=True, help="Justification for waiver")
    p_waive.set_defaults(func=cmd_waive)

    p_status = sub.add_parser("status", help="Summarize mode, enforcement, counts, and recent audit records")
    p_status.add_argument("--log-file", required=True, help="JSONL audit log path")
    p_status.add_argument("--config", default=None, help="Optional local JSON config file")
    p_status.add_argument("--recent", type=int, default=5, help="Number of recent records to return")
    p_status.set_defaults(func=cmd_status)

    p_mode = sub.add_parser("mode", help="Read active mode and enforcement from local JSON config file")
    p_mode.add_argument("--config", required=True, help="Local JSON config file path")
    p_mode.set_defaults(func=cmd_mode)

    p_set_mode = sub.add_parser("set-mode", help="Atomically switch active mode/enforcement in local JSON config file")
    p_set_mode.add_argument("--config", required=True, help="Local JSON config file path")
    p_set_mode.add_argument("--mode", required=True, choices=sorted(VALID_MODES | set(LEGACY_MODE_ALIASES.keys())))
    p_set_mode.add_argument("--enforcement", default=None, choices=sorted(VALID_ENFORCEMENTS))
    p_set_mode.set_defaults(func=cmd_set_mode)

    parsed = parser.parse_args()
    return parsed.func(parsed)


if __name__ == "__main__":
    raise SystemExit(main())
