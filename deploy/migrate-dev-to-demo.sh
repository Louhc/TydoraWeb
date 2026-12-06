#!/bin/bash
# 一次性迁移脚本：废弃服务器 /dev 与 /opt/TydoraWeb-dev，改为共享 /opt/TydoraWeb 的 /demo 展示实例。
set -euo pipefail

STAMP=$(date +%Y%m%d-%H%M%S)
BAK="/root/tydora-dev-to-demo-bak-${STAMP}.tar.gz"
NGINX_CONF="/etc/nginx/sites-available/homepage.conf"
NODE_BIN=$(command -v node)

echo "== 1. 备份现有配置与 dev 数据 -> ${BAK}"
tar czf "$BAK" \
  "$NGINX_CONF" \
  /etc/systemd/system/tydora-blog.service \
  /etc/systemd/system/tydora-blog-dev.service \
  /root/blog-dev 2>/dev/null || true
ls -lh "$BAK"

echo "== 2. 停止并禁用旧 tydora-blog-dev.service"
systemctl disable --now tydora-blog-dev.service 2>/dev/null || true
rm -f /etc/systemd/system/tydora-blog-dev.service

echo "== 3. 迁移演示数据目录 /root/blog-dev -> /root/blog-demo"
if [ ! -d /root/blog-demo ] && [ -d /root/blog-dev ]; then
  mv /root/blog-dev /root/blog-demo
fi
mkdir -p /root/blog-demo/vault /var/www/demo/blog

echo "== 4. 写入 tydora-blog-demo.service（共享 /opt/TydoraWeb，免登录纯展示）"
cat > /etc/systemd/system/tydora-blog-demo.service <<EOF
[Unit]
Description=Tydora blog DEMO API (isolated showcase vault, no auth)
After=network.target

[Service]
ExecStart=${NODE_BIN} /opt/TydoraWeb/server/blog-server.mjs
Environment=BLOG_ROOT=/root/blog-demo
Environment=BLOG_STATIC=/var/www/demo/blog
Environment=BLOG_PORT=3083
Environment=BLOG_NO_AUTH=1
Environment=BLOG_SHELL=v2
Environment=BLOG_BASE=/demo
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

echo "== 5. 更新 Nginx 配置（/dev -> /demo，共享 /opt/TydoraWeb/web/dist/）"
python3 - "$NGINX_CONF" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
s = p.read_text(encoding="utf-8")
replacements = [
    ("location ^~ /dev/assets/ { alias /var/www/blog-assets/; }", "location ^~ /demo/assets/ { alias /var/www/blog-assets/; }"),
    ("location = /dev/edit { return 301 /dev/edit/; }", "location = /demo/edit { return 301 /demo/edit/; }"),
    ("location = /dev { return 301 /dev/; }", "location = /demo { return 301 /demo/; }"),
    ("# ── developer staging (/dev/) ──", "# ── public showcase demo (/demo/) ──"),
    (
        "location ^~ /dev/edit/ { alias /opt/TydoraWeb-dev/web/dist/; index index.html; try_files $uri $uri/ /dev/edit/index.html; }",
        "location ^~ /demo/edit/ { alias /opt/TydoraWeb/web/dist/; index index.html; try_files $uri $uri/ /demo/edit/index.html; }",
    ),
    (
        "location ^~ /dev/api/ { proxy_pass http://127.0.0.1:3083/api/; proxy_http_version 1.1; proxy_set_header Host $host; proxy_set_header X-Real-IP $remote_addr; client_max_body_size 32m; }",
        "location ^~ /demo/api/ { proxy_pass http://127.0.0.1:3083/api/; proxy_http_version 1.1; proxy_set_header Host $host; proxy_set_header X-Real-IP $remote_addr; client_max_body_size 32m; }",
    ),
    (
        "location ^~ /dev/ { alias /var/www/dev/blog/; index index.html; }",
        "location ^~ /demo/ { alias /var/www/demo/blog/; index index.html; }",
    ),
]
missing = []
for old, new in replacements:
    if old in s:
        s = s.replace(old, new)
    elif new not in s:
        missing.append(old)
if missing:
    raise SystemExit("ERROR: Nginx replacements failed to match:\n  " + "\n  ".join(missing))
p.write_text(s, encoding="utf-8")
PY
nginx -t

echo "== 6. 拉取 /opt/TydoraWeb main 并构建"
cd /opt/TydoraWeb
OLD=$(md5sum package-lock.json | cut -d' ' -f1)
git fetch origin main && git reset --hard origin/main
NEW=$(md5sum package-lock.json | cut -d' ' -f1)
if [ "$OLD" != "$NEW" ]; then npm ci --no-audit --no-fund; fi
npm run build

echo "== 7. 启动 prod 与 demo 服务并重载 Nginx"
systemctl daemon-reload
systemctl enable --now tydora-blog-demo.service
systemctl restart tydora-blog.service tydora-blog-demo.service
systemctl reload nginx
sleep 1

echo "== 8. 触发 prod 与 demo 静态重建"
curl -s -X POST http://127.0.0.1:3082/api/rebuild -H "Authorization: Bearer $(cat /root/blog/token)"; echo
curl -s -X POST http://127.0.0.1:3083/api/rebuild; echo

echo "== 9. 验收探活"
for u in "/" "/edit/" "/demo/" "/demo/edit/"; do
  printf "%-14s -> %s\n" "$u" "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:3081${u}")"
done
echo "prod auth: $(curl -s http://127.0.0.1:3081/api/auth/status)"
echo "demo auth: $(curl -s http://127.0.0.1:3081/demo/api/auth/status)"

echo "== 10. 清理已废弃的 /opt/TydoraWeb-dev 与 /var/www/dev"
rm -rf /opt/TydoraWeb-dev /var/www/dev
echo "MIGRATION DONE"
