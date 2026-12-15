# 统一部署（Windows 原生 ssh）：打包本地 main bundle 渡运上服务器 → 构建 → 同步重启并重建 prod 与 demo。
$ErrorActionPreference = "Stop"
$key = if ($env:ALIYUN_KEY) { $env:ALIYUN_KEY } else { "$env:USERPROFILE\.ssh\aliyun" }
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$repo = Split-Path -Parent $here
$bundle = Join-Path $env:TEMP "tydora-main.bundle"

Push-Location $repo
try {
  git bundle create $bundle main
  if ($LASTEXITCODE) { throw "git bundle failed" }
} finally {
  Pop-Location
}

try {
  scp -i $key -o BatchMode=yes $bundle "$here\deploy-remote.sh" root@120.77.70.138:/root/upload/
  if ($LASTEXITCODE) { throw "Deployment upload failed" }
  ssh -i $key -o BatchMode=yes root@120.77.70.138 "bash /root/upload/deploy-remote.sh"
  if ($LASTEXITCODE) { throw "Remote deployment failed" }
} finally {
  Remove-Item -Force -ErrorAction SilentlyContinue $bundle
}
