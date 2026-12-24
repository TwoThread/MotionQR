#!/bin/bash
# Brings back a backup: restore.sh <file.rdb>
# The data there now is not deleted. It moves to /var/lib/motionqr/redis/before-<time>.
#
# For a copy from the bucket, first:  gpg -d motionqr-<day>.tar.gpg | tar -x
# On a new server also put its app.env in /var/lib/motionqr, then install.sh.
set -euo pipefail
file=$(realpath -e "${1:?Usage: restore.sh <file.rdb>}")
cd "$(dirname "$(realpath "$0")")"
. ./.env
redis=$DATA/redis old=$DATA/redis/before-$(date +%Y%m%d-%H%M%S)
store() { docker compose exec -T redis redis-cli -s /run/store/redis.sock "$@"; }

read -rp "Replace the data of $DOMAIN with $(basename "$file")? Type yes: " sure
[ "$sure" = yes ] || exit 1
install -m 600 -o 10417 -g 10417 "$file" "$redis/restore.rdb"
docker compose run --rm --no-deps -T redis redis-check-rdb /data/restore.rdb

docker compose stop app redis
install -d -m 700 -o 10417 -g 10417 "$old"
for name in appendonlydir dump.rdb; do [ ! -e "$redis/$name" ] || mv "$redis/$name" "$old/"; done
mv "$redis/restore.rdb" "$redis/dump.rdb"
# Redis reads dump.rdb only while its append-only file is off. Read it that way
# once, and have it write that file, before the usual start.
docker compose run --rm --no-deps -T --entrypoint sh redis -c '
  set -e
  redis-server --port 0 --unixsocket /run/store/redis.sock --dir /data --appendonly no --save "" --daemonize yes
  ask() { redis-cli -s /run/store/redis.sock "$@"; }
  until [ "$(ask PING 2>/dev/null)" = PONG ]; do sleep 0.2; done
  ask CONFIG SET appendonly yes
  while ask INFO persistence | grep -Eq "aof_rewrite_(in_progress|scheduled):1"; do sleep 0.2; done
  ask INFO persistence | grep -q aof_last_bgrewrite_status:ok
  ask SHUTDOWN'
docker compose up -d
store DBSIZE
echo "Restored. The data from before is in $old."
