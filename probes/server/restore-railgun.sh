#!/bin/bash
# Railgun 误删恢复：备份→快照回拷→meta 发布态→重启(启动自动重建)→复核
set -euo pipefail
TS=20261207
echo "== 1 full backup:"
tar -czf /root/backups/railgun-restore-backup-$TS.tar.gz -C / root/blog/vault root/blog/meta.json root/blog/tree-markers.json root/blog/templates.json
ls -la /root/backups/railgun-restore-backup-$TS.tar.gz

echo "== 2 restore snapshots:"
H=/root/blog/.history/crypto/Railgun
V=/root/blog/vault/crypto/Railgun
mkdir -p "$V"
cp "$H/FSM/2026-12-06_18-53-28-357-0a420cff-deleted.tydora" "$V/FSM.tydora"
cp "$H/Groth16/2026-12-06_18-53-28-359-de693f09-deleted.tydora" "$V/Groth16.tydora"
cp "$H/Poseidon Hash/2026-12-06_18-53-28-361-5d1b4085-deleted.tydora" "$V/Poseidon Hash.tydora"
cp "$H/Secret Key/2026-12-06_18-53-28-362-7c322c64-deleted.tydora" "$V/Secret Key.tydora"
cp "$H/匿名集（Privacy Set）的度量逻辑与“交易噪声”/2026-12-06_18-53-28-364-c41c7483-deleted.tydora" "$V/匿名集（Privacy Set）的度量逻辑与“交易噪声”.tydora"

echo "== 3 meta published state (Groth16 only):"
python3 - <<'PY'
import json
p = '/root/blog/meta.json'
m = json.load(open(p, encoding='utf-8'))
m['crypto/Railgun/Groth16'] = {"published": True, "publishedAt": 1796534124204}
for slug in ['crypto/Railgun/FSM', 'crypto/Railgun/Poseidon Hash', 'crypto/Railgun/Secret Key', 'crypto/Railgun/匿名集（Privacy Set）的度量逻辑与“交易噪声”']:
    m.pop(slug, None)
tmp = p + '.tmp'
open(tmp, 'w', encoding='utf-8').write(json.dumps(m, ensure_ascii=False, indent=2) + '\n')
import os
os.replace(tmp, p)
print('published now:', sum(1 for v in m.values() if isinstance(v, dict) and v.get('published')))
PY

echo "== 4 byte-fidelity check:"
sha256sum "$V/FSM.tydora" "$H/FSM/2026-12-06_18-53-28-357-0a420cff-deleted.tydora" | awk '{print $1}' | uniq -c
sha256sum "$V/Groth16.tydora" "$H/Groth16/2026-12-06_18-53-28-359-de693f09-deleted.tydora" | awk '{print $1}' | uniq -c
sha256sum "$V/Poseidon Hash.tydora" "$H/Poseidon Hash/2026-12-06_18-53-28-361-5d1b4085-deleted.tydora" | awk '{print $1}' | uniq -c
sha256sum "$V/Secret Key.tydora" "$H/Secret Key/2026-12-06_18-53-28-362-7c322c64-deleted.tydora" | awk '{print $1}' | uniq -c
sha256sum "$V/匿名集（Privacy Set）的度量逻辑与“交易噪声”.tydora" "$H/匿名集（Privacy Set）的度量逻辑与“交易噪声”/2026-12-06_18-53-28-364-c41c7483-deleted.tydora" | awk '{print $1}' | uniq -c

echo "== 5 restart (startup auto-rebuild):"
systemctl restart tydora-blog.service
sleep 6
systemctl is-active tydora-blog.service
journalctl -u tydora-blog.service --since "-30s" --no-pager | tail -4

echo "== 6 verify:"
ls "$V"
curl -s -o /dev/null -w "Groth16 static: %{http_code}\n" --max-time 10 https://louhc.cn/crypto/Railgun/Groth16.html
curl -s -o /dev/null -w "FSM draft no page: %{http_code}\n" --max-time 10 https://louhc.cn/crypto/Railgun/FSM.html
curl -s --max-time 10 https://louhc.cn/ | grep -c "Groth16" || true
echo RESTORE DONE
