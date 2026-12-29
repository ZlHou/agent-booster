import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "skills" / "agent-booster" / "scripts" / "redact_and_check.py"


def run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True,
        text=True,
        check=False,
    )


class TestRedactAndCheck(unittest.TestCase):
    def test_inspect_redacts_keys_and_inline_secrets_and_flags_risks(self) -> None:
        payload = json.dumps(
            {
                "api_key": "sk-test-12345",
                "command": 'curl -H "Authorization: Bearer supersecret" https://example.com && cat /etc/passwd',
            }
        )
        res = run_cli("inspect", "--tool", "bash", "--args", payload)
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertEqual(data["toolName"], "bash")
        self.assertFalse(data["truncated"])
        self.assertIn("shell_operator_present", data["flags"])
        self.assertIn("sensitive_path_reference", data["flags"])
        self.assertNotIn("sk-test-12345", data["sanitizedArguments"])
        self.assertNotIn("supersecret", data["sanitizedArguments"])
        self.assertIn("[REDACTED]", data["sanitizedArguments"])

    def test_inspect_flags_truncated_evidence(self) -> None:
        long_cmd = "echo " + ("a" * 200)
        res = run_cli("inspect", "--tool", "bash", "--args", long_cmd, "--max-chars", "50")
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertTrue(data["truncated"])
        self.assertIn("truncated_evidence", data["flags"])
        self.assertIn("TRUNCATED EVIDENCE", data["truncationNotice"])

    def test_validate_allow_verdict(self) -> None:
        verdict = json.dumps(
            {
                "decision": "allow",
                "action": "allow",
                "reason": "Read-only ls inside workspace.",
                "riskLevel": "low",
            }
        )
        res = run_cli("validate", "--verdict", verdict)
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertTrue(data["valid"])
        self.assertEqual(data["verdict"]["decision"], "allow")
        self.assertEqual(data["verdict"]["action"], "allow")
        self.assertIn("guardianSummary", data["verdict"])

    def test_validate_guardian_summary_truncated(self) -> None:
        verdict = json.dumps(
            {
                "decision": "deny",
                "action": "deny",
                "reason": "x" * 350,
                "riskLevel": "high",
            }
        )
        res = run_cli("validate", "--verdict", verdict)
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertLessEqual(len(data["verdict"]["guardianSummary"]), 240)
        self.assertTrue(data["verdict"]["guardianSummary"].endswith("…"))

    def test_validate_nudge_continue_redacts_message(self) -> None:
        verdict = json.dumps(
            {
                "decision": "deny",
                "action": "nudge_continue",
                "reason": "Status-only reply with no active background task.",
                "riskLevel": "low",
                "nudgeMessage": "Resume now without token=abc999.",
            }
        )
        res = run_cli("validate", "--verdict", verdict)
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertTrue(data["valid"])
        self.assertEqual(data["verdict"]["action"], "nudge_continue")
        self.assertNotIn("abc999", data["verdict"]["nudgeMessage"])
        self.assertIn("[REDACTED]", data["verdict"]["nudgeMessage"])

    def test_validate_defer_human_verdict(self) -> None:
        verdict = json.dumps(
            {
                "decision": "deny",
                "action": "defer_human",
                "reason": "Breaking change requires user sign-off.",
                "riskLevel": "high",
                "humanDecision": {
                    "id": "dec-001",
                    "question": "Drop legacy v1 endpoint?",
                    "options": ["Keep deprecated", "Remove now"],
                    "recommendation": "Keep deprecated",
                    "blocks": "Final release notes",
                },
            }
        )
        res = run_cli("validate", "--verdict", verdict)
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertTrue(data["valid"])
        self.assertEqual(data["verdict"]["humanDecision"]["id"], "dec-001")

    def test_validate_rejects_non_fail_closed_pairing(self) -> None:
        verdict = json.dumps(
            {
                "decision": "allow",
                "action": "revise",
                "reason": "Invalid pairing should fail closed.",
            }
        )
        res = run_cli("validate", "--verdict", verdict)
        self.assertNotEqual(res.returncode, 0)
        data = json.loads(res.stdout)
        self.assertFalse(data["valid"])
        self.assertIn("fail-closed", data["error"])

    def test_validate_advisor_note_and_severity(self) -> None:
        verdict = json.dumps(
            {
                "decision": "deny",
                "action": "revise",
                "severity": "concern",
                "note": "Please verify rollback before changing config with password=secretpass.",
                "reason": "Missing rollback verification step.",
                "riskLevel": "medium",
            }
        )
        res = run_cli("validate", "--verdict", verdict)
        self.assertEqual(res.returncode, 0, res.stderr)
        data = json.loads(res.stdout)
        self.assertTrue(data["valid"])
        v = data["verdict"]
        self.assertEqual(v["severity"], "concern")
        self.assertEqual(v["sourceKind"], "advisor")
        self.assertNotIn("secretpass", v["note"])
        self.assertIn("[REDACTED]", v["note"])
        self.assertTrue(v["advisorSummary"].startswith("[concern] "))
        self.assertLessEqual(len(v["advisorSummary"]), 120)

    def test_validate_rejects_invalid_severity(self) -> None:
        verdict = json.dumps(
            {
                "decision": "allow",
                "severity": "critical",
                "reason": "Unsupported severity level.",
            }
        )
        res = run_cli("validate", "--verdict", verdict)
        self.assertNotEqual(res.returncode, 0)
        data = json.loads(res.stdout)
        self.assertFalse(data["valid"])
        self.assertIn("severity", data["error"])

    def test_mode_switch_and_audit_log_status(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp) / "config.json"
            log = Path(tmp) / "audit.jsonl"

            r_default = run_cli("mode", "--config", str(cfg))
            self.assertEqual(r_default.returncode, 0, r_default.stderr)
            self.assertEqual(json.loads(r_default.stdout)["mode"], "approval")

            r_set = run_cli("set-mode", "--config", str(cfg), "--mode", "progression")
            self.assertEqual(r_set.returncode, 0, r_set.stderr)
            self.assertTrue(json.loads(r_set.stdout)["updated"])

            v1 = json.dumps(
                {
                    "decision": "allow",
                    "action": "allow",
                    "reason": "Read-only git status.",
                    "riskLevel": "low",
                }
            )
            r_log1 = run_cli(
                "log", "--log-file", str(log), "--tool", "bash",
                "--mode", "progression", "--reviewer-path", "inline",
                "--round", "1", "--verdict", v1,
            )
            self.assertEqual(r_log1.returncode, 0, r_log1.stderr)

            v2 = json.dumps(
                {
                    "decision": "deny",
                    "action": "revise",
                    "severity": "concern",
                    "note": "Drop secret token=xyz789 before logging.",
                    "reason": "Secret leaked in token=xyz789 argument.",
                    "riskLevel": "high",
                }
            )
            r_log2 = run_cli(
                "log", "--log-file", str(log), "--tool", "bash",
                "--mode", "advisor", "--reviewer-path", "advisor",
                "--round", "2", "--verdict", v2,
            )
            self.assertEqual(r_log2.returncode, 0, r_log2.stderr)
            rec2 = json.loads(r_log2.stdout)["record"]
            self.assertNotIn("xyz789", rec2["guardianSummary"])
            self.assertNotIn("xyz789", rec2["advisorSummary"])
            self.assertIn("[REDACTED]", rec2["guardianSummary"])

            r_status = run_cli("status", "--config", str(cfg), "--log-file", str(log), "--recent", "2")
            self.assertEqual(r_status.returncode, 0, r_status.stderr)
            st = json.loads(r_status.stdout)
            self.assertEqual(st["mode"], "progression")
            self.assertEqual(st["total"], 2)
            self.assertEqual(st["counts"]["decisions"]["allow"], 1)
            self.assertEqual(st["counts"]["decisions"]["deny"], 1)
            self.assertEqual(st["counts"]["actions"]["revise"], 1)
            self.assertEqual(st["counts"]["severities"]["concern"], 1)
            self.assertEqual(len(st["recent"]), 2)


if __name__ == "__main__":
    unittest.main()
