#!/bin/bash
# 线上 favicon 部署验证：HEAD、双站点资产可达性、head 链接计数
cd /opt/TydoraWeb && git log --oneline -1
for u in \
  https://louhc.cn/favicon.ico \
  https://louhc.cn/static/favicon.ico \
  https://louhc.cn/static/favicon-32x32.png \
  https://louhc.cn/static/site.webmanifest \
  https://louhc.cn/demo/favicon.ico \
  https://louhc.cn/demo/static/apple-touch-icon.png; do
  echo -n "$u "
  curl -s -o /dev/null -w "%{http_code}:%{content_type}" --max-time 10 "$u"
  echo
done
echo -n "prod head icon links: "; curl -s https://louhc.cn/ | grep -c "favicon.ico"
echo -n "demo head icon links: "; curl -s https://louhc.cn/demo/ | grep -c "demo/static/favicon.ico"
echo -n "editor shell icon link: "; curl -s https://louhc.cn/edit/ | grep -c "../favicon.ico"
