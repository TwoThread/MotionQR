# motion-qr web demo

A browser version of the motion-defined, single-use QR code, deployable to
Vercel as a static site plus one serverless function.

- `/` (display): renders the live code on a canvas. Every frame is random
  dots; the code exists only in the motion (figure dots move up, ground dots
  move down). The page fetches a single-use token, polls whether it was
  redeemed and swaps in a new one the moment it is (or after 60 s). It can
  freeze the motion, reveal the hidden mask, and scan itself from its own
  canvas as a self-test.
- `/scan` (scanner): opens the phone's rear camera, estimates per-pixel
  vertical motion by block matching between consecutive frames, accumulates
  it, and reads the resulting image with jsQR. A decoded token is redeemed
  against the API, which answers ok / already_used / expired / unknown.
- `/api/token`: issues, checks and redeems tokens (see `api/_tokens.js`).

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
