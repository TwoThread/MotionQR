# Space

Space is a faster version of [Orbit](../ORBIT.md)'s Drift and Cloud codes. It
keeps the look, a folded surface of moving particles, and changes what the
motion carries and how it is read. Open `/space` to design, export and scan;
`/space#scan` opens the scanner and `/space#night` the dark version.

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

## Files

- `format.js`: ID to patterns and back. A pattern is 32 data bits, 2 bits for
  its number, 11 bits shared by all patterns of the ID and a 19-bit checksum
  that also repairs one wrong bit.
- `travel.js`, `field.js`, `art.js`: the motion, the geometry and the drawing.
- `pose.js`: finds the surface in a frame and isolates the light of its dots.
- `reader.js`: turns 64 light levels per frame into patterns and the ID.
- `camera.js`: feeds camera frames, zooming in on a small, distant code.
- `studio.js`, `index.html`, `space.css`: the page.
- `vault.js`: optional encrypted notes, unchanged from Orbit.

Tests: `node --test test/space.test.mjs` in `web/`.

## Limits

- Tested with simulated cameras and in a desktop browser. Not yet tested on
  physical phones.
- Like Orbit, a recording can be replayed and nothing expires. For single-use
  access, use Nova with its token server.
- A still photo cannot be read, because the data is in the motion.
