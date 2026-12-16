"""Exercise the two bootstrap entry points without a cluster or Vault."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1] / "bootstrap/keycloak"

STUB = r'''
kubectl() { echo test; }
keycloak_open_session() { :; }
vault() {
  case "$1 $2" in
    "token lookup") return 0 ;;
    "kv get") echo "No value found at secret/data/$5"; return 1 ;;
    "kv put") echo "vault $5" >> calls; cat >/dev/null ;;
    *) return 1 ;;
  esac
}
keycloak_client_secret() { echo fixture; }
kcadm() {
  echo "$*" >> calls
  case "$1 $2" in
    "get groups") echo '[]' ;;
    "create groups"|"update clients/id/default-client-scopes/api") return 0 ;;
    "get client-scopes") echo '[{"id":"api","name":"kc-admin-api"}]' ;;
    "get clients")
      jq -n --arg name "${6#clientId=}" '[{id:"id",clientId:$name}]' ;;
    "get clients/id")
      jq -n --arg owner "$OWNER" '{attributes:{"kensan.owner":$owner},enabled:true,
        protocol:"openid-connect",clientAuthenticatorType:"client-secret",
        serviceAccountsEnabled:true,fullScopeAllowed:false,publicClient:false,
        standardFlowEnabled:false,implicitFlowEnabled:false,directAccessGrantsEnabled:false}' ;;
    "get clients/id/roles")
      jq -n '["query-users","query-groups","view-users","manage-realm"]|map({id:., name:.})' ;;
    "get clients/id/roles/manage-realm") echo '{"id":"role","name":"manage-realm"}' ;;
    "get clients/id/service-account-user") echo '{"id":"reader"}' ;;
    "create clients/id/scope-mappings/clients/id"|"create users/reader/role-mappings/clients/id")
      jq -c 'map(.name)|sort' >> grants ;;
    *) echo "Unexpected command $*" >&2; return 1 ;;
  esac
}
'''


class CatalogBootstrapTest(unittest.TestCase):
    def run_setup(self, mode, owner, success=True):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            for name in ("setup.sh", "catalog-reader.sh"):
                shutil.copy(ROOT / name, path / name)
            (path / "read-vault-client-secret.sh").write_text(STUB)
            (path / "grants").touch()
            result = subprocess.run(
                ["bash", "./setup.sh", mode], cwd=tmp, input="\n", text=True,
                env={"PATH": os.environ["PATH"], "OWNER": owner, "VAULT_ADDR": "fixture"},
                capture_output=True,
            )
            self.assertEqual(result.returncode == 0, success, result.stderr)
            calls = (path / "calls").read_text()
            grants = [json.loads(line) for line in (path / "grants").read_text().splitlines()]
            return calls, grants

    def test_reader_only(self):
        calls, grants = self.run_setup("--catalog-only", "backstage-catalog")
        self.assertNotIn("session-writer", calls)
        self.assertNotIn("get users ", calls)
        self.assertIn("vault backstage/catalog-reader", calls)
        self.assertIn("update clients/id/default-client-scopes/api", calls)
        self.assertEqual(grants, [["query-groups", "query-users", "view-users"]] * 2)

    def test_writer_only(self):
        calls, grants = self.run_setup("--session-only", "session-policy")
        self.assertNotIn("backstage", calls)
        self.assertNotIn("get groups", calls)
        self.assertIn("vault platform-auth/prod/keycloak-session-writer", calls)
        self.assertEqual(grants, [["manage-realm"]] * 2)

    def test_unrelated_client(self):
        calls, grants = self.run_setup("--catalog-only", "unrelated", success=False)
        self.assertNotIn("vault ", calls)
        self.assertEqual(grants, [])
