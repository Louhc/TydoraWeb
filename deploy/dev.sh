#!/bin/bash
# dev 部署：pull dev → 依赖有变则 ci → build → restart dev → rebuild dev。本机执行，ssh 上服务器。
set -euo pipefail
KEY=${ALIYUN_KEY:-C:\\Users\\lenovo\\.ssh\\aliyun}
ssh -i "$KEY" -o BatchMode=yes root@120.77.70.138 bash -s <<'EOF'
set -euo pipefail
cd /opt/TydoraWeb-dev
OLD=$(md5sum package-lock.json | cut -d' ' -f1)
git fetch origin dev && git reset --hard origin/dev
NEW=$(md5sum package-lock.json | cut -d' ' -f1)
[ "$OLD" != "$NEW" ] && npm ci --no-audit --no-fund
node build.mjs
systemctl restart tydora-blog-dev.service
sleep 1
curl -s -X POST http://127.0.0.1:3083/api/rebuild; echo
EOF
