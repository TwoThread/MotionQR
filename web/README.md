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

## Personal codes

Open `/orbit` to design an animated personal code and scan it with the Orbit reader. See the [Orbit guide](ORBIT.md) for local storage, privacy and export details.

## Nova code

`/nova` shows the single-use token as a ring code around a slowly deforming
sphere of neon dots, and `/nova-scan` reads it with the phone camera (or from
a clip filmed with the phone).

Layout. A continuous finder ring with one 9° notch surrounds three data rings
of 32 arcs each. A lit arc is a 1 and a gap is a 0, so the bits are read from
brightness only; the cyan/violet colour flow and the sphere in the middle are
decoration. The notch tells the reader where arc 0 is, so the phone can be
held at any angle. The 96 bits are a 6-byte token (`/api/token?format=nova`:
16-bit expiry, 1 random byte, 24-bit HMAC over the full expiry) plus 6
Reed-Solomon bytes (fixes 3 bad bytes), whitened so the pattern never has long
empty runs. The geometry does not change over time, so one sharp frame is
enough to read the token, like a Spotify or App Clip code.

Reading. The reader blurs the luminance, keeps the widest bright island that
does not touch the edge of the view, fits an ellipse to its outline (handles
tilt and distance), finds the notch as the darkest stretch of the finder ring,
and samples every arc. Frames are also pooled, so a blurry frame still helps.

Liveness. The whole code turns slowly (0.35 rad/s). Before redeeming, the
reader tracks the notch for about half a second and checks that it turns at
the expected rate. A photo or screenshot of the code does not turn and is
refused ("still"). A live video relay cannot be stopped this way, but each
token works once and expires after 60 s.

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
