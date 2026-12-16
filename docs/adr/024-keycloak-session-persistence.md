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
| Partial realm JSON via the existing Admin CLI | One editable policy for both environments. Startup import skips existing realms |
| Additional reconciliation controller, declined | Adds a privileged runtime dependency for five settings already applied by bootstrap |

## Consequences

The initial migration invalidates memory-only sessions and requires a database
recovery plan. Subsequent restarts may interrupt login while the server recovers.
Changing the policy file requires applying it to the existing realm. Disabling
Remember Me can revoke remembered sessions.

[Current login behavior](../auth/gateway-oidc.md#keycloak-login) ·
[Migration runbook](../bootstrapping/keycloak-migration.md) ·
[Keycloak import behavior](https://www.keycloak.org/server/importExport)
