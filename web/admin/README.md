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
npm run dev    # empty; prints the setup key
```

## Put it online

The API refuses to run on a deployment until all of these are set.

| Setting | What it is |
|---|---|
| Upstash Redis | the database; its Vercel integration sets `KV_REST_API_URL` and `KV_REST_API_TOKEN` |
| `ADMIN_SECRET` | 32 random characters or more. Encrypts the two-step secrets. If you change it, authenticator codes stop working until people sign in with a recovery code and set it up again |
| `ADMIN_SETUP_KEY` | 32 random characters or more. Needed once, to create the owner account |

Make each value with `openssl rand -base64 32`. Turn eviction off in Upstash:
this is the only copy of the people and rules. Turn on its daily backup too.

Then open `/admin`, create the owner, and add a screen, a person and a rule.
Connect a display with the link of its screen, and a phone with the link of
its person.

If the only owner loses both password and phone, run `npm run admin-reset`
with the store's settings (see `scripts/admin-reset.mjs`).

## A scan

1. `/door` asks the server for a code: 64 random bits, valid for 20 seconds.
   The store remembers which screen it was made for.
2. `/pass` reads the moving code and signs it with a key that cannot be
   exported from that phone's browser.
3. The server checks the signature, takes the code out of the store (this
   succeeds once), applies the rules and writes the entry down.
4. `/door` learns the answer, shows it and gets the next code.

An electric lock must act on the server's answer, never on what a phone shows.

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

## What is protected

- Passwords are hashed with scrypt (64 MB). Two-step codes work once. New
  organisations require two-step verification.
- Sessions live in an HttpOnly, SameSite=Strict cookie, end after 30 idle
  minutes or 12 hours, and at once after a role change or suspension. The
  store has only hashes of sessions, links, API keys and recovery codes.
- Every call is checked on the server for role, origin and input. Sensitive
  changes ask for the password again. Sign-in, links and scans are rate limited.
- The pages run under a strict Content Security Policy with Trusted Types and
  load nothing from other sites.

What is not:

- Someone who relays live video of a screen to the person holding the pass can
  open that door within the 20 seconds.
- Whoever holds an unlocked phone with a pass can use it.
- Whoever holds the store's credentials can change everything.

## Limits

- One organisation per deployment, up to 10,000 people and 10,000 screens.
  Lists are read whole, so expect slower pages near those numbers.
- A display asks every second whether its code was used, so each open display
  costs about 180,000 Redis commands a day. Look at Upstash's prices before
  connecting many.
- The optical reading of custom colours is tested with simulated cameras only.

## Files

`api/admin.js` serves the dashboard, `api/access.js` doors and phones, and
`api/v1/` other servers. In `api/_admin/`: `ops.js` (what the dashboard can
do), `auth.js` (accounts), `policy.js` (the entry decision), `codes.js`,
`data.js` (records and logs; the only file to change for another database) and
`redis.js`. Tests: `node --test test/admin.test.mjs`.
