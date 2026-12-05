set -e
CONF=/etc/nginx/sites-available/homepage.conf
grep -q 'location ^~ /assets/' $CONF || sed -i 's|    location = /dev/edit {|    location ^~ /assets/ { alias /var/www/blog-assets/; }\n    location ^~ /dev/assets/ { alias /var/www/blog-assets/; }\n    location = /dev/edit {|' $CONF
nginx -t && nginx -s reload
sleep 1
curl -s -o /dev/null -w "prod-asset %{http_code} %{size_download}\n" http://127.0.0.1:3081/assets/image-20261109-002954.png
curl -s -o /dev/null -w "dev-asset %{http_code} %{size_download}\n" http://120.77.70.138:3081/dev/assets/image-20261109-002954.png
