#!/bin/bash
echo "== dev bodies"
cd /root/blog-dev/vault
for f in *.tydora; do echo "-- $f"; grep -o '"body": "# .\{0,40\}' "$f" | head -1; done
echo "== prod vault list"
ls /root/blog/vault | head -20
echo "== prod 格式总览 body head"
grep -o '"body": "# .\{0,40\}' "/root/blog/vault/格式总览.tydora" 2>/dev/null | head -1
echo "== dev static 格式总览 inner head"
grep -o 'tydora-blog-content"><div class="tiptap[^>]*>.\{0,80\}' "/var/www/dev/blog/格式总览.html" | head -1
