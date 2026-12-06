#!/bin/bash
# 经 Caddy+frp 全链路做 WebSocket 升级对照测试。
# 用法：bash mux-probe.sh <当前 dsh launch token>（token 见 dsh-silent/console.log，勿入库）
# 注意：HTTPS 下 curl 默认 h2 会剥离 Upgrade 头，mux 对照须加 --http1.1。
TOKEN="${1:?usage: mux-probe.sh <launch-token>}"
curl -s -c /tmp/dshjar -o /dev/null "https://dsh.louhc.cn/?token=${TOKEN}"
echo -n "tunnel mux(h2, 预期404假象): "
curl -s -b /tmp/dshjar -o /dev/null -w "%{http_code}" -m 6 \
  -H "Connection: Upgrade" -H "Upgrade: websocket" \
  -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" \
  "https://dsh.louhc.cn/api/remote.mux"
echo
echo -n "tunnel mux(http1.1, 预期101): "
curl -s --http1.1 -b /tmp/dshjar -o /dev/null -w "%{http_code}" -m 6 \
  -H "Connection: Upgrade" -H "Upgrade: websocket" \
  -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" \
  "https://dsh.louhc.cn/api/remote.mux"
echo
echo -n "tunnel index: "
curl -s -b /tmp/dshjar -o /dev/null -w "%{http_code}" -m 6 "https://dsh.louhc.cn/"
echo
