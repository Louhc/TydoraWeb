#!/bin/bash
# 借 check-host.net 外部节点实测 HTTPS（服务器出站干净，绕开本机代理 fake-IP）。
for h in "$@"; do
  rid=$(curl -s -H "Accept: application/json" "https://check-host.net/check-http?host=$h&max_nodes=3" | sed -n 's/.*"request_id":"\([^"]*\)".*/\1/p')
  echo "== $h rid=$rid"
  sleep 8
  curl -s -H "Accept: application/json" "https://check-host.net/check-result/$rid"
  echo
done
