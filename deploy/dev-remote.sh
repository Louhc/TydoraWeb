#!/bin/bash
# dev 服务器侧_body：pull dev → 依赖有变则 ci → build → restart dev → rebuild dev。
set -euo pipefail
cd /opt/TydoraWeb-dev
OLD=$(md5sum package-lock.json | cut -d' ' -f1)
git fetch origin dev && git reset --hard origin/dev
NEW=$(md5sum package-lock.json | cut -d' ' -f1)
if [ "$OLD" != "$NEW" ]; then npm ci --no-audit --no-fund; fi
npm run build
systemctl restart tydora-blog-dev.service
sleep 1
curl -s -X POST http://127.0.0.1:3083/api/rebuild; echo
