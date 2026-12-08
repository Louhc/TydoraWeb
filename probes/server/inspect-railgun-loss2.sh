#!/bin/bash
# 只读勘察2：Railgun 恢复源精确盘点
echo "== vault/crypto now:"; ls -la /root/blog/vault/crypto/ | head -20
echo "== full history tree (sorted):"; find /root/blog/.history/crypto/Railgun -type f | sort
echo "== history crypto/Railgun file dir:"; ls /root/blog/.history/crypto/ | grep -i railgun
echo "== meta keys with railgun (python):"; python3 -c "
import json
m = json.load(open('/root/blog/meta.json'))
keys = [k for k in m if 'railgun' in k.lower()]
print('railgun keys:', keys)
for k in keys: print(k, json.dumps(m[k], ensure_ascii=False)[:200])
print('crypto keys sample:', [k for k in m if k.startswith('crypto/')][:10])
"
echo "== static railgun pages:"; find /var/www/blog/crypto/Railgun -type f | sort
echo "== delete logs (UTC window):"; journalctl -u tydora-blog.service --since "2026-12-06 18:40" --until "2026-12-06 19:10" --no-pager | grep -iE "delete|folder|railgun" | tail -25
echo "== deleted snapshot heads:"; for f in $(find /root/blog/.history/crypto/Railgun -name "*-deleted.tydora" | sort); do echo "--- $f"; head -6 "$f"; done
echo "== tree-markers railgun:"; grep -io '"[^"]*railgun[^"]*"' /root/blog/tree-markers.json | head || echo "(none)"
