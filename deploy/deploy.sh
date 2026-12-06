#!/bin/bash
# 统一部署（Unix / Git Bash）：拉取 main → 构建 → 同步重启并重建 prod 与 demo。
# Windows 请使用 deploy/deploy.ps1。
set -euo pipefail
KEY=${ALIYUN_KEY:-$HOME/.ssh/aliyun}
HERE=$(cd "$(dirname "$0")" && pwd)
scp -i "$KEY" -o BatchMode=yes "$HERE/deploy-remote.sh" root@120.77.70.138:/root/upload/
ssh -i "$KEY" -o BatchMode=yes root@120.77.70.138 "bash /root/upload/deploy-remote.sh"
