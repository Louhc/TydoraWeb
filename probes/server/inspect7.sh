#!/bin/bash
F="/var/www/dev/blog/格式总览.html"
echo "== static h1/h2"
grep -o '<h1[^>]*>[^<]\{0,40\}' "$F" | head -2
grep -o '<h2[^>]*>[^<]\{0,30\}' "$F" | head -4
echo "== static mtime"
ls -la --time-style=+%m-%d_%H:%M "$F"
echo "== dev blog-dev dir extras"
ls /root/blog-dev/
echo "== any backups"
ls /root/upload/ | head -20
