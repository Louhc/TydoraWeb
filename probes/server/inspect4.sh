#!/bin/bash
echo "== code classes in prod crypto pages"
grep -oh '<code class="[^"]*"' /var/www/blog/crypto/*.html | sort | uniq -c | head -8
echo "== pre tags"
grep -oh '<pre[^>]*>' /var/www/blog/crypto/*.html | sort | uniq -c | head -5
echo "== block math inner snippet"
F="/var/www/blog/crypto/Poseidon Hash.html"
grep -o 'block-math-inner.\{0,160\}' "$F" | head -2
