# Keycloak bootstrap

Run `bootstrap/keycloak/setup.sh` from a trusted terminal to reconcile the
`kensan` realm, its groups, platform user and the five OIDC clients. The script
displays the active Kubernetes context for confirmation. It needs `kubectl`,
`jq`, `openssl`, and a ready Keycloak pod in `platform-auth-prod`. It uses the
admin credential already supplied to the pod. A temporary private `kcadm`
session is removed when the script exits.

## Upgrade from 23 to 26

Schedule a login outage **before merging**. Argo CD tracks the deployment automatically.
The first upgrade drops memory-only sessions, including sessions on other OIDC clients.
Keep a recovery path to the cluster and database independent of Keycloak.

1. Confirm the public issuer, client callbacks, groups, and current realm timeouts. Check
   that the gateway overwrites forwarded headers and that Cloudflare Access still covers
   public hosts. Only the application listener (8080) belongs on the Service.
2. Before sync, quiesce writes and take a protected PostgreSQL backup. Test restoring it
   into a separate database. Record the previous Git revision and image. Do not proceed
   without a working restore. Use a maintenance window with automatic sync suspended
   if needed to coordinate the cutover.
3. Sync the configuration and Deployment together. Recreate stops the old server before
   the new one migrates the schema. Check startup, readiness and liveness on 9000,
   discovery over HTTPS, and admin access. PostgreSQL must retain its volume.
   A forced stop can leave a stale JDBC discovery record. Wait for the cluster
   readiness check to recover. The production startup probe allows five minutes
   before a retry. If it stays down, check for overlapping writers, database
   connectivity and cluster health before proceeding. Keep the readiness gate.
4. Apply just the session policy to the existing realm from a trusted terminal:
   `bash bootstrap/keycloak/session-policy.sh "$CONTEXT"` with an explicit kubectl context.
   Check the readback. Argo CD does not run this step. Fresh installs use setup.sh.
   The shared realm offers Remember Me both on LAN and externally. Choose it only on
   personal devices. Both modes keep the 7-day idle and 30-day absolute timeouts.
5. Verify a fresh browser login through the gateway and an independent OIDC client.
   Compare checked and unchecked logins in separate browser profiles with session
   restoration disabled. Quit fully and request SSO without an application cookie.
   In staging, replace the Pod, wait past the access-token lifetime, and verify refresh
   and a protected request. Verify server-side logout prevents subsequent refresh.
   Check the external gate separately from a clean profile.

If migration or login fails, stop reconciliation and all Keycloak writers, restore the
pre-upgrade database and matching Git revision together, then resume sync and verify
discovery and login. Do not start 23 on the migrated schema. Restoring discards changes
since backup. For a policy-only rollback, restore the captured realm settings and
update the bootstrap policy before re-running it. Disabling Remember Me can invalidate
remembered sessions.

See the [upgrade guide](https://www.keycloak.org/docs/latest/upgrading/) and
[session storage](https://www.keycloak.org/server/caching).

## Human login

For a new realm, first create a Login named `keycloak-user-yu` with a generated
password in the dedicated 1Password vault, then export `KENSAN_OP_VAULT` to
that vault's name or ID. The script uses `op read` to obtain the password while
creating the user and its group membership. An existing user's password and
memberships are preserved. If the current password is still in the previous
password manager, transfer that login to 1Password before retiring the old copy.

## Where client credentials come from

Keycloak issues and retains each client secret. A rerun reconciles the callback
URLs and uses the issuer's current credential. For the four runtime consumers,
set `VAULT_ADDR` and sign in with an authorized Vault session before running
the script. Without `VAULT_ADDR`, it completes Keycloak setup and explicitly
reports the pending KV sync. Run it again after Vault becomes available.

| Client | Consumer |
| --- | --- |
| `vault` | `bootstrap/vault/post-bootstrap-oidc-ux.sh` reads the current secret directly from Keycloak and configures Vault OIDC login. |
| `istio-gateway-platform` | Vault KV `secret/platform-auth/istio-gateway/platform` |
| `grafana` | Vault KV `secret/observability/grafana/oidc` |
| `argocd` | Vault KV `secret/security/argocd/oidc` |
| `backstage` | Vault KV `secret/backstage/oidc` |

KV synchronization preserves the existing gateway cookie and Backstage session
keys. A brand-new KV path gets a fresh key. A failed read, deleted version or
concurrent edit stops the update. Inspect the affected path and restore the
expected data before retrying. After rebuilding the realm, run the OIDC
configuration script with an existing Vault admin session or emergency-admin
access to enable SSO with the new issuer credential.

## Rebuild and restore

The current Keycloak and PostgreSQL deployments receive their credentials
through Vault KV and External Secrets. A fresh cluster needs those foundational
values before Keycloak can start. For a restored PostgreSQL data volume, its
credentials must match the restored database. Preserve database backups to
restore realm identities, user credentials, MFA enrollments and client
registrations. See the [Vault bootstrap and recovery procedure](https://github.com/yu-min3/kensan-lab/blob/main/bootstrap/vault/README.md).
