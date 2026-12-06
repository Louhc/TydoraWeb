#!/bin/bash
# nginx mime.types 补 webmanifest 映射（静态资源由 nginx 直serve，MIME 不走 node mime 表）。
set -euo pipefail
cp -a /etc/nginx/mime.types /root/backups/mime.types.bak-20261206
echo "== before tail:"; tail -2 /etc/nginx/mime.types
if ! grep -q webmanifest /etc/nginx/mime.types; then
  sed -i '$i\    application/manifest+json                 webmanifest;' /etc/nginx/mime.types
fi
echo "== after tail:"; tail -3 /etc/nginx/mime.types
nginx -t
systemctl reload nginx
curl -s -o /dev/null -w "manifest: %{http_code}:%{content_type}\n" --max-time 10 https://louhc.cn/static/site.webmanifest
curl -s -o /dev/null -w "demo manifest: %{http_code}:%{content_type}\n" --max-time 10 https://louhc.cn/demo/static/site.webmanifest
