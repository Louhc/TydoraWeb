#!/bin/bash
# 只读勘察：Railgun 误删恢复源盘点
echo "== vault remnants:"; ls /root/blog/vault | grep -i railgun || echo "(none)"
echo "== vault tree railgun paths:"; find /root/blog/vault -iname "*railgun*" || echo "(none)"
echo "== history dirs:"; ls /root/blog/.history | grep -i railgun || echo "(none)"
echo "== history files:"; find /root/blog/.history -ipath "*railgun*" -type f | head -40 || true
echo "== meta entries:"; grep -io '"[^"]*railgun[^"]*"' /root/blog/meta.json | sort -u | head -20 || echo "(none)"
echo "== static remnants:"; find /var/www/blog -iname "*railgun*" | head -20 || echo "(none)"
echo "== demo untouched check:"; find /root/blog-demo/vault -iname "*railgun*" | head -10 || echo "(none)"
echo "== backup tar contents:"; tar -tzf /root/backups/tags-backup-20261206.tar.gz | grep -i railgun | head -30 || echo "(none)"
echo "== recent delete logs:"; journalctl -u tydora-blog.service --since "2026-12-07 02:30" --no-pager | grep -iE "delete|folder|railgun|protect" | tail -30 || true
