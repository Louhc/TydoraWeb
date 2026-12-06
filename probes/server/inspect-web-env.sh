#!/bin/bash
# 只读环境检查：端口占用 / 现有 web 服务 / 防火墙 / DNS / nginx 配置概览
echo "== os"; head -3 /etc/os-release
echo "== 3081"; ss -tulpn | grep ":3081" || echo NONE
echo "== 80/443"; ss -tulpn | grep -E ":80 |:443 " || echo NONE
echo "== binaries"; for b in nginx caddy certbot apache2 httpd; do command -v "$b" || true; done
echo "== services"; systemctl is-active nginx caddy firewalld ufw 2>/dev/null
echo "== firewall"; ufw status 2>/dev/null; firewall-cmd --state 2>/dev/null; iptables -L INPUT -n 2>/dev/null | head -12
echo "== dns"; getent hosts louhc.cn www.louhc.cn || echo DNS_MISSING
echo "== public ip"; curl -s --max-time 5 https://ifconfig.me || echo IP_LOOKUP_FAIL
echo
echo "== nginx listen/server_name"; nginx -T 2>/dev/null | grep -E "^[[:space:]]*(listen|server_name)" | head -25
echo "== nginx conf files"; nginx -T 2>/dev/null | grep "# configuration file" | head -15
