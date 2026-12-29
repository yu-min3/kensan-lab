# Gateway OIDC operations guide

Decide who owns the browser session before adding a route. An independent application uses the [app-base chart](https://github.com/yu-min3/kensan-lab/blob/main/charts/app-base/README.md). A platform service owns its route alongside its Helm values.

| Session owner | What the browser sees | Where access is decided |
|---|---|---|
| Native client, such as Grafana or Langfuse | The application starts its own Keycloak login | The application checks roles or membership. Native API clients keep their own Authorization header. |
| Gateway, such as for Playground | The browser is redirected before the backend sees the request | The proxy verifies the session and Istio enforces group access. |

## Architecture overview

```text
Browser
  ├── Native     → Gateway → Application ↔ Keycloak
  │                          └── project or role check
  └── Protected  → Gateway ↔ oauth2-proxy ↔ Keycloak
                     └── group check → Application
```

Use a single browser login flow per host. Adding proxy authentication to a native client can replace an API credential with the proxy's bearer token. A native client must enforce access itself, including on direct API requests.

## Checklist for adding a new host

1. **Application** — Set the hostname and OAuth option in the app's chart values. Check both rendered routes, the [cross-namespace grant](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/auth/oauth2-proxy/resources/referencegrant-apps.yaml) and the [client callback](https://github.com/yu-min3/kensan-lab/blob/main/bootstrap/keycloak/setup.sh). The [production policy](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/network/istio/authorizationpolicy-gateway-prod-allow.yaml) applies across hosts.
2. **Platform service with native login** — Register a dedicated client and exact callback. Add the host to the native rule in [ALLOW](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/network/istio/authorizationpolicy-gateway-platform-allow.yaml). Keep it out of [CUSTOM](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/network/istio/authorizationpolicy-gateway-platform-oauth2.yaml) and the shared [callback route](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/auth/oauth2-proxy/resources/httproute.yaml). Check both a member and a non-member.
3. **Platform service without native login** — Configure the shared callback and route, include the host in CUSTOM, then select the required group rule in ALLOW. Test an anonymous request, the redirect back and a denied user before retiring the old route.

The linked policies define the current host lists. Compare them with the live Gateway's accepted routes when diagnosing drift.

## SSO behavior

### Keycloak login

A protected request without a usable gateway cookie redirects to Keycloak.
With an active SSO session the browser returns without a password prompt.
Otherwise sign in and select **Remember Me** only on a trusted personal device.

For timeout and refresh values see the [realm bootstrap](https://github.com/yu-min3/kensan-lab/blob/main/bootstrap/keycloak/setup.sh) and [proxy settings](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/auth/oauth2-proxy/values.yaml).

Each gateway cookie covers one configured domain. Native OIDC clients such as
Grafana and Backstage keep their own sessions and can reuse the same Keycloak SSO.
On external routes Cloudflare Access evaluates its own policy first. A remembered
SSO session can still be used after that check.

### Sign out

The gateway sign-out endpoint clears its own cookie. Sign out of Keycloak and
any independently authenticated applications as well. Closing the browser does
not reliably end a session. Administrators can revoke the realm session to
prevent further token refreshes.

[Apply session settings](../bootstrapping/keycloak-bootstrap.md#session-configuration)
· [Design decision](../adr/024-keycloak-session-persistence.md)

## Troubleshooting

### Symptom: `403 RBAC: access denied` on a Category 2/3 UI

Check the user's group, the client mapper, and the rule for the host. Compare the proxy's [identity headers](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/network/istio/istiod/values.yaml) with the [JWT extraction rule](https://github.com/yu-min3/kensan-lab/blob/main/kubernetes/network/istio/requestauthentication-gateway-platform.yaml). Check issuer and JWKS reachability if validation fails. Keep tokens out of logs.

### Symptom: 403 on a native host

Identify the responder. Check that Istio allows the host and that CUSTOM skips it. If the application issued the denial, verify its group mapping or membership and confirm that the API credential reached it intact.

### Symptom: can't reach oauth2-proxy, "no healthy upstream"

oauth2-proxy is down, or the Service / Endpoints in the `auth-system` namespace are broken.

```bash
kubectl -n auth-system get pod,svc,endpoints
kubectl -n auth-system logs -l app.kubernetes.io/name=oauth2-proxy -c oauth2-proxy --tail=50
```

Since the design uses `failOpen: false`, an oauth2-proxy outage means every Category 2/3 UI returns 503. Bypass hosts (Vault/ArgoCD/Keycloak/Grafana) are unaffected.

### Symptom: `vault login -method=oidc` suddenly stopped working

Possibly a broken bypass policy — e.g. a Phase 2 PR forgot to add `vault.platform` to Category 1 in the ALLOW policy, or accidentally removed it.

```bash
# Confirm the Vault host is allowed
kubectl -n istio-system get authorizationpolicy gateway-platform-allow \
  -o yaml | grep -A 5 vault
```

## Rollback procedure

Restore the affected host's previous route and matching policies through Git. Keep protection on the old host until the new login and authorization checks pass. Removing a shared policy can affect unrelated hosts. Confirm Argo CD sync and repeat the anonymous and authenticated checks.

## Related ADRs

- [ADR-002](../adr/002-authentication-authorization-architecture.md): the platform's overall authentication approach
- [ADR-005](../adr/005-istio-native-oauth2.md): Istio native OAuth2 (status: Re-evaluation Required)
- [ADR-010](../adr/010-istio-native-oauth2-absent.md): the rationale for adopting Path A (oauth2-proxy ext_authz)
