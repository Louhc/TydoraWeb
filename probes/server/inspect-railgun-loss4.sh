#!/bin/bash
# 只读勘察4：Groth16 发布记录/meta tags 形状/删除窗口日志/Railgun 文件内容
echo "== publish railgun since Dec5:"; journalctl -u tydora-blog.service --since "2026-12-05" --no-pager | grep -iE "publish.*railgun" | tail -8
echo "== meta-with-tags sample:"; python3 -c "
import json
m = json.load(open('/root/blog/meta.json'))
for k, v in m.items():
    if isinstance(v, dict) and v.get('tags'):
        print(k, json.dumps(v, ensure_ascii=False)[:160]); break
"
echo "== Railgun file content:"; cat /root/blog/vault/crypto/Railgun.tydora; echo
echo "== delete window logs (CST):"; journalctl -u tydora-blog.service --since "2026-12-07 02:40" --until "2026-12-07 03:10" --no-pager | tail -15
echo "== static Railgun dir:"; ls -la /var/www/blog/crypto/Railgun/
