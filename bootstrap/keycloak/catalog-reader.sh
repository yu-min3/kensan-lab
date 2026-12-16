# Sourced by setup.sh. The directory reader has its own token scope and KV.
ensure_catalog_groups() {
  ensure_group backstage-users
  ensure_group team-platform-engineering
  ensure_group team-application-developers
}

ensure_catalog_reader() {
  local client=backstage-catalog uuid scope management account roles
  scope=$(kcadm get client-scopes -r "$REALM" --fields id,name |
    jq -er '[.[] | select(.name=="kc-admin-api")] | select(length==1) | .[0].id')
  uuid=$(kcadm get clients -r "$REALM" -q "clientId=$client" --fields id,clientId |
    jq -er --arg id "$client" 'map(select(.clientId==$id)) |
      if length == 0 then "" elif length == 1 then .[0].id else error("Duplicate catalog client") end')
  if [[ -z $uuid ]]; then
    uuid=$(kcadm create clients -r "$REALM" -i \
      -s "clientId=$client" -s protocol=openid-connect -s enabled=true \
      -s publicClient=false -s serviceAccountsEnabled=true -s fullScopeAllowed=false \
      -s standardFlowEnabled=false -s implicitFlowEnabled=false -s directAccessGrantsEnabled=false \
      -s 'attributes."kensan.owner"=backstage-catalog')
  fi
  kcadm get "clients/$uuid" -r "$REALM" | jq -e '
    .attributes["kensan.owner"] == "backstage-catalog" and .enabled == true and
    .protocol == "openid-connect" and .clientAuthenticatorType == "client-secret" and
    .serviceAccountsEnabled == true and .fullScopeAllowed == false and
    .publicClient == false and .standardFlowEnabled == false and
    .implicitFlowEnabled == false and .directAccessGrantsEnabled == false' >/dev/null || {
      echo "Unexpected backstage-catalog configuration. Refusing to grant directory access." >&2
      return 1
    }
  management=$(kcadm get clients -r "$REALM" -q clientId=realm-management --fields id,clientId |
    jq -er '.[] | select(.clientId=="realm-management") | .id')
  roles=$(kcadm get "clients/$management/roles" -r "$REALM" --fields id,name |
    jq -ce '[.[] | select(.name=="query-groups" or .name=="query-users" or .name=="view-users") | {id,name}]
      | select(length==3)')
  account=$(kcadm get "clients/$uuid/service-account-user" -r "$REALM" | jq -er '.id')
  kcadm update "clients/$uuid/default-client-scopes/$scope" -r "$REALM" -n >/dev/null
  local mapping
  for mapping in "clients/$uuid/scope-mappings" "users/$account/role-mappings"; do
    printf '%s' "$roles" | kcadm create "$mapping/clients/$management" -r "$REALM" -f - >/dev/null
  done
  sync_client_to_vault "$client" "$uuid" backstage/catalog-reader
}
