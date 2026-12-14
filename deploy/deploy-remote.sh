#!/bin/bash
# 统一部署（服务器侧 body）：优先消费上传的 git bundle（规避直连 GitHub TLS 抖动），
# 否则回退 git fetch origin main → 依赖有变则 ci → build → 重启 prod + demo → 分别 rebuild。
set -euo pipefail
cd /opt/TydoraWeb
# postinstall applies the editor patches even when dependency versions stay fixed.
OLD=$(git ls-tree HEAD -- package-lock.json patches)

BUNDLE="/root/upload/tydora-main.bundle"
if [ -f "$BUNDLE" ]; then
  echo "== fetch from uploaded bundle"
  git fetch "$BUNDLE" main:refs/remotes/origin/main
  rm -f "$BUNDLE"
else
  echo "== fetch from origin/main"
  git fetch origin main
fi

git reset --hard origin/main
git log --oneline -1

NEW=$(git ls-tree HEAD -- package-lock.json patches)
if [ "$OLD" != "$NEW" ]; then
  npm ci --no-audit --no-fund
fi

npm run build
systemctl restart tydora-blog.service tydora-blog-demo.service
sleep 1

echo "== rebuild prod"
curl -s -X POST http://127.0.0.1:3082/api/rebuild -H "Authorization: Bearer $(cat /root/blog/token)"; echo
echo "== rebuild demo"
curl -s -X POST http://127.0.0.1:3083/api/rebuild; echo

echo "== verify"
for u in "/" "/edit/" "/demo/" "/demo/edit/"; do
  printf "%-14s -> %s\n" "$u" "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:3081${u}")"
done
for pair in "/demo:/demo/" "/demo/edit:/demo/edit/" "/edit:/edit/"; do
  src="${pair%%:*}"
  want="${pair##*:}"
  loc=$(curl -sI -H "Host: louhc.cn" "http://127.0.0.1:3081${src}" | awk 'tolower($1)=="location:"{gsub("\r",""); print $2}')
  printf "%-14s -> 301 %s\n" "$src" "$loc"
  if echo "$loc" | grep -q ":3081"; then
    echo "WARN: ${src} redirect still exposes :3081 (${loc}); run deploy/apply-nginx-fix.sh" >&2
  fi
done
echo "prod auth: $(curl -s http://127.0.0.1:3081/api/auth/status)"
echo "demo auth: $(curl -s http://127.0.0.1:3081/demo/api/auth/status)"
echo "DEPLOY DONE"
