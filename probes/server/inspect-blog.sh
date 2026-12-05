#!/bin/bash
F="/var/www/blog/crypto/Poseidon Hash.html"
echo "== katex/mermaid counts (prod page)"
grep -c katex "$F"
grep -c mermaid "$F"
echo "== black box markup"
grep -o '.\{120\}Poseidon Round Function.\{200\}' "$F" | head -2
echo "== shell css subset classes"
grep -o 'max-w-5xl\|max-w-4xl\|max-w-3xl\|w-56\|gap-10\|gap-12\|max-w-\[720px\]' /root/blog/blog-shell.css | sort | uniq -c
echo "== prod server template widths"
grep -n 'max-w-' /root/blog/blog-server.mjs | head -14
echo "== dev server template widths"
grep -n 'max-w-' /root/blog-dev/blog-server.mjs | head -14
echo "== dev server vs upload diff"
diff -q /root/blog-dev/blog-server.mjs /root/upload/blog-server.mjs 2>/dev/null || true
echo "== math markup in dev hello page"
D=$(ls /var/www/dev/blog/*.html 2>/dev/null | head -20)
echo "$D"
