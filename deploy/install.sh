#!/bin/bash
# Installs or updates the dashboard on a server that has Docker, without
# touching anything else on it. Run it again after `git pull` to update.
#   /opt/motionqr/deploy/install.sh access.example.com
set -euo pipefail
cd "$(dirname "$0")"
data=/var/lib/motionqr
domain=${1:-$(sed -n 's/^DOMAIN=//p' .env 2>/dev/null || true)}
[[ $domain =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || { echo "Usage: install.sh <domain>" >&2; exit 1; }
if [ ! -e .env ] && [ -n "$(ss -Hltn '( sport = :80 or sport = :443 )')" ]; then
  echo "Another program already uses port 80 or 443. Nothing was changed." >&2
  exit 1
fi

install -d -m 755 "$data"
install -d -m 700 "$data/caddy"
install -d -m 700 -o 10417 -g 10417 "$data/redis" "$data/redis/backups"
install -d -m 750 -o 10417 -g 10417 "$data/run"
if [ ! -e "$data/app.env" ]; then
  (umask 077; echo "ADMIN_SECRET=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')" >"$data/app.env")
fi
printf 'DOMAIN=%s\nDATA=%s\n' "$domain" "$data" >.env
install -m 755 backup.sh /etc/cron.daily/motionqr-backup

docker compose up -d --remove-orphans
docker compose restart app caddy # they read the new files only when they start
echo "Running: https://$domain/admin"
