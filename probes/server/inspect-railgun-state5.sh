#!/bin/bash
# 只读勘察5：服务进程/端口归属/服务器 HEAD/当前发布数
systemctl is-active tydora-blog.service
ss -ltnp | grep 3082
ps aux | grep blog-server | grep -v grep | head -5
cd /opt/TydoraWeb && git log --oneline -2
python3 -c "
import json
m = json.load(open('/root/blog/meta.json'))
print('published now:', sum(1 for v in m.values() if isinstance(v, dict) and v.get('published')))
print('meta keys:', len(m))
"
ls /root/blog/vault/crypto/
