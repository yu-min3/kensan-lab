# Keycloak bootstrap

Run `bootstrap/keycloak/setup.sh` from a trusted terminal to reconcile the
`kensan` realm, its groups, platform user, six application clients, the
session writer and the Backstage catalog reader. The script
displays the active Kubernetes context for confirmation. It needs `kubectl`,
`jq`, `openssl`, and a ready Keycloak pod in `platform-auth-prod`. It uses the
admin credential already supplied to the pod. A temporary private `kcadm`
session is removed when the script exits.

## Session configuration

Edit `kubernetes/auth/keycloak/keycloak-session-policy.yaml`. The ConfigMap
contains the five realm settings shared with Explore. Durations are in seconds.
The two zero Remember Me timeouts inherit the ordinary limits. The hook requires
positive durations with idle ≤ maximum ≤ 30 days. Keep the Keycloak server
configuration in `keycloak-env-config.yaml`.

Argo CD runs a PostSync Job after a full sync becomes healthy. It uses the
issuer HTTPS endpoint and a dedicated client, compares the five values, updates
only on a difference, then checks the result. A mismatch fails the sync. The
Job uses the existing gateway and its certificate trust chain. It needs working
split DNS and HTTPS access to the token and admin endpoints. No Kubernetes API
token, Vault token or Keycloak administrator password is mounted in the Job.

### First sync

With the Keycloak 26 Pod ready and an authenticated Vault session, run
`bootstrap/keycloak/setup.sh` for a fresh realm, or
`bootstrap/keycloak/setup.sh --session-only` to add the writer to an existing
realm without touching users or application clients. Set `VAULT_ADDR` and
verify the displayed Kubernetes context first. The writer needs access to its
own realm, and the operator needs read/write access to the new KV path.
The script refuses to elevate an unrelated client of the same name.

Wait for the **Pod**, not overall Application health. The writer ExternalSecret
can be waiting for this very first KV entry. Once ESO reports Ready, check the
Keycloak Application sync result. If the first sync exhausted its retries
before provisioning, retry a full sync. A selective sync skips the hook.
A successful hook is removed. Failed jobs retain their logs until the next run.

Subsequent policy edits need only a Git change. Admin Console edits and changes
to the generated Secret alone do not trigger a sync. After rotating the client
secret, rerun the writer bootstrap, wait for ESO and run a full sync to verify.
Explore has no Vault and uses its bootstrap admin to apply the same ConfigMap
after creating the disposable realm.

## Backstage directory on Keycloak 26

On an existing realm, sign in to Vault, set `VAULT_ADDR` and run
`bootstrap/keycloak/setup.sh --catalog-only`. This creates the three initial
directory groups and a dedicated reader. It leaves existing memberships,
the interactive login clients and the session writer alone. The separate
`--session-only` command skips directory setup.

The reader uses the `kc-admin-api` scope. Its service account and token
scope both receive `query-users`, `query-groups` and `view-users`.
The bootstrap checks ownership before granting access to an existing client.
A new initial account joins `backstage-users` and `team-platform-engineering`.
For existing accounts, assign these groups explicitly in Keycloak before
[rolling out Backstage](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/backstage/README.md#keycloak-directory).
Subsequent onboarding uses Keycloak alone.

## Langfuse login

The shared gateway client handles `/oauth2/callback` for Playground and Langfuse.
Keep the gateway's `platform-admin` check in place for Langfuse. Its separate
confidential client handles `/api/auth/callback/keycloak` after gateway access.
The group mapper adds claims. It does not restrict access on its own.

For an existing realm, set `VAULT_ADDR`, sign in to Vault and run
`bootstrap/keycloak/setup.sh --langfuse-only`. This reconciles only the
Langfuse client, verifies the email and profile scopes, then publishes
`client-id` and `client-secret` to the KV path below. Confirm that
External Secrets has refreshed before rolling out changes. Operators need an
enabled account with a verified email and platform-admin membership.

## Human login

For a newly created realm only, setup adjusts the username minimum to
accommodate the configured bootstrap account. Existing realm profiles are
preserved. For a new realm, first create a Login named `keycloak-user-yu` with a generated
password in the dedicated 1Password vault, then export `KENSAN_OP_VAULT` to
that vault's name or ID. Set `KENSAN_USER_EMAIL` to the verified login address
only when creating the initial account. The script uses `op read` to obtain the password while
creating the user and its group membership. An existing user's password and
memberships are preserved. If the current password is still in the previous
password manager, transfer that login to 1Password before retiring the old copy.

## Where client credentials come from

Keycloak issues and retains each client secret. A rerun reconciles the callback
URLs and uses the issuer's current credential. For the seven KV consumers,
set `VAULT_ADDR` and sign in with an authorized Vault session before running
the script. Without `VAULT_ADDR`, the full bootstrap defers writer and reader provisioning
and KV synchronization. All single-client commands require Vault. Run it again after Vault becomes available.

| Client | Consumer |
| --- | --- |
| `vault` | `bootstrap/vault/post-bootstrap-oidc-ux.sh` reads the current secret directly from Keycloak and configures Vault OIDC login. |
| `istio-gateway-platform` | Vault KV `secret/platform-auth/istio-gateway/platform` |
| `langfuse` | Vault KV `secret/llmops/langfuse/oidc` |
| `grafana` | Vault KV `secret/observability/grafana/oidc` |
| `argocd` | Vault KV `secret/security/argocd/oidc` |
| `backstage` | Vault KV `secret/backstage/oidc` |
| `backstage-catalog` | Vault KV `secret/backstage/catalog-reader` |
| `session-writer` | Vault KV `secret/platform-auth/prod/keycloak-session-writer` |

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
