#!/bin/bash
F=/var/www/dev/blog/格式总览.html
echo "== baked header/main/article/toc classes"
grep -o '<header[^>]*>.\{0,120\}' "$F" | head -1
grep -o '<main[^>]*>' "$F" | head -1
grep -o '<article[^>]*>' "$F" | head -1
grep -o 'class="blog-toc[^"]*"' "$F" | head -1
echo "== root font-size anywhere in baked page"
grep -o 'html{[^}]*font-size[^}]*}' "$F" | head -3
grep -o ':root{[^}]*font-size[^}]*}' "$F" | head -3
echo "== prod pages with display math"
grep -rl 'class="katex-display"' /var/www/blog --include=*.html | head -5
