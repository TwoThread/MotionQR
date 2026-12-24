#!/bin/bash
# Every five minutes: is the site up, is the disk filling, and did anything
# happen that someone should hear about? Tells ALERT_URL in
# /var/lib/motionqr/alerts.env when something breaks, once a day while it stays
# broken, and when it is well again. Without an ALERT_URL it only writes to the
# system log. Messages leave the server, so they hold no names and no addresses.
set -uo pipefail
data=${DATA:-/var/lib/motionqr}
state=$data/monitor
exec 9>"$state/lock"
flock -n 9 || exit 0
ALERT_URL=
[ -e "$data/alerts.env" ] && . "$data/alerts.env"

tell() { # title, text
  logger -t motionqr "$1: $2" 2>/dev/null
  [ -n "$ALERT_URL" ] || return 0
  # on standard input, so that the address does not show in the list of processes
  printf 'url = "%s"\n' "$ALERT_URL" | curl -fsS -m 20 -o /dev/null -K - -H "Title: $1" --data-raw "$2"
}
store() { docker exec motionqr-redis-1 redis-cli -s /run/store/redis.sock "$@"; }

# What is wrong now, one word each
answer=$(curl -sS -m 15 --unix-socket "$data/run/app.sock" http://localhost/api/health 2>/dev/null)
case $answer in
  *'"failing":['*) wrong=$(sed 's/.*"failing":\[\([^]]*\)\].*/\1/; s/[",]/ /g' <<<"$answer") ;;
  *) wrong=site ;;
esac
used=$(df --output=pcent "$data" | tail -1 | tr -dc 0-9)
[ "${used:-0}" -lt 92 ] || wrong="$wrong disk"
wrong=$(xargs -n1 <<<"$wrong" | sort -u | xargs)

# A single slow answer is not news: it must be wrong twice in a row
before=$(cat "$state/seen" 2>/dev/null)
echo "$wrong" >"$state/seen"
told=$(cat "$state/told" 2>/dev/null)
if [ "$wrong" = "$before" ]; then
  if [ -n "$wrong" ]; then
    if [ "$wrong" != "$told" ] || [ -n "$(find "$state/told" -mmin +1440)" ]; then
      text=
      for word in $wrong; do
        case $word in
          site) text+="The dashboard does not answer. " ;;
          database) text+="The database does not answer, so no door works. " ;;
          storage) text+="The store is almost full. Doors stop when it is. " ;;
          backup) text+="There was no backup for a day and a half. " ;;
          backup_copy) text+="The backup copy outside the server is a day and a half old. " ;;
          disk) text+="The server's disk is $used% full. " ;;
          *) text+="Problem: $word. " ;;
        esac
      done
      tell "Motion QR needs attention" "$text" && echo "$wrong" >"$state/told"
    fi
  elif [ -n "$told" ]; then
    tell "Motion QR is well again" "Everything works." && : >"$state/told"
  fi
fi

# Security events, oldest first. They leave the outbox only once they were sent.
if [ -n "$ALERT_URL" ] && [[ " $wrong " != *" database "* ]]; then
  mapfile -t events < <(store --raw LRANGE mqa:outbox 0 9 2>/dev/null)
  if [ "${#events[@]}" -gt 0 ] && [ -n "${events[0]}" ]; then
    text=$(printf '%s\n' "${events[@]}")
    tell "Motion QR security" "$text" && store LTRIM mqa:outbox "${#events[@]}" -1 >/dev/null
  fi
fi
exit 0
