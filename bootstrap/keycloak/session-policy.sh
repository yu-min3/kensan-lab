#!/usr/bin/env bash
# Shared by the existing realm, fresh bootstrap and Explore. Caller supplies kcadm.
apply_kensan_session_policy() {
  # Remembered sessions inherit the same 7-day idle and 30-day absolute limits.
  kcadm update realms/kensan -n \
    -s ssoSessionIdleTimeout=604800 \
    -s ssoSessionMaxLifespan=2592000 \
    -s rememberMe=true \
    -s ssoSessionIdleTimeoutRememberMe=0 \
    -s ssoSessionMaxLifespanRememberMe=0
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  set +x
  set -euo pipefail
  source "$(dirname "${BASH_SOURCE[0]}")/read-vault-client-secret.sh"
  # Explicit context, no changes to groups, clients, or secrets.
  KC_CONTEXT=${1:?Usage: bash session-policy.sh KUBECTL_CONTEXT}
  keycloak_open_session
  apply_kensan_session_policy
  kcadm get realms/kensan --fields realm,rememberMe,ssoSessionIdleTimeout,ssoSessionMaxLifespan,ssoSessionIdleTimeoutRememberMe,ssoSessionMaxLifespanRememberMe,accessTokenLifespan |
    jq -e 'select(.realm == "kensan" and .rememberMe == true and
      .ssoSessionIdleTimeout == 604800 and .ssoSessionMaxLifespan == 2592000 and
      .ssoSessionIdleTimeoutRememberMe == 0 and .ssoSessionMaxLifespanRememberMe == 0 and
      .accessTokenLifespan == 300)'
fi
