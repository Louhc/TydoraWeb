#!/bin/bash
# 只读前置检查：3080 服务 / hsh DNS / web 服务归属 / 现有 Caddyfile
echo "== 3080"; ss -tulpn | grep ":3080" || echo NONE
echo "== 3080 http probe"; curl -s -o /dev/null -w "%{http_code}\n" --max-time 5 http://127.0.0.1:3080/ || echo PROBE_FAIL
echo "== dns hsh"; getent hosts hsh.louhc.cn || echo DNS_MISSING
echo "== services"; systemctl is-active caddy nginx 2>/dev/null
echo "== Caddyfile"; cat /etc/caddy/Caddyfile
