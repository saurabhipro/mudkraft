#!/usr/bin/env bash
# Downloads DB-IP's free IP-to-city and IP-to-provider databases (CC BY 4.0, https://db-ip.com)
# for src/server/geoip.ts. Run monthly as root (cron: /etc/cron.d/mudkraft-geoip); DB-IP
# publishes a new month in its first days, so the previous month is the fallback. The site
# notices the new files by itself; nothing to restart.
set -euo pipefail
DIR="${GEOIP_DIR:-/var/lib/mudkraft/geoip}"
mkdir -p "$DIR"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
for kind in city asn; do
  got=""
  for month in "$(date -u +%Y-%m)" "$(date -u -d "$(date -u +%Y-%m-01) -1 month" +%Y-%m)"; do
    if curl -sfL --max-time 600 -o "$tmp/$kind.gz" "https://download.db-ip.com/free/dbip-$kind-lite-$month.mmdb.gz"; then
      got="$month"
      break
    fi
  done
  [ -n "$got" ] || { echo "geoip: could not download $kind" >&2; exit 1; }
  gunzip -f "$tmp/$kind.gz"
  # Never swap in a truncated file.
  [ "$(stat -c %s "$tmp/$kind")" -gt 1000000 ] || { echo "geoip: $kind file too small" >&2; exit 1; }
  chmod 644 "$tmp/$kind"
  mv -f "$tmp/$kind" "$DIR/dbip-$kind-lite.mmdb"
  echo "geoip: $kind $got"
done
