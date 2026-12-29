import json
import subprocess
import sys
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


if __name__ == "__main__":
    unittest.main()
