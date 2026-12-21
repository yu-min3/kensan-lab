"""Run the actual PostSync entry point with fake HTTPS responses and mounted files."""
import json
import os
from pathlib import Path
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import yaml


ROOT = Path(__file__).resolve().parents[1] / "kubernetes/auth/keycloak"


def manifest(name):
    return yaml.safe_load((ROOT / f"keycloak-{name}.yaml").read_text())


class SessionPolicyTest(unittest.TestCase):
    def setUp(self):
        self.policy = json.loads(manifest("session-policy")["data"]["session-policy.json"])
        self.job = manifest("session-sync")
        self.container = self.job["spec"]["template"]["spec"]["containers"][0]
        self.issuer = manifest("env-config")["data"]["KC_HOSTNAME"]
        self.calls = []

    def run_job(self, responses):
        files = {"/auth/client-secret": "test", "/policy/session-policy.json": json.dumps(self.policy)}

        def respond():
            status, payload = responses.pop(0)
            return SimpleNamespace(status=status, read=lambda: json.dumps(payload))

        with patch.dict(os.environ, KC_HOSTNAME=self.issuer), \
                patch.object(Path, "read_text", lambda path: files[str(path)]), \
                patch("http.client.HTTPSConnection") as connection, patch("builtins.print"):
            connection.return_value.getresponse.side_effect = respond
            connection.return_value.request.side_effect = lambda *a, **kw: self.calls.append((a, kw))
            exec(self.container["args"][0], {})

    def test_update_only_policy_fields_and_verify(self):
        self.run_job([(200, {"access_token": "token"}), (200, {"enabled": True}),
                      (204, None), (200, {**self.policy, "enabled": True})])
        self.assertEqual([args[0] for args, _ in self.calls], ["POST", "GET", "PUT", "GET"])
        args, options = self.calls[2]
        self.assertEqual(args[1], "/admin/realms/kensan")
        self.assertEqual(json.loads(options["body"]), self.policy)
        self.assertNotIn("enabled", self.policy)

    def test_no_write_on_match(self):
        self.run_job([(200, {"access_token": "token"}), (200, self.policy)])
        self.assertEqual(len(self.calls), 2)

    def test_readback_and_auth_fail_closed(self):
        with self.assertRaisesRegex(SystemExit, "readback"):
            self.run_job([(200, {"access_token": "token"}), (200, {}), (204, None), (200, {})])
        for status in (302, 401, 403):
            with self.assertRaisesRegex(SystemExit, str(status)):
                self.run_job([(status, {})])

    def test_require_tls(self):
        self.issuer = "http://keycloak:8080"
        with self.assertRaisesRegex(SystemExit, "HTTPS"):
            self.run_job([])
        self.assertEqual(self.calls, [])

    def test_invalid_input_never_authenticates(self):
        current = self.policy
        for changes in ({"enabled": False}, {"rememberMe": 1}, {"ssoSessionIdleTimeout": 0},
                        {"ssoSessionMaxLifespan": 2592001}, {"ssoSessionIdleTimeoutRememberMe": 1}):
            self.policy = {**current, **changes}
            with self.assertRaises(SystemExit):
                self.run_job([])
        self.assertEqual(self.calls, [])
