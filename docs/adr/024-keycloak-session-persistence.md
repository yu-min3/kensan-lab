# ADR-024: Keycloak session persistence

## Status

Accepted. Supersedes the session policy in [ADR-016](016-lan-frictionless-cf-access-external-gate.md).
The external Access policy remains independent.

## Context

The single Keycloak 23 instance stored online sessions in memory. Restarts forced
sign-in even within the configured lifetime. The browser could also discard its
SSO cookie on exit. The bootstrap idle timeout differed from the running realm.

## Decision

Use Keycloak 26 with persistent online sessions in the existing PostgreSQL database.
Offer Remember Me in the shared realm. Keep the seven-day idle and thirty-day
absolute limits in both modes. Preserve the short access-token lifetime.

| Choice | Reason |
| --- | --- |
| Shared realm | Preserves client mappings and user management. A remembered login can follow a device off LAN after the external gate grants access |
| Separate LAN realm, declined | Would duplicate client, routing and identity management for stronger separation |
| ConfigMap and PostSync Job | Startup import skips existing realms. The Job applies a small Admin API update after full sync. Explore uses the same data through its existing CLI |
| Additional reconciliation controller, declined | Adds a privileged runtime dependency for five settings that change infrequently |

## Consequences

The initial migration invalidates memory-only sessions and requires a database
recovery plan. Subsequent restarts may interrupt login while the server recovers.
The one-time bootstrap provisions a confidential service account with the
`kc-admin-api` client scope and `realm-management/manage-realm` on both its
role mapping and token scope. This permission extends beyond session settings.
Keep the client secret isolated in Vault and restrict changes to the Job and
its inputs. The five-field check limits accidental updates, not the underlying
Keycloak permission. The Job uses HTTPS to the internal gateway. Its backend
hop follows the existing gateway policy.

A failed hook does not roll back the realm. Manual changes outside Git can
persist until the next full sync. Disabling Remember Me can revoke remembered
sessions.

[Current login behavior](../auth/gateway-oidc.md#keycloak-login) ·
[Migration runbook](../bootstrapping/keycloak-migration.md) ·
[Keycloak import behavior](https://www.keycloak.org/server/importExport)
