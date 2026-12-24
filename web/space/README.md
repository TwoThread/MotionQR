# Space

Space is a faster version of [Orbit](../ORBIT.md)'s Drift and Cloud codes. It
keeps the look, a folded surface of moving particles, and changes what the
motion carries and how it is read. Open `/space` to design, export and scan;
`/space#scan` opens the scanner, `/space#night` opens Night and
`/space#sphere` opens Sphere. `/space#seed` opens Seed.

## Seed

Cloud's outline and movement, with 1,900 larger dots set like the seeds of a
sunflower, each a golden angle after the last. Nothing folds over anything, so
light runs through the spirals and every dot counts for the reader. With a
simulated camera it reads as fast as Cloud. It has not been tried on a real
phone yet.

## Sphere

Choose **Sphere** under **Look** for a ball of neon dots. A broad crest
rolls around the ball while two smaller waves reshape it. Each new ID
randomizes the waves’ starting positions, spacing and speed.
The speed control changes the waves while the code keeps its usual rhythm.
Small changes in dot size and brightness carry each pattern. Both return
to their usual levels between patterns so the dots follow the wave lighting.
The Space scanner recognizes the outline automatically.

## Colors

In Design, choose the two dot gradient colors and a solid background with
the swatches or six-digit hex fields. The gradient follows the moving folds.
Each look keeps its own palette. Sphere starts with violet, pink and gold
lighting. Editing a dot color switches it to a two-color gradient. Reset
colors restores the selected look. Save design remembers all palettes in
this browser. Export video uses the current look.

For easier scanning, keep both ends of the gradient much lighter or much
darker than the background. The contrast warning is a guide. Try Test scan
and check the result on a phone before sharing it.

## What changed from Orbit

| | Orbit (Drift, Cloud) | Space |
|---|---|---|
| ID | 128 bits | 64 bits |
| Patterns needed | 4 of 6 | any 2 of 4 |
| Patterns per second | 8 | 8 |
| Reading a pattern | one pair of frames about 72 ms apart | a line fitted through every frame of the pattern |
| A pattern that failed | wait for the next lucky pair | added to its next repeat, so it gets clearer |
| Reflections, dim screens | one white level for the frame | background level estimated around every point |
| Seen from an angle | outline only | six leans of the surface are followed as well |
| Formats tried per frame | up to four | one |

The shorter ID is the main reason a scan is shorter. 64 random bits are plenty
to tell codes apart (a one in a million chance of any clash among 6 million
codes), but they are an identifier, not a secret.

Space and Orbit codes are different formats: each scanner reads only its own.

## Patterns to read

The scanner has a slider for how many different patterns must agree before a
code is accepted: 2 (default), 3 or 4. Two carry the whole ID, so there is no
1, and the display only has four. Each extra pattern adds about an eighth of a
second in a clear picture, and more in a poor one. It guards against
misreads; it does not make a code harder to copy.

## Secure codes

The Secure tab (`/space#secure`) shows codes signed by the server. The 64 bits
are 10 bits of expiry time, 14 random bits and a 40-bit HMAC-SHA256 signature.
A code lives 20 seconds, works once, and is replaced as soon as it is scanned.
The scanner sends the code to `/api/token` and calls it genuine only when the
server says so. Codes from the Design tab are not signed and are reported as
such.

Set these in the deployment's environment before protecting anything real.
Until all three are set, the page says it is in demo mode.

| Setting | Without it |
|---|---|
| `TOKEN_SECRET`: a long random string | the key is derived from deployment IDs, which are not real secrets |
| `SCREEN_KEY`: another random string, typed once on each display | anyone can ask the server for a genuine code and show it elsewhere |
| Upstash Redis | each server instance remembers used codes alone, so a code could be accepted twice |

What it stops: made-up codes, photos, and recordings replayed after the code
was used or expired. What it does not stop: someone relaying live video of the
screen to a scanner elsewhere within the 20 seconds. And the message on the
scanning phone is only for its owner. A door or a gate must act on the
server's answer, not on what a phone shows.

## Files

- `format.js`: ID to patterns and back. A pattern is 32 data bits, 2 bits for
  its number, 11 bits shared by all patterns of the ID and a 19-bit checksum
  that also repairs one wrong bit.
- `travel.js`, `field.js`, `art.js`, `sphere.js` handle motion, geometry and drawing.
- `pose.js`: finds the surface in a frame and isolates the light of its dots.
- `reader.js`: turns 64 light levels per frame into patterns and the ID.
- `camera.js`: zooms in on small codes and retries the outline using the
  brightest channel at each pixel when grayscale loses the dots. It reuses
  the last successful channel and reads each frame only once.
- `studio.js`, `index.html`, `space.css`: the page.
- `secure.js`: fetches signed codes for the display; `../api/_space.js` makes and checks them.
- `vault.js`: optional encrypted notes, unchanged from Orbit.

Tests: `node --test test/space.test.mjs test/space-secure.test.mjs` in `web/`.

## Limits

- The white Cloud look reads on one real phone. The black Night look failed on
  it; the fix for overexposed screens is tested only with simulated cameras.
- Sphere has been tested in the browser and with simulated cameras. Check
  it on the intended phone and display before sharing.
- Codes from the Design tab can be recorded and replayed, like Orbit codes.
  Only the Secure tab shows signed, single-use codes.
- A still photo cannot be read, because the data is in the motion.
