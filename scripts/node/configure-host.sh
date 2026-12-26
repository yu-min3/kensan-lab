#!/usr/bin/env bash
# Apply the per-node host settings in docs/bootstrapping/node-host-config.md.
# Safe to run again: it only rewrites what differs and restarts kubelet only
# when its flags changed.
#
#   sudo scripts/node/configure-host.sh --node-ip 192.168.0.110 --wifi-if wlp3s0
#   sudo scripts/node/configure-host.sh --node-ip 192.168.0.113          # no Wi-Fi
#   scripts/node/configure-host.sh --node-ip 192.168.0.110 --wifi-if wlp3s0 --check
set -euo pipefail

KUBELET_DEFAULTS=/etc/default/kubelet
GUARD_TABLE=kensan_wifi_guard
GUARD_RULES=/etc/kensan/wifi-apiserver-guard.nft
GUARD_UNIT=/etc/systemd/system/kensan-wifi-apiserver-guard.service
APISERVER_PORT=6443

node_ip="" wifi_if="" check=false
while [ $# -gt 0 ]; do
  case "$1" in
    --node-ip) node_ip="$2"; shift 2 ;;
    --wifi-if) wifi_if="$2"; shift 2 ;;
    --check) check=true; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -n "$node_ip" ] || { echo "--node-ip is required" >&2; exit 2; }

# The node IP must sit on a wired interface of this machine.
dev=$(ip -4 -o addr show | awk -v ip="$node_ip" '{split($4,a,"/"); if (a[1]==ip) print $2}')
[ -n "$dev" ] || { echo "$node_ip is not assigned on this machine" >&2; exit 1; }
[ "$dev" != "$wifi_if" ] || { echo "$node_ip is on the Wi-Fi interface $dev" >&2; exit 1; }
if [ -n "$wifi_if" ]; then
  ip link show "$wifi_if" >/dev/null 2>&1 || { echo "no interface $wifi_if" >&2; exit 1; }
fi

# --- kubelet: KUBELET_EXTRA_ARGS keeps other flags and sets --node-ip once ---
current=""
[ -f "$KUBELET_DEFAULTS" ] && current=$(sed -n 's/^KUBELET_EXTRA_ARGS="\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$KUBELET_DEFAULTS")
others=$(printf '%s\n' $current | grep -v '^--node-ip=' | paste -sd' ' - || true)
wanted=$(printf '%s %s' "$others" "--node-ip=$node_ip" | sed 's/^ //')

guard_wanted=""
if [ -n "$wifi_if" ]; then
  guard_wanted=$(cat <<EOF
# Managed by kensan-lab scripts/node/configure-host.sh.
# kubelet must not reach the API server over Wi-Fi: if the wired link drops,
# the node goes NotReady and its pods move elsewhere. ssh over Wi-Fi still works.
table inet $GUARD_TABLE
delete table inet $GUARD_TABLE
table inet $GUARD_TABLE {
  chain output {
    type filter hook output priority filter; policy accept;
    oifname "$wifi_if" tcp dport $APISERVER_PORT reject with tcp reset
  }
}
EOF
)
fi

if $check; then
  echo "kubelet  current: ${current:-<none>}"
  echo "kubelet  wanted:  $wanted"
  if [ -n "$wifi_if" ]; then
    if [ -f "$GUARD_RULES" ] && [ "$(cat "$GUARD_RULES")" = "$guard_wanted" ]; then echo "guard    rules: up to date"; else echo "guard    rules: differ"; fi
    echo "guard    unit: $(systemctl is-active kensan-wifi-apiserver-guard 2>/dev/null || true)"
  fi
  exit 0
fi

[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }

kubelet_changed=false
if [ "$current" != "$wanted" ]; then
  tmp=$(mktemp)
  if [ -f "$KUBELET_DEFAULTS" ]; then
    grep -v '^KUBELET_EXTRA_ARGS=' "$KUBELET_DEFAULTS" > "$tmp" || true
  fi
  echo "KUBELET_EXTRA_ARGS=\"$wanted\"" >> "$tmp"
  install -m 0644 "$tmp" "$KUBELET_DEFAULTS"
  rm -f "$tmp"
  kubelet_changed=true
  echo "kubelet: KUBELET_EXTRA_ARGS=\"$wanted\""
fi

# --- Wi-Fi guard: an own nftables table, loaded before kubelet ---
# It never flushes the ruleset, so Cilium's and kubelet's rules are untouched.
if [ -n "$wifi_if" ]; then
  nft_bin=$(command -v nft) || { echo "nft not found" >&2; exit 1; }
  mkdir -p "$(dirname "$GUARD_RULES")"
  printf '%s\n' "$guard_wanted" > "$GUARD_RULES"
  cat > "$GUARD_UNIT" <<EOF
[Unit]
Description=Keep kubelet from reaching the API server over Wi-Fi (kensan-lab)
Before=kubelet.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=$nft_bin -f $GUARD_RULES
ExecStop=$nft_bin delete table inet $GUARD_TABLE

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable kensan-wifi-apiserver-guard >/dev/null
  systemctl restart kensan-wifi-apiserver-guard
  echo "guard: $wifi_if tcp/$APISERVER_PORT rejected"
fi

if $kubelet_changed; then
  systemctl restart kubelet
  echo "kubelet restarted"
fi
systemctl is-active kubelet
