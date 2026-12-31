#!/usr/bin/env bash
# Build from the repo root and exercise the real entry points without network or credentials.
set -euo pipefail
cd "$(dirname "$0")/../.."
for app in ai agno codex; do
  context=samples=apps/ai/samples
  if [[ $app == ai ]]; then context=tokens=packages/design-tokens; fi
  image="kensan-test/$app:local"
  docker buildx build --platform linux/amd64 --load --build-context "$context" -t "$image" "apps/$app"
  id=$(docker run -d --platform linux/amd64 --network none --tmpfs /state:uid=10001,gid=10001 \
    --tmpfs /var/lib/codex:uid=10001,gid=10001 "$image")
  trap 'docker rm -f "$id" >/dev/null' EXIT
  if [[ $app == agno ]]; then
    probe=(python -c 'import urllib.request; urllib.request.urlopen("http://localhost:8000/health",timeout=2)')
  else
    probe=(node -e 'fetch("http://127.0.0.1:8080/health").then(r=>process.exit(r.ok?0:1))')
  fi
  for i in {1..45}; do
    if docker exec "$id" "${probe[@]}" >/dev/null 2>&1; then break; fi
    if [[ $i == 45 || $(docker inspect -f '{{.State.Running}}' "$id") != true ]]; then
      docker logs "$id"
      exit 1
    fi
    sleep 1
  done
  docker exec "$id" cat /app/notes.json | cmp - apps/ai/samples/notes.json
  if [[ $app == ai ]]; then
    docker exec "$id" node -e 'fetch("http://127.0.0.1:8080/architecture").then(r=>r.text()).then(t=>{if(!t.includes("Codex SDK")||!t.includes("--background:"))process.exit(1)})'
  fi
  docker rm -f "$id" >/dev/null
  trap - EXIT
  echo "PASS $app offline"
done
