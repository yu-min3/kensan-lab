# Web app

Use this chart for a single HTTP service. Existing releases stay on
[app-base](../app-base/README.md) until each Application opts in.
Use the same Git revision for the chart and its in-repo values.
Test with `python3 charts/web-app/tests/render.py`.

```yaml
team: platform
image: {repository: example.invalid/widget, tag: v1}
expose: {hosts: [widget]}
storage: {size: 1Gi, path: /data}
connects: {web: true}
telemetry: platform
```

- Only the namespace owner sets `team`. Keep each release name and existing
  workload selectors. The platform still registers the host and SSO callback.
- Omit `connects.web` to prevent public egress from this policy. Enabling it
  adds DNS and public IPv4 TCP 443. Applications enforce HTTPS. Other policies
  can add access. Keep FQDN restrictions and non-HTTP services separate.
- `agentgateway` requests a projected token and the app listener. The receiver
  still authorizes the identity. Legacy runtime connections are unsupported.
- A shared volume requires a name. Preserve the bound PV with `volumeName`
  on adoption. Other releases use `claim` and may request a read-only mount.
  Compare PVC specs, UID and data before and after. A single-writer rollout uses `Recreate`. It
  stops the old replica first and may briefly interrupt service.
  Only that Deployment uses client-side apply so an existing default
  rollingUpdate field is removed when switching strategy. The PVC and
  other objects retain the Application's sync settings.
- Review every `advanced` change. The existing viewer needs initialization,
  scratch volumes, a sysctl and a host rewrite. A private observer can require
  `openIngress`, which leaves inbound traffic unrestricted by this policy.
  Do not attach this exception to published services.

Keep the previous values until the new path has synced. Roll back the chart
path and values reference together. Retire obsolete resources separately.
