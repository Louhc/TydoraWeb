#!/bin/bash
echo "== pages with block-math-inner"
grep -rl 'block-math-inner' /var/www/blog --include=*.html | head -5
F=$(grep -rl 'block-math-inner' /var/www/blog --include=*.html | head -1)
echo "== math markup in $F"
grep -o '.\{80\}block-math-inner.\{220\}' "$F" | head -2
echo "== mathematics-render attrs"
grep -o '<div class="tiptap-mathematics-render[^>]*>' "$F" | head -3
echo "== mermaid box in poseidon"
grep -o '.\{60\}mermaid.\{120\}' "/var/www/blog/crypto/Poseidon Hash.html" | head -4
