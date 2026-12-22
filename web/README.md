# motion-qr web demo

A browser version of the motion-defined, single-use QR code, deployable to
Vercel as a static site plus one serverless function.

- `/` (display): renders the live code on a canvas. The code exists only in
  the motion. Particles inside the dark modules move up and the rest move down.
  The page fetches a single-use token, polls whether it was
  redeemed and swaps in a new one the moment it is (or after 60 s). It can
  freeze the motion, reveal the hidden mask, and scan itself from its own
  canvas as a self-test.
- `/scan` (scanner): opens the phone's rear camera, estimates per-pixel
  vertical motion by block matching between consecutive frames, accumulates
  it, and reads the resulting image with jsQR. A decoded token is redeemed
  against the API, which answers ok / already_used / expired / unknown.
- `/api/token`: issues, checks and redeems tokens (see `api/_tokens.js`).

## Dashboard

`/admin` manages the screens, the design of their codes, the people, who may
enter where and when, and shows every entry. `/door` is the display by a door
and `/pass` the pass on a phone. Other servers use the API under `/api/v1`.
See the [dashboard guide](admin/README.md) for the server settings it needs,
the API and what is protected. Try it with sample data: `npm run demo`.

## Orbit and Nova

Open `/orbit` for reusable personal codes or `/orbit#verify` for single-use codes in the same Orbit Cloud style. Use `/orbit#scan` for either type and for the original Nova cloud. See the [Orbit guide](ORBIT.md) for local storage, privacy and export details.

Open `/space` for a faster version of Orbit's particle codes. See the [Space guide](space/README.md), also for the server settings its signed, single-use codes need.

## Nova code

`/nova` shows the single-use token as a soft, slowly turning cloud of blue
particles (`?theme=dark` puts it on black), and `/nova-scan` opens the shared reader for
the phone camera (or from a clip filmed with the phone).

How it carries data. The cloud is split, invisibly, into 3 rings of 16, 32
and 48 cells. A cell that is a 1 gets about three times as many particles as
a cell that is a 0. Each cell keeps a fixed number of particles whose fades
take turns, so a cell's brightness stays steady while every particle moves,
fades out and is born again somewhere else in its cell. The 96 bits are a
6-byte token (`/api/token?format=nova`: 16-bit expiry, 1 random byte, 24-bit
HMAC over the full expiry) plus 6 Reed-Solomon bytes (fixes 3 bad bytes),
whitened so 1s and 0s mix. After a scan the display swaps to a token it
fetched in advance, and the old cloud fades into the new one in half a
second.

How it is read (`js/nova/reader.js`). The reader measures "blue-ness"
(blue minus the mean of red and green) after balancing on the screen's
white, finds the cloud as the largest such region that does not run off the
view, and takes its centre, size and tilt from the region's moments. It
samples the ink around each ring, follows how far the cloud has turned by
correlating with the running average, and averages the frames in the
cloud's own frame of reference. The cell grid is not marked, so it tries the
16 rotations the grid allows and lets Reed-Solomon pick the right one.

Liveness. The cloud turns at 0.4 rad/s. A token only counts after the reader
has watched the cloud turn at that rate for about a third of a second, so a photo
or a screenshot of the cloud is refused. A live video relay is not stopped
this way, but each token works once and expires after 60 s.

The shared reader shows timing, tracking and camera hints on the device.
It does not upload camera samples or send telemetry. On a successful
verification read it sends the token to `/api/token`. Orbit personal IDs,
saved designs and notes stay local.

## Motion styles

Use the thumbnail buttons on the display to change the effect. The selected
style travels with the URL, so you can bookmark a view such as `/?style=aurora`.
Changing styles keeps the current token and the pause state. With reduced
motion enabled on the device, press play to start scanning.

| Style | Effect |
| --- | --- |
| `classic` (default) | Original white squares on black |
| `aurora` | Blue and mint light curtains behind drifting orbs |
| `warp` | Violet star trails around a vanishing point |
| `ripple` | Gold sparks over expanding, undulating rings |
| `circuit` | Green pixels in independently paced columns |

The lighting in `js/styles.js` never reads the QR mask. The scanner uses the
same vertical motion signal for every style. To check a style without a phone,
enable the self-scan control (סריקה עצמית). This redeems real demo tokens
until you turn it off.

## Tokens

A token is 12 bytes (expiry + random + truncated HMAC) in 16 base64url
characters, so any serverless instance can verify it without shared state.
`MQ:` + token is 19 bytes and fits QR version 3 at error correction H.
Redeemed tokens are recorded in Upstash Redis when `KV_REST_API_URL` /
`KV_REST_API_TOKEN` (or the `UPSTASH_REDIS_REST_*` pair) are set, otherwise
in memory, which is fine for a demo on a single warm instance. The
signing key is `TOKEN_SECRET` when set, otherwise derived from Vercel's
project and deployment IDs so all instances of a deployment agree.

## Develop

```sh
cd web
npm run dev    # http://localhost:3000, same routes as on Vercel
npm test       # renders, "films" with a simulated camera and decodes
```

No build step and no runtime dependencies: jsQR and qrcode-generator (both
MIT) are vendored in `vendor/`.

## Deploy

Import the repository in Vercel with **Root Directory** `web` and framework
preset **Other**. Optional: add a Redis store from the Vercel marketplace
(Upstash) and a `TOKEN_SECRET` environment variable.
