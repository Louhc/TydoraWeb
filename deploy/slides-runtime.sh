#!/bin/bash
# Sourced by the migration and normal deployment, from /opt/TydoraWeb.
preflight_print() {
  unset TYDORA_SLIDES_BROWSER
  if ! node --input-type=module -e '
    import { chromePath } from "./server/slides/browser.mjs";
    import { accessSync, constants } from "node:fs";
    accessSync(chromePath(), constants.X_OK);
  '; then
    npm run slides:browser:install
  fi
  local name user
  for name in prod demo; do
    user=tydora-$name
    echo "== print preflight $user"
    systemd-run --quiet --wait --pipe --collect --uid="$user" --gid="$user" \
      --working-directory=/opt/TydoraWeb -p "RuntimeDirectory=$user-check" \
      -p RuntimeDirectoryMode=0700 --setenv="HOME=/run/$user-check" --setenv="TMPDIR=/run/$user-check" \
      /usr/local/bin/node deploy/check-slides-print.mjs
  done
}

install_shared_printer() {
  if ! id -u tydora-print >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /run/tydora-print/private --shell /usr/sbin/nologin tydora-print
  fi
  install -m 0644 deploy/tydora-print.service /etc/systemd/system/tydora-print.service
  local unit attempt
  for unit in tydora-blog.service tydora-blog-demo.service; do
    install -d "/etc/systemd/system/$unit.d"
    printf '%s\n' '[Unit]' 'Wants=tydora-print.service' 'After=tydora-print.service' '[Service]' 'SupplementaryGroups=tydora-print' \
      'Environment=TYDORA_PRINT_SOCKET=/run/tydora-print/worker.sock' \
      > "/etc/systemd/system/$unit.d/90-shared-printer.conf"
  done
  systemctl daemon-reload
  systemctl enable tydora-print.service
  systemctl restart tydora-print.service
  for attempt in {1..40}; do
    if [[ -S /run/tydora-print/worker.sock && $(stat -c %a /run/tydora-print/worker.sock) == 660 ]]; then
      systemctl is-active --quiet tydora-print.service
      runuser -u tydora-print -- /usr/local/bin/node deploy/check-slides-print.mjs --shared
      return
    fi
    sleep 1
  done
  echo "Shared printer failed to start" >&2
  return 1
}

verify_services() {
  local name unit port user url code ready
  for name in prod demo; do
    unit=tydora-blog.service port=3082
    if [[ $name == demo ]]; then unit=tydora-blog-demo.service port=3083; fi
    user=tydora-$name
    ready=no
    for attempt in {1..30}; do
      if curl -fsS --max-time 2 "http://127.0.0.1:$port/api/version" >/dev/null; then ready=yes; break; fi
      sleep 1
    done
    [[ $ready == yes ]]
    systemctl is-active --quiet "$unit"
    [[ $(ps -o euser:32= -p "$(systemctl show -p MainPID --value "$unit")" | xargs) == "$user" ]]
    runuser -u "$user" -- /usr/local/bin/node deploy/verify-instance.mjs "$name"
  done
  for url in / /edit/ /demo/ /demo/edit/; do
    code=$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "http://127.0.0.1:3081$url")
    printf "%-14s -> %s\n" "$url" "$code"
    [[ $code == 200 ]]
  done
  for name in prod demo; do
    url=/api/auth/status
    if [[ $name == demo ]]; then url=/demo/api/auth/status; fi
    curl -fsS --max-time 10 "http://127.0.0.1:3081$url" | node -e '
      const auth = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      if (auth.authRequired !== (process.argv[1] === "prod")) process.exit(1);
      console.log(process.argv[1], "authRequired", auth.authRequired);
    ' "$name"
  done
}
