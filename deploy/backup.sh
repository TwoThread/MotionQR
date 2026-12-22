#!/bin/sh
# Every night a copy of the database, kept for 14 days on this server. That
# helps after a mistake, not after losing the server: turn on Hetzner's
# backups, or copy /var/lib/motionqr elsewhere, for that.
set -eu
docker exec motionqr-redis-1 redis-cli -s /run/motionqr/redis.sock --rdb /data/backups/new.rdb >/dev/null
cd /var/lib/motionqr/redis/backups
mv new.rdb "$(date +%F).rdb"
find . -name '*.rdb' -mtime +14 -delete
