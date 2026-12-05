#!/bin/bash
cd /root/blog-dev/vault
for f in 格式总览.tydora 日语与排版示例.tydora; do
  echo "== $f"
  grep -o '"md":"# .\{0,50\}' "$f" | head -1
done
echo "== api GET 格式总览 md head"
curl -s -H 'x-guest-id: probe-check' 'http://127.0.0.1:3083/api/notes/%E6%A0%BC%E5%BC%8F%E6%80%BB%E8%A7%88' | grep -o '"md":"# .\{0,50\}' | head -1
