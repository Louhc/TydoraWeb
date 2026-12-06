#!/bin/bash
# hsh.louhc.cn 站点块改名为 dsh.louhc.cn（后端 127.0.0.1:3080 不变），louhc 原块不动。
set -euo pipefail
cp -a /etc/caddy/Caddyfile /root/backups/Caddyfile.bak-dsh-20261206
sed -i 's/^hsh\.louhc\.cn {$/dsh.louhc.cn {/' /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl reload caddy
sleep 3
systemctl is-active caddy
cat /etc/caddy/Caddyfile
