#!/bin/bash
# 统一部署（服务器侧 body）：pull main → 依赖有变则 ci → build → 重启 prod + demo → 分别 rebuild。
set -euo pipefail
cd /opt/TydoraWeb
OLD=$(md5sum package-lock.json | cut -d' ' -f1)
git fetch origin main && git reset --hard origin/main
NEW=$(md5sum package-lock.json | cut -d' ' -f1)
if [ "$OLD" != "$NEW" ]; then npm ci --no-audit --no-fund; fi
npm run build
systemctl restart tydora-blog.service tydora-blog-demo.service
sleep 1
echo "== rebuild prod"
curl -s -X POST http://127.0.0.1:3082/api/rebuild -H "Authorization: Bearer $(cat /root/blog/token)"; echo
echo "== rebuild demo"
curl -s -X POST http://127.0.0.1:3083/api/rebuild; echo
