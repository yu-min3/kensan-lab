# Keycloak 23 to 26 migration

Schedule a login outage **before merging**. Argo CD tracks the deployment automatically.
The first upgrade drops memory-only sessions, including sessions on other OIDC clients.
Keep a recovery path to the cluster and database independent of Keycloak.

1. Confirm the public issuer, client callbacks, groups, and current realm timeouts. Check
   that the gateway overwrites forwarded headers and that Cloudflare Access still covers
   public hosts. Only the application listener (8080) belongs on the Service.
2. Before sync, quiesce writes and take a protected PostgreSQL backup. Test restoring it
   into a separate database. Record the previous Git revision and image. Do not proceed
   without a working restore. Use a maintenance window with automatic sync suspended
   if needed to coordinate the cutover. Suspend `platform-root` before `keycloak`,
   because its selfHeal restores the child's sync policy. Resume in reverse order.
3. Sync the configuration and Deployment together. Recreate stops the old server before
   the new one migrates the schema. Check startup, readiness and liveness on 9000,
   discovery over HTTPS, and admin access. PostgreSQL must retain its volume.
   A forced stop can leave a stale JDBC discovery record. Wait for the cluster
   readiness check to recover. The startup probe checks only that the server started,
   so a slow database does not restart it; readiness gates traffic. If it stays down,
   check for overlapping writers, database connectivity and cluster health before
   proceeding. Keep the readiness gate.
4. Once the Pod is ready, set `VAULT_ADDR` and authenticate to Vault with write
   access to the writer path. Provision the existing realm from a trusted terminal:
   `bash bootstrap/keycloak/setup.sh --session-only`. Confirm the target context.
   Fresh installs use setup.sh. Check [first sync](keycloak-bootstrap.md#first-sync)
   for the bootstrap order, ExternalSecret readiness and PostSync recovery.
   The hook applies and verifies the five configuration values.
   The shared realm offers Remember Me both on LAN and externally. Choose it only on
   personal devices. Both modes keep the 7-day idle and 30-day absolute timeouts.
5. Verify a fresh browser login through the gateway and an independent OIDC client.
   Compare checked and unchecked logins in separate browser profiles with session
   restoration disabled. Quit fully and request SSO without an application cookie.
   In staging, replace the Pod, wait past the access-token lifetime, and verify refresh
   and a protected request. Verify server-side logout prevents subsequent refresh.
   Check the external gate separately from a clean profile.

If migration or login fails, suspend sync as in step 2 and stop all Keycloak writers.
Restore the pre-upgrade database and matching Git revision together, then resume sync
and verify discovery and login. Do not start 23 on the migrated schema. Restoring discards changes
since backup. For a policy-only rollback, revert the policy ConfigMap in Git and
verify the next full sync. Disabling Remember Me can invalidate
remembered sessions.

See the [upgrade guide](https://www.keycloak.org/docs/latest/upgrading/) and
[session storage](https://www.keycloak.org/server/caching).
