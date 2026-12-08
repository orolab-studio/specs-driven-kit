#!/usr/bin/env bash
# Optional default-deny egress, modeled on anthropics/claude-code .devcontainer/init-firewall.sh.
# Stays off unless SDK_FIREWALL=1. Allowlist: .devcontainer/firewall-allow.txt
set -euo pipefail

if [[ "${SDK_FIREWALL:-}" != 1 ]]; then
  printf 'SDK_FIREWALL is unset. Egress firewall not installed.\n'
  exit 0
fi
if [[ "$(id -u)" -ne 0 ]]; then
  printf 'firewall needs root. Re-run with sudo.\n' >&2
  exit 1
fi
if ! command -v iptables >/dev/null 2>&1; then
  printf 'iptables is missing. Egress firewall not installed.\n' >&2
  exit 1
fi

allowfile="$(cd "$(dirname "$0")" && pwd)/firewall-allow.txt"
iptables -P OUTPUT DROP
iptables -A OUTPUT -o lo -j ACCEPT
iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A OUTPUT -p udp --dport 53 -j ACCEPT
iptables -A OUTPUT -p tcp --dport 53 -j ACCEPT

if [[ ! -f "$allowfile" ]]; then
  printf 'missing %s\n' "$allowfile" >&2
  exit 1
fi

while IFS= read -r host || [[ -n "$host" ]]; do
  host="${host%%#*}"
  host="${host#"${host%%[![:space:]]*}"}"
  host="${host%"${host##*[![:space:]]}"}"
  [[ -z "$host" ]] && continue
  while IFS= read -r ip; do
    [[ -z "$ip" ]] && continue
    iptables -A OUTPUT -d "$ip" -j ACCEPT
  done < <(getent ahosts "$host" | awk '{print $1}' | sort -u)
done < "$allowfile"

printf 'egress firewall installed from %s\n' "$allowfile"
