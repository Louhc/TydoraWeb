#!/bin/bash
# 追加 hsh.louhc.cn 站点块（反代 127.0.0.1:3080），保留 louhc 原有配置不变。
set -euo pipefail
cp -a /etc/caddy/Caddyfile /root/backups/Caddyfile.bak-hsh-20261206
cat >> /etc/caddy/Caddyfile <<'EOF'

hsh.louhc.cn {
	reverse_proxy 127.0.0.1:3080
}
EOF
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl reload caddy
sleep 3
systemctl is-active caddy
cat /etc/caddy/Caddyfile
