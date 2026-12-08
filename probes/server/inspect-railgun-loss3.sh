#!/bin/bash
# 只读勘察3：发布日志/meta 结构/快照正文与标签线索
echo "== publish logs railgun:"; journalctl -u tydora-blog.service --since "2026-12-06 00:00" --no-pager | grep -iE "\[publish\].*railgun" | tail -15
echo "== delete/folder logs:"; journalctl -u tydora-blog.service --since "2026-12-06 18:50" --until "2026-12-06 19:00" --no-pager | tail -25
echo "== meta entry shape:"; python3 -c "
import json
m = json.load(open('/root/blog/meta.json'))
k = 'crypto/Proactive Secret Sharing without Erasures'
print(json.dumps(m.get(k), ensure_ascii=False))
print('total meta keys:', len(m))
"
echo "== snapshot headers+hashtags:"; python3 - <<'PY'
import json, glob, re, os
for f in sorted(glob.glob('/root/blog/.history/crypto/Railgun/*/*-deleted.tydora')):
    raw = open(f, encoding='utf-8').read()
    doc = json.loads(raw)
    body = doc.get('body', '')
    tags = sorted(set(re.findall(r'(?:^|\s)#([^\s#.,;:!?()\[\]{}"\'`|]+)', body, re.M)))
    print('---', os.path.relpath(f, '/root/blog/.history'))
    print('title:', doc.get('title'), '| created:', doc.get('created'), '| updated:', doc.get('updated'), '| bytes:', len(raw))
    print('hashtags:', tags)
    print('body head:', body[:80].replace('\n', ' / '))
PY
echo "== backup meta railgun tags:"; tar -xzOf /root/backups/tags-backup-20261206.tar.gz root/blog/meta.json | python3 -c "
import json, sys
m = json.load(sys.stdin)
for k in m:
    if 'railgun' in k.lower(): print(k, json.dumps(m[k], ensure_ascii=False)[:200])
"
echo "== static crypto dir:"; ls -la /var/www/blog/crypto/ | head
