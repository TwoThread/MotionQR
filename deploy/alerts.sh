#!/bin/bash
# Turns alerts to a phone on: makes a secret ntfy topic, sends a first message
# and prints what to open. Run it again to see the address. "off" stops them.
set -euo pipefail
file=${DATA:-/var/lib/motionqr}/alerts.env
umask 077
set_url() { printf '# Where monitor.sh sends messages. Whoever knows an ntfy address can read them.\nALERT_URL=%s\n' "$1" >"$file"; }
if [ "${1:-}" = off ]; then set_url ""; echo "Alerts are off."; exit; fi
ALERT_URL=
[ ! -e "$file" ] || . "$file"
if [ -z "$ALERT_URL" ]; then
  ALERT_URL=https://ntfy.sh/motionqr-$(od -An -tx1 -N12 /dev/urandom | tr -d ' \n')
  set_url "$ALERT_URL"
fi
curl -fsS -m 20 -o /dev/null -H "Title: Motion QR" --data-raw "Alerts work." "$ALERT_URL" || { echo "Could not send to $ALERT_URL" >&2; exit 1; }
echo "Sent a first message. Follow this in the ntfy app, or open it in a browser: $ALERT_URL"
