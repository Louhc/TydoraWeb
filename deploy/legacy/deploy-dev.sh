#!/bin/bash
set -e
# developer staging：/dev/edit（免 token 編輯器）＋ /dev/api（3083，独立 dev 庫）＋ /dev/（靜態預覽）
mkdir -p /var/www/dev/edit /var/www/dev/blog /root/blog-dev
# dev 庫种子 = prod 庫副本（prod 不动）
if [ ! -d /root/blog-dev/vault ]; then cp -a /root/blog/vault /root/blog-dev/vault; fi
cp -a /root/blog/meta.json /root/blog-dev/meta.json
# 靜態預覽初始鏡像
cp -a /var/www/blog/. /var/www/dev/blog/
cp -a /var/www/tydora-web-demo/index.html /var/www/dev/edit/index.html

cat > /etc/systemd/system/tydora-blog-dev.service <<'UNIT'
[Unit]
Description=Tydora blog DEV API (isolated vault, no auth)
After=network.target

[Service]
ExecStart=/usr/local/bin/node /root/blog/blog-server.mjs
Environment=BLOG_ROOT=/root/blog-dev
Environment=BLOG_STATIC=/var/www/dev/blog
Environment=BLOG_PORT=3083
Environment=BLOG_NO_AUTH=1
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now tydora-blog-dev
systemctl restart tydora-blog-dev

# nginx：插入 /dev/ 三個 location（於 server 塊末 } 前）
python3 - <<'PY'
import re
p = "/etc/nginx/sites-available/homepage.conf"
s = open(p, encoding="utf-8").read()
if "/dev/edit/" not in s:
    block = """
    # ── developer staging (/dev/) ──
    location ^~ /dev/edit/ { alias /var/www/dev/edit/; index index.html; try_files $uri $uri/ /dev/edit/index.html; }
    location ^~ /dev/api/ { proxy_pass http://127.0.0.1:3083/api/; proxy_http_version 1.1; proxy_set_header Host $host; proxy_set_header X-Real-IP $remote_addr; client_max_body_size 32m; }
    location ^~ /dev/ { alias /var/www/dev/blog/; index index.html; }
"""
    i = s.rstrip().rfind("\n}")
    s = s[:i] + block + s[i:]
    open(p, "w", encoding="utf-8").write(s)
    print("nginx conf updated")
else:
    print("nginx conf already has /dev/")
PY
nginx -t && nginx -s reload

# promote：君確認後才跑（web 默认；--blog 連靜態博客一起）
cat > /root/blog/promote.sh <<'PROM'
#!/bin/bash
set -e
cp -a /var/www/dev/edit/. /var/www/tydora-web-demo/
echo "web promoted: /dev/edit -> /edit"
if [ "$1" = "--blog" ]; then
  cp -a /var/www/dev/blog/. /var/www/blog/
  echo "blog promoted: /dev/ -> /"
fi
PROM
chmod +x /root/blog/promote.sh
sleep 1
systemctl is-active tydora-blog-dev
curl -s -o /dev/null -w 'dev-api=%{http_code}\n' http://127.0.0.1:3083/api/notes
curl -s -o /dev/null -w 'dev-edit=%{http_code}\n' http://127.0.0.1:3081/dev/edit/
curl -s -o /dev/null -w 'dev-blog=%{http_code}\n' http://127.0.0.1:3081/dev/
echo DEV-DEPLOY-OK
