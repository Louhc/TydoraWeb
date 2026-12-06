# dev 部署（Windows 原生 ssh，避 WSL bash）：scp body → ssh 执行。
$ErrorActionPreference = "Stop"
$key = if ($env:ALIYUN_KEY) { $env:ALIYUN_KEY } else { "$env:USERPROFILE\.ssh\aliyun" }
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
scp -i $key -o BatchMode=yes "$here\dev-remote.sh" root@120.77.70.138:/root/upload/
ssh -i $key -o BatchMode=yes root@120.77.70.138 "bash /root/upload/dev-remote.sh"
