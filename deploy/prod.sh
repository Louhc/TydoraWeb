#!/bin/bash
# prod 部署：仅在用户确认后执行。pull main → 依赖有变则 ci → build → restart prod → Bearer rebuild。
set -euo pipefail
# Windows 请用 prod.ps1（本机 bash 可能为 WSL，无 ssh key）；此脚本供 unix/Git Bash。
KEY=${ALIYUN_KEY:-$HOME/.ssh/aliyun}
ssh -i "$KEY" -o BatchMode=yes root@120.77.70.138 bash -s <<'EOF'
set -euo pipefail
cd /opt/TydoraWeb
OLD=$(md5sum package-lock.json | cut -d' ' -f1)
git fetch origin main && git reset --hard origin/main
NEW=$(md5sum package-lock.json | cut -d' ' -f1)
[ "$OLD" != "$NEW" ] && npm ci --no-audit --no-fund
npm run build
systemctl restart tydora-blog.service
sleep 1
curl -s -X POST http://127.0.0.1:3082/api/rebuild -H "Authorization: Bearer $(cat /root/blog/token)"; echo
EOF
