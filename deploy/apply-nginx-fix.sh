#!/bin/bash
# 安全应用受控 Nginx 配置与资产目录对齐（先备份，不覆盖已有文件，并断言 301 与 CSP 生效）。
set -euo pipefail

STAMP=$(date +%Y%m%d-%H%M%S)
NGINX_SRC="/opt/TydoraWeb/deploy/nginx/homepage.conf"
NGINX_DST="/etc/nginx/sites-available/homepage.conf"
BAK="/root/nginx-homepage-bak-${STAMP}.conf"

echo "== 1. 备份当前 Nginx 配置 -> ${BAK}"
cp -a "$NGINX_DST" "$BAK"

echo "== 2. 无损补齐历史图片资产至隔离目录（仅补缺失，不覆盖已有文件）"
mkdir -p /var/www/blog/assets /var/www/demo/blog/assets
if [ -d /var/www/blog-assets ]; then
  cp -an /var/www/blog-assets/. /var/www/blog/assets/ || true
  cp -an /var/www/blog-assets/. /var/www/demo/blog/assets/ || true
fi

echo "== 3. 安装受控 homepage.conf 并校验重载"
cp -f "$NGINX_SRC" "$NGINX_DST"
nginx -t
systemctl reload nginx

echo "== 4. 断言无斜杠 301 重定向不泄露 :3081 端口"
for pair in "/demo:/demo/" "/demo/edit:/demo/edit/" "/edit:/edit/"; do
  src="${pair%%:*}"
  want="${pair##*:}"
  hdrs=$(curl -sI -H "Host: louhc.cn" "http://127.0.0.1:3081${src}")
  code=$(printf '%s\n' "$hdrs" | awk 'NR==1{print $2}')
  loc=$(printf '%s\n' "$hdrs" | awk 'tolower($1)=="location:"{gsub("\r",""); print $2}')
  echo "  ${src} -> HTTP ${code} Location: ${loc}"
  if [ "$code" != "301" ] || [ "$loc" != "$want" ]; then
    echo "ERROR: expected 301 -> ${want}, got ${code} -> ${loc}" >&2
    exit 1
  fi
done

echo "== 5. 断言 Prod / Demo 编辑器允许 blob PDF 内嵌预览"
for route in /edit/ /demo/edit/; do
  hdrs=$(curl -fsSI "http://127.0.0.1:3081${route}")
  csp=$(printf '%s\n' "$hdrs" | awk 'tolower($1)=="content-security-policy:"{sub(/^[^:]*:[[:space:]]*/,""); gsub("\r",""); print}')
  if ! printf '%s\n' "$csp" | grep -Fq "frame-src 'self' blob:;"; then
    echo "ERROR: ${route} missing frame-src 'self' blob: in Content-Security-Policy" >&2
    exit 1
  fi
  echo "  ${route} -> frame-src 'self' blob:"
done

echo "== 6. 断言 3081 仅绑定回环接口（禁止 0.0.0.0:3081 / [::]:3081）"
if command -v ss >/dev/null 2>&1; then
  LISTEN_3081=$(ss -tlnH 'sport = :3081' || true)
  echo "$LISTEN_3081"
  if printf '%s\n' "$LISTEN_3081" | grep -Eq '(\*:3081|0\.0\.0\.0:3081|\[::\]:3081)'; then
    echo "ERROR: port 3081 is still exposed on wildcard interface!" >&2
    exit 1
  fi
fi
echo "NGINX FIX VERIFIED"
