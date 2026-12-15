#!/bin/bash
# No server writes unless --apply is explicitly supplied with the reviewed inventory ID.
set -euo pipefail
cd /opt/TydoraWeb
export LC_ALL=C
base=/var/lib/tydora
units=(tydora-blog.service tydora-blog-demo.service)
roots=(/root/blog /root/blog-demo /var/www/blog /var/www/demo/blog)
names=(prod demo)
dropin() { echo "/etc/systemd/system/$1.d/90-tydora-print.conf"; }
inventory() {
  node - "$base" "${roots[@]}" <<'NODE'
const fs = require("node:fs");
const [base, ...roots] = process.argv.slice(2);
for (const [i, root] of roots.entries()) {
  const name = i % 2 ? "demo" : "prod";
  const dest = i < 2 ? base + "/" + name : root;
  if (fs.realpathSync(root) !== root || !fs.statSync(root).isDirectory()) throw Error("Unexpected root");
  function visit(rel) {
    const path = root + rel;
    const s = fs.lstatSync(path);
    if (i >= 2 && (s.uid || s.gid)) throw Error("Unexpected static owner " + path);
    if (!s.isDirectory() && !(s.isFile() && s.nlink === 1)) throw Error("Unsafe path " + path);
    const mode = (s.mode & 0o7777).toString(8);
    const next = i >= 2 ? mode : !rel ? "700" : rel === "/token" ? "600" : mode;
    console.log([JSON.stringify(path), JSON.stringify(dest + rel), s.uid + ":" + s.gid + "/" + mode,
      "tydora-" + name + "/" + next, s.size, s.mtimeMs].join("\t"));
    if (s.isDirectory()) for (const child of fs.readdirSync(path).sort()) visit(rel + "/" + child);
  }
  visit("");
}
NODE
}
check_layout() {
  [[ ! -e $base && ! -L $base && -s /root/blog/token && -s /root/blog-demo/token ]]
  for unit in "${units[@]}"; do
    [[ ! -e $(dropin "$unit") && ! -L $(dropin "$unit") ]]
    [[ -z $(systemctl show "$unit" -p User --value) ]]
  done
}
check_layout
if [[ ${1:---dry-run} == --dry-run ]]; then
  printf 'before\tafter\tuid:gid/mode\tnew user and group/mode\tbytes\tmtimeMs\n'
  entries=$(inventory)
  printf '%s\n' "$entries"
  printf '%s\n' "$entries" | sha256sum | awk '{print "inventory", $1}'
  exit 0
fi
[[ $# == 2 && $1 == --apply && $2 =~ ^[0-9a-f]{64}$ ]]
[[ $(inventory | sha256sum | cut -d' ' -f1) == "$2" ]]
source deploy/slides-runtime.sh
for name in prod demo; do
  user=tydora-$name
  if ! id "$user" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir "/run/$user" --shell /usr/sbin/nologin "$user"
  fi
  [[ $(id -Gn "$user") == "$user" && $(getent passwd "$user" | cut -d: -f6-) == "/run/$user:/usr/sbin/nologin" ]]
done
preflight_print
backup=$(mktemp -d /root/tydora-print.XXXXXXXX)
echo "backup $backup"
changed_static=()
restore_units() {
  trap - EXIT
  set +e
  for dir in "${changed_static[@]}"; do chown -R root:root "$dir"; done
  for unit in "${units[@]}"; do
    rm -f -- "$(dropin "$unit")"
  done
  systemctl daemon-reload
  systemctl start "${units[@]}"
  echo "Migration aborted. Original roots retained. Backup directory: $backup" >&2
}
trap restore_units EXIT
systemctl stop "${units[@]}"
[[ $(inventory | sha256sum | cut -d' ' -f1) == "$2" ]]
tar -C / -cpf "$backup/before.tar" root/blog root/blog-demo var/www/blog var/www/demo/blog etc/systemd/system
tar -C / -df "$backup/before.tar"
sha256sum "$backup/before.tar" > "$backup/before.sha256"
install -d -m 0700 "$base"
for i in 0 1; do
  name=${names[i]}
  user=tydora-$name
  src=${roots[i]}
  static=${roots[i+2]}
  dst=$base/$name
  install -d -m 0700 "$dst"
  rsync -a --chown="$user:$user" "$src/" "$dst/"
  diff -qr "$src" "$dst"
  chmod 0700 "$dst"
  chmod 0600 "$dst/token"
  changed_static+=("$static")
  chown -R "$user:$user" "$static"
  conf=$(dropin "${units[i]}")
  mkdir -p "$(dirname "$conf")"
  sed -e "s/@NAME@/$name/g" -e "s|@STATIC@|$static|g" deploy/print-service.conf.in > "$conf"
  if [[ $name == demo ]]; then
    digest=$(node -e 'const s=require("fs").readFileSync("/root/blog/token","utf8").trim(); if(!s)process.exit(1);console.log(require("crypto").createHash("sha256").update(s).digest("hex"))')
    printf 'Environment=BLOG_ADMIN_TOKEN_SHA256=%s\n' "$digest" >> "$conf"
  fi
done
chmod 0711 "$base"
for i in 0 1; do
  user=tydora-${names[i]}
  dst=$base/${names[i]}
  runuser -u "$user" -- test -r "$dst/token"
  runuser -u "$user" -- test -w "$dst"
  runuser -u "$user" -- test -w "${roots[i+2]}"
  if runuser -u "$user" -- test -r "$base/${names[1-i]}/token"; then exit 1; fi
done
systemctl daemon-reload
for i in 0 1; do
  [[ $(systemctl show "${units[i]}" -p User --value) == "tydora-${names[i]}" ]]
done
# Once requests can reach the new roots, never silently revert to a stale copy.
trap - EXIT
systemctl start "${units[@]}"
verify_services
echo "MIGRATION DONE"
