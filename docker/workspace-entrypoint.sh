#!/bin/sh
# ac2 workspace entrypoint (SPEC §4.4). Runs as root exactly once per container start:
# installs the egress firewall, then drops to the unprivileged `ac2` user for good.
# Every agent process is started later via `docker exec --user ac2`, holds no capabilities
# and cannot change these rules. Any failure here stops the container: fail closed.
set -eu

PROXY_HOST="${AC2_PROXY_HOST:-host.docker.internal}"
PROXY_PORT="${AC2_PROXY_PORT:?AC2_PROXY_PORT is required}"
READY=/run/ac2/firewall-ready

PROXY_IP="$(getent ahostsv4 "$PROXY_HOST" | awk 'NR==1 { print $1 }')"
if [ -z "$PROXY_IP" ]; then
  echo "ac2: cannot resolve $PROXY_HOST" >&2
  exit 1
fi
# DNS is blocked below, so pin the proxy's name in /etc/hosts.
if ! grep -Eq "^[^#]*[[:space:]]$PROXY_HOST([[:space:]]|\$)" /etc/hosts; then
  echo "$PROXY_IP $PROXY_HOST" >>/etc/hosts
fi

# IPv4: loopback, replies to inbound connections (preview ports), and the proxy. Nothing else.
iptables -F OUTPUT
iptables -P OUTPUT DROP
iptables -A OUTPUT -o lo -j ACCEPT
iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -A OUTPUT -p tcp -d "$PROXY_IP" --dport "$PROXY_PORT" -j ACCEPT

# IPv6: no egress at all (skipped only if the kernel has no IPv6, i.e. there is none to block).
if [ -e /proc/net/if_inet6 ]; then
  ip6tables -F OUTPUT
  ip6tables -P OUTPUT DROP
  ip6tables -A OUTPUT -o lo -j ACCEPT
  ip6tables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
fi

mkdir -p /run/ac2
echo "$PROXY_IP:$PROXY_PORT" >"$READY"

# Drop to ac2 with no capabilities (also removed from the bounding set) and no way back.
exec setpriv --reuid=ac2 --regid="$(id -g ac2)" --init-groups \
  --inh-caps=-all --bounding-set=-all --no-new-privs \
  sleep infinity
