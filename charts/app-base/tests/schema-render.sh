#!/usr/bin/env bash
set -euo pipefail
chart="$(cd "$(dirname "$0")/.." && pwd)"
render=(helm template schema-test "$chart" --set image.repository=example.invalid/widget,image.tag=v1)
"${render[@]}" >/dev/null

# A successful render with no HTTPRoute would let Argo CD prune the live route.
for input in 'expose.hosts[0]=widget' 'storage.name=existing' 'connects.web=true' \
             'advanced.openIngress=true' 'httproute.enabeld=true' 'pvc.creat=true'; do
  if "${render[@]}" --set "$input" >/dev/null 2>&1; then
    echo "unexpectedly accepted: $input" >&2
    exit 1
  fi
done
