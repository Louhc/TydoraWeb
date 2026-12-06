#!/bin/bash
# 一次性：prod 推重构版（a5ce4cb）。备份 → bundle 渡运 → ci/build → restart → Bearer rebuild。
set -euo pipefail
BAK=/root/prod-refactor-bak-20261206.tar.gz
echo "== backup"
tar czf "$BAK" /opt/TydoraWeb /var/www/blog /etc/systemd/system/tydora-blog.service /etc/nginx/sites-available/homepage.conf
ls -la "$BAK"
echo "== clone update via bundle"
cd /opt/TydoraWeb
git fetch /root/upload/deploy-fix.bundle main:refs/remotes/origin/main
git reset --hard origin/main
git log --oneline -1
echo "== install+build"
npm ci --no-audit --no-fund 2>&1 | tail -2
npm run build 2>&1 | tail -2
echo "== restart+rebuild"
systemctl restart tydora-blog.service
sleep 1
curl -s -X POST http://127.0.0.1:3082/api/rebuild -H "Authorization: Bearer $(cat /root/blog/token)"
echo
echo "== verify"
curl -s -o /dev/null -w "prod edit %{http_code}\n" http://127.0.0.1:3081/edit/
curl -s -o /dev/null -w "prod home %{http_code}\n" http://127.0.0.1:3081/
grep -c '」』》】' server/dist/shared.mjs
echo DONE
