#!/bin/bash
set -e
cp /root/upload/blog-server.mjs /root/blog/blog-server.mjs
grep -q BLOG_SHELL /etc/systemd/system/tydora-blog.service || sed -i '/^ExecStart=/i Environment=BLOG_SHELL=v2' /etc/systemd/system/tydora-blog.service
systemctl daemon-reload
systemctl restart tydora-blog tydora-blog-dev
sleep 2
systemctl is-active tydora-blog tydora-blog-dev
# 备份正式静态博客，再重 wrap 为 v2 壳
cp -a /var/www/blog /root/blog/backup-pre-v2-shell
bash /root/blog/promote.sh
TOKEN=$(cat /root/blog/token)
curl -s -X POST -H "authorization: Bearer $TOKEN" http://127.0.0.1:3082/api/rebuild
echo
curl -s -H "authorization: Bearer $TOKEN" http://127.0.0.1:3082/api/notes | head -c 120
echo
md5sum /var/www/tydora-web-demo/bundle.js /var/www/dev/edit/bundle.js
