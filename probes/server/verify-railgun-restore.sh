#!/bin/bash
# 恢复后复核：笔记列表 Railgun 条目 + 标题（token 经 $1 传入，不入库）
TOKEN="${1:?usage: verify-railgun-restore.sh <blog-token>}"
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:3082/api/notes | python3 -c "
import json, sys
rows = json.load(sys.stdin)
rows = rows if isinstance(rows, list) else rows.get('notes', rows.get('results', []))
for r in rows:
    s = r.get('slug', '')
    if s.startswith('crypto/Railgun'):
        print(s, '|', r.get('title'), '| published:', r.get('published'))
"
