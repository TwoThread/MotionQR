# Dashboard

`/admin` manages entry with moving, single-use codes:

- **Screens**: the displays by the doors, grouped by site.
- **Designs**: colours, movement and words of the codes. A design that a
  scanner cannot read is refused, and Test scan runs the real reader on it.
- **People**: added by hand, from a CSV file or through the API. Each gets a
  pass that is tied to one phone.
- **Access rules**: who, where and when. Without a rule, a door stays closed.
- **Activity**: every scan, and an audit log of every change.
- **Team**: dashboard accounts with a role each.
- **API** keys for other servers.

## Try it

```sh
cd web
npm run demo   # sample data in memory; prints the sign-in
npm run dev    # empty; prints the first password when you open /admin
```

## Put it on a server

The server needs Docker, git and free ports 80 and 443. It may run other
things: the dashboard has its own containers, and its data is in
`/var/lib/motionqr`.

```sh
git clone -b main https://github.com/twothread/motionqr /opt/motionqr
/opt/motionqr/deploy/install.sh access.example.com
docker logs motionqr-app-1   # the first password, after /admin was opened once
```

The domain must be proxied by Cloudflare (orange cloud): Caddy refuses
everyone else, and visitors without IPv6 reach a server that has only IPv6.
Set Cloudflare's SSL/TLS mode to Full or Full (strict), never Flexible.

Sign in as `admin` with the password from the log. You must choose a new one,
and then set up two-step verification. Then add a screen, a person and a rule.
Connect a display with the link of its screen, and a phone with the link of
its person.

- **Update**: `git pull` in `/opt/motionqr`, then `deploy/install.sh`. About
  once a month run `deploy/install.sh --images` instead, for the security
  fixes of Redis, Node and Caddy.
- **Backups**: a checked copy every night in `/var/lib/motionqr/redis/backups`,
  kept for 14 days. That helps after a mistake, not after losing the server.
  Fill in `/var/lib/motionqr/backup.env` with a bucket of any S3 storage, and
  an encrypted copy goes there too, with `app.env`. Keep the
  `BACKUP_PASSWORD` from that file somewhere else: nothing opens the copies
  without it. Use a key that can only write, and let the bucket delete old files.
- **Restore**: `deploy/restore.sh <file.rdb>`. It keeps the data it replaces.
- **Alerts**: `deploy/alerts.sh` makes a secret [ntfy](https://ntfy.sh) address
  to follow on a phone, or put another one in `/var/lib/motionqr/alerts.env`.
  `deploy/monitor.sh` then tells it within ten minutes when the site or the database is down, the
  store or the disk is filling, or a backup is late, and within five about a
  sign-in from a new browser, a flood of failed ones, a new API key, a changed
  role, a lockdown and the like. Messages hold no names and no addresses.
- **Uptime**: a server cannot report that it is gone. Set the repository
  variable `HEALTH_URL` to `https://<domain>/api/health`, and a GitHub workflow
  looks every half hour and has GitHub email you when it fails.
- **Locked out**: this prints a link to choose a new password.
  `docker exec motionqr-app-1 node scripts/admin-reset.mjs admin https://access.example.com`

On Vercel it needs an Upstash Redis (eviction off) and nothing else. The first
password is then in the function's log.

## A scan

1. `/door` asks the server for a code: 64 random bits. It is replaced after
   20 seconds, or the time set for all screens in Settings or for one screen
   (10 to 300), and the server accepts it for 3 seconds more.
   The store remembers which screen it was made for.
2. `/pass` reads the moving code and signs it with a key that cannot be
   exported from that phone's browser.
3. The server checks the signature, takes the code out of the store (this
   succeeds once), applies the rules and writes the entry down.
4. `/door` learns the answer, shows it beside the code and gets the next code.
   The same dots carry on with it, so the change is not visible.

An electric lock must act on the server's answer, never on what a phone shows.

## The look

Everything is drawn with the dots of the codes. `admin/js/dots.js` holds one
set of dots that settles from each picture into the next: the sign at the door
that becomes a check, the ring around the phone's camera, the empty lists.
`day.js` draws a day as a clock of dots and `week.js` the hours of a rule.
Large numbers use Doto, a typeface made of dots. Colours are in `base.css`.

## Roles

| | Viewer | Operator | Admin | Owner |
|---|---|---|---|---|
| See screens, people, rules, activity | yes | yes | yes | yes |
| Edit people, start and lift a lockdown | | yes | yes | yes |
| Edit screens, designs, groups, rules; audit log | | | yes | yes |
| Manage operators and viewers | | | yes | yes |
| Manage admins and owners, API keys, settings | | | | yes |

## External API

Send `Authorization: Bearer mqk_...` with a key from the API page. Keys have
scopes and an end date, and belong on a server: there are no CORS headers, so
web pages of other sites cannot use them. Answers are JSON; an error is
`{"error": {"code": "...", "field": "..."}}`. The limit is 1200 calls a minute
per key.

| Call | Scope | |
|---|---|---|
| `POST /api/v1/codes` | `codes.create` | Body: optional `screenId`, `reference` (up to 200 characters), `ttl` (5 to 300 seconds, default 20). Returns `code`, `payload`, `expiresAt` |
| `GET /api/v1/codes?code=` | `codes.create` | `state` is `waiting`, `used` or `gone` (expired or never made) |
| `POST /api/v1/verify` | `codes.verify` | Body: `code`, and `personId` or `ref` to ask whether that person may enter. Uses the code up. Returns `ok`, `reason`, `screen`, `reference` |
| `GET /api/v1/people` | `people.read` | All people, or the one with `?ref=` |
| `POST /api/v1/people` | `people.write` | Adds a person or updates the one with this `ref` |
| `GET /api/v1/screens` | `screens.read` | Screens and whether they are online |
| `GET /api/v1/entries` | `entries.read` | Newest first, 100 at a time; pass `next` as `?before=` |

`verify` trusts your server to know who is scanning. Without a person it only
says whether the code is genuine, and a door's screen shows "Not allowed".

To show a code you made: `draw(context, patterns(code), design, seconds)` from
`/space/art.js` and `/space/format.js`.

A key can be limited to the addresses of your server when it is made.

## What is protected

- Passwords are hashed with scrypt (64 MB). Two-step codes work once. New
  organisations require two-step verification.
- Passkeys (Settings) sign in without a password and cannot be used on a copy
  of the site. They come on top of an authenticator app, not instead of it.
- Guessing is counted per network, per account and per known browser, so an
  attack on an account does not lock its owner out of a browser they used before.
- Links work once, end when a newer one is made, and give no more than whoever
  made them could give at that moment.
- Sessions live in an HttpOnly, SameSite=Strict cookie, end after 30 idle
  minutes or 12 hours, and at once after a role change or suspension. The
  store has only hashes of sessions, links, API keys and recovery codes.
- Every call is checked on the server for role, origin and input. Changes to
  accounts and keys ask for the password again after ten minutes, changes to who
  may enter after an hour. Sign-in, links and scans are rate limited.
- The part that faces the internet, Caddy, cannot reach the database, and the
  app has no network. Only the files the dashboard needs are served.
- The pages run under a strict Content Security Policy with Trusted Types and
  load nothing from other sites.

What is not:

- Someone who relays live video of a screen to the person holding the pass can
  open that door while the code lasts. Shorter times leave less room for it.
- Whoever holds an unlocked phone with a pass can use it.
- An operator can put anyone in a group, and so give access to every door that
  the rules open for that group. The audit log shows it.
- Whoever controls the server, or the store's credentials, can change everything.

## Limits

- One organisation per deployment, up to 10,000 people and 10,000 screens.
  Lists are read whole, so expect slower pages near those numbers.
- On our own server a display's question whether its code was used is answered
  the moment that happens. On Vercel it asks every second: with a paid Redis
  such as Upstash that is about 500,000 commands a day for each open display.
- The optical reading of custom colours is tested with simulated cameras only.

## Files

`api/admin.js` serves the dashboard, `api/access.js` doors and phones, and
`api/v1/` other servers. In `api/_admin/`: `ops.js` (what the dashboard can
do), `auth.js` (accounts), `policy.js` (the entry decision), `codes.js`,
`data.js` (records and logs; the only file to change for another database),
`redis.js` and `socket.js`. Tests: `node --test`, in `test/` the files `admin`,
`security`, `passkeys` and `server`.
