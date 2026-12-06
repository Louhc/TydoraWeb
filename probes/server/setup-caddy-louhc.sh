#!/bin/bash
# 配置 louhc.cn / www.louhc.cn 反代至 127.0.0.1:3081，Caddy 自动 HTTPS。
# 改前备份默认 Caddyfile；nginx（3081）配置零改动。
set -euo pipefail
mkdir -p /root/backups
cp -a /etc/caddy/Caddyfile "/root/backups/Caddyfile.bak-20261206"
cat > /etc/caddy/Caddyfile <<'EOF'
louhc.cn, www.louhc.cn {
	reverse_proxy 127.0.0.1:3081
}
EOF
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl reload caddy
sleep 3
systemctl is-active caddy
ss -tulpn | grep -E ":80 |:443 " || echo NO_LISTEN
