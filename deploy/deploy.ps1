# 统一部署（Windows 原生 ssh）：拉取 main → 构建 → 同步重启并重建 prod 与 demo。
$ErrorActionPreference = "Stop"
$key = if ($env:ALIYUN_KEY) { $env:ALIYUN_KEY } else { "$env:USERPROFILE\.ssh\aliyun" }
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
scp -i $key -o BatchMode=yes "$here\deploy-remote.sh" root@120.77.70.138:/root/upload/
ssh -i $key -o BatchMode=yes root@120.77.70.138 "bash /root/upload/deploy-remote.sh"
