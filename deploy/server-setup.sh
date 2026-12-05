#!/bin/bash
# 一次性：服务器改 git clone 模型。备份旧代码 → clone → 装依赖构建 → 改 systemd/nginx → 删旧代码。
# 数据（vault/meta.json/token/protected.json）留 /root/blog、/root/blog-dev，不动。
set -euo pipefail
STAMP=20261206
BAK=/root/tydoraweb-migrate-bak-$STAMP.tar.gz
REPO_SSH=git@github.com:Louhc/TydoraWeb.git
REPO_HTTPS=https://github.com/Louhc/TydoraWeb.git

echo "== 1 backup old code+conf"
tar czf "$BAK" /root/blog /root/blog-dev /var/www/tydora-web-demo /var/www/dev/edit \
  /etc/nginx/conf.d /etc/systemd/system/tydora-blog.service /etc/systemd/system/tydora-blog-dev.service 2>/dev/null || \
tar czf "$BAK" /root/blog /root/blog-dev /var/www/tydora-web-demo /var/www/dev/edit /etc/nginx /etc/systemd/system/tydora-blog*.service
ls -la "$BAK"

echo "== 2 clone"
mkdir -p /opt
for d in TydoraWeb TydoraWeb-dev; do
  if [ ! -d /opt/$d/.git ]; then
    git clone "$REPO_SSH" /opt/$d 2>/dev/null || git clone "$REPO_HTTPS" /opt/$d
  fi
done
git -C /opt/TydoraWeb checkout main
git -C /opt/TydoraWeb-dev checkout dev 2>/dev/null || git -C /opt/TydoraWeb-dev checkout -b dev origin/main

echo "== 3 install+build"
for d in TydoraWeb TydoraWeb-dev; do
  (cd /opt/$d && npm ci --no-audit --no-fund && node build.mjs)
done

echo "== 4 systemd ExecStart -> clone"
NODE_BIN=$(command -v node)
for pair in "tydora-blog.service:/opt/TydoraWeb" "tydora-blog-dev.service:/opt/TydoraWeb-dev"; do
  u=${pair%%:*}; d=${pair##*:}
  sed -i "s|ExecStart=.*blog-server.mjs|ExecStart=$NODE_BIN $d/server/blog-server.mjs|" /etc/systemd/system/$u
done
systemctl daemon-reload

echo "== 5 nginx alias -> clone dist"
NGINX_CONF=$(grep -rl "tydora-web-demo" /etc/nginx/ | head -1)
echo "conf: $NGINX_CONF"
sed -i "s|/var/www/tydora-web-demo/|/opt/TydoraWeb/web/dist/|g; s|/var/www/dev/edit/|/opt/TydoraWeb-dev/web/dist/|g" "$NGINX_CONF"
nginx -t && systemctl reload nginx

echo "== 6 restart+rebuild"
systemctl restart tydora-blog.service tydora-blog-dev.service
sleep 1
curl -s -X POST http://127.0.0.1:3083/api/rebuild; echo
curl -s -X POST http://127.0.0.1:3082/api/rebuild -H "Authorization: Bearer $(cat /root/blog/token)"; echo

echo "== 7 verify then remove old code (data kept)"
curl -s -o /dev/null -w "prod edit %{http_code}\n" http://127.0.0.1:3081/edit/
curl -s -o /dev/null -w "dev edit %{http_code}\n" http://127.0.0.1:3081/dev/edit/
rm -f /root/blog/blog-server.mjs /root/blog/blog-shell.css /root/blog/themes.css /root/blog/blog-server.mjs.bak-*
rm -f /root/blog-dev/blog-server.mjs /root/blog-dev/blog-shell.css /root/blog-dev/themes.css /root/blog-dev/blog-server.mjs.bak-*
rm -rf /var/www/tydora-web-demo /var/www/dev/edit
echo DONE
