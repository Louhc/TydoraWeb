#!/bin/bash
set -e
# 备份旧 conf
cp -f /etc/nginx/sites-available/homepage.conf /root/blog/homepage.conf.bak 2>/dev/null || cp -f /etc/nginx/sites-available/homepage.conf /root/homepage.conf.bak
mkdir -p /root/blog /var/www/blog /var/www/tydora-web-demo
cp -f /root/upload/homepage.conf /etc/nginx/sites-available/homepage.conf
cp -f /root/upload/blog-server.mjs /root/blog/blog-server.mjs
cp -f /root/upload/index.html /root/upload/bundle.js /root/upload/bundle.css /var/www/tydora-web-demo/
chmod 644 /var/www/tydora-web-demo/* /var/www/blog/* 2>/dev/null || true
# systemd 服务
cat > /etc/systemd/system/tydora-blog.service <<'UNIT'
[Unit]
Description=Tydora blog API (vault .tydora + static publish)
After=network.target
[Service]
ExecStart=/usr/local/bin/node /root/blog/blog-server.mjs
Restart=always
RestartSec=2
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now tydora-blog.service
sleep 1
systemctl is-active tydora-blog.service
nginx -t
nginx -s reload
sleep 1
TOKEN=$(cat /root/blog/token)
# 种子文章（.tydora）
curl -s -X PUT http://127.0.0.1:3082/api/notes/hello \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"title":"Hello Tydora Blog","md":"# Hello Tydora Blog\n\n第一篇：由 Tydora 网页端编辑、存为 `.tydora`、渲染为静态页。\n\n## 行内模板\n\n- 下划线：{{Wavy|||波浪文字}}、{{Straight|red|2|直線}}\n- 颜色/高亮：{{Color|red|紅字}}、{{Hilite|yellow|黃底}}\n- 注音：{{Ruby|心構|こころがまえ}}\n- 行內數學：$\\\\frac12$、$q=(1-f)n$\n\n## 塊級數學\n\n$$tag \\\\leftarrow \\\\{0,1\\\\}^\\\\lambda$$\n\n> 支援 Markdown：標題、列表、代碼塊、表格、引用。\n"}'
echo
curl -s http://127.0.0.1:3082/api/notes -H "authorization: Bearer $TOKEN"
echo
for u in / /edit/ /home/ /tydora/; do
  printf "%s=%s\n" "$u" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3081$u)"
done
