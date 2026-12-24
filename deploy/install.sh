#!/bin/bash
# Installs or updates the dashboard on a server that has Docker, without
# touching anything else on it. Run it again after `git pull` to update.
#   /opt/motionqr/deploy/install.sh access.example.com
# With --images it also fetches newer versions of Redis, Node and Caddy. Do that
# about once a month: they bring security fixes, and do not update by themselves.
set -euo pipefail
cd "$(dirname "$0")"
data=/var/lib/motionqr
images=
if [ "${1:-}" = --images ]; then images=yes; shift; fi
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
install -d -m 700 -o 10417 -g 10417 "$data/store"
install -d -m 700 "$data/monitor"
if [ ! -e "$data/app.env" ]; then
  (umask 077; echo "ADMIN_SECRET=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')" >"$data/app.env")
fi
printf 'DOMAIN=%s\nDATA=%s\n' "$domain" "$data" >.env
if [ ! -e "$data/alerts.env" ]; then
  (umask 077; cat >"$data/alerts.env" <<'END'
# Where monitor.sh sends messages. For example https://ntfy.sh/ and a long
# random word, which is then also the topic to follow in the ntfy app.
ALERT_URL=
END
  )
fi
if [ ! -e "$data/backup.env" ]; then
  (umask 077; cat >"$data/backup.env" <<END
# Where backup.sh keeps an encrypted copy: a bucket of any S3 storage, as
# https://<endpoint>/<bucket>, and a key that may write to it.
S3_URL=
S3_REGION=auto
S3_KEY=
S3_SECRET=
# Opens the copies. Without it they are useless, so keep it somewhere else too.
BACKUP_PASSWORD=$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')
END
  )
fi

[ -z "$images" ] || docker compose pull --quiet
docker compose up -d --remove-orphans
docker compose restart app caddy # they read the new files only when they start

install -m 755 backup.sh /etc/cron.daily/motionqr-backup
install -m 755 monitor.sh "$data/monitor/monitor.sh"
install -m 644 upload.py "$data/monitor/upload.py"
printf '%s\n' 'PATH=/usr/sbin:/usr/bin:/sbin:/bin' "*/5 * * * * root $data/monitor/monitor.sh" >/etc/cron.d/motionqr-monitor
chmod 644 /etc/cron.d/motionqr-monitor
/etc/cron.daily/motionqr-backup || echo "The backup failed. Everything else runs." >&2
echo "Running: https://$domain/admin"
