#!/bin/bash
F="/var/www/dev/blog/格式总览.html"
echo "== mermaid contexts"
grep -o '.\{80\}mermaid.\{120\}' "$F" | head -6
echo "== task checked"
grep -o 'data-type="taskItem"[^>]*' "$F" | head -4
grep -o 'class="task-checkbox[^"]*"[^>]*' "$F" | head -4
