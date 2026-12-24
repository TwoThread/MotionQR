#!/bin/bash
# Every night a copy of the database, checked and kept for 14 days on this
# server. When /var/lib/motionqr/backup.env names a bucket, an encrypted copy
# goes there too, with app.env, so that it is enough to start again elsewhere.
# The bucket decides how long to keep those. deploy/restore.sh brings one back.
set -euo pipefail
data=${DATA:-/var/lib/motionqr}
redis() { docker exec motionqr-redis-1 "$@"; }
store() { redis redis-cli -s /run/store/redis.sock "$@"; }

store --rdb /data/backups/new.rdb >/dev/null
redis redis-check-rdb /data/backups/new.rdb >/dev/null # a damaged file must not replace anything
file=$(date +%F).rdb
mv "$data/redis/backups/new.rdb" "$data/redis/backups/$file"
find "$data/redis/backups" -name '*.rdb' -mtime +14 -delete
store SET mqa:backup:here "$(date +%s)000" >/dev/null

[ -e "$data/backup.env" ] || exit 0
. "$data/backup.env"
[ -n "${S3_URL:-}" ] || exit 0
store SET mqa:backup:away 0 NX >/dev/null # from now on a missing copy is noticed
work=$(mktemp -d)
trap 'gpgconf --homedir "$work" --kill all; rm -rf "$work"' EXIT
tar -c -C "$data/redis/backups" "$file" -C "$data" app.env |
  gpg --batch --quiet --pinentry-mode loopback --homedir "$work" --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 --passphrase-fd 3 -o "$work/copy" 3<<<"$BACKUP_PASSWORD"
S3_URL=$S3_URL S3_REGION=${S3_REGION:-auto} S3_KEY=$S3_KEY S3_SECRET=$S3_SECRET python3 -I "$data/monitor/upload.py" "$work/copy" "motionqr-${file%.rdb}.tar.gpg"
store SET mqa:backup:away "$(date +%s)000" >/dev/null
