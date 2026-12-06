#!/bin/bash
# 统一部署（Unix / Git Bash）：打包本地 main bundle 渡运上服务器 → 构建 → 同步重启并重建 prod 与 demo。
# Windows 请使用 deploy/deploy.ps1。
set -euo pipefail
KEY=${ALIYUN_KEY:-$HOME/.ssh/aliyun}
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/.." && pwd)
BUNDLE=$(mktemp /tmp/tydora-main.XXXXXX.bundle)
trap 'rm -f "$BUNDLE"' EXIT

git -C "$REPO" bundle create "$BUNDLE" main
scp -i "$KEY" -o BatchMode=yes "$BUNDLE" root@120.77.70.138:/root/upload/tydora-main.bundle
scp -i "$KEY" -o BatchMode=yes "$HERE/deploy-remote.sh" root@120.77.70.138:/root/upload/deploy-remote.sh
ssh -i "$KEY" -o BatchMode=yes root@120.77.70.138 "bash /root/upload/deploy-remote.sh"
