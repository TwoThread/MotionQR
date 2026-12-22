# Orbit Studio

Orbit is a personal animated code format for MotionQR. Open it in the browser that will hold your designs. The standard MotionQR scanner and ordinary QR readers use different formats.

## Run locally

With Node.js 20 or newer, open a terminal in the extracted web folder and run `PORT=4182 npm run dev` on macOS or Linux. Open [Orbit Studio](http://localhost:4182/orbit). No dependency install is required. To run the tests, use `npm test`.

## Choose a mode

- **Personal** opens the original blue-on-white Orbit Cloud by default. It carries a reusable ID. Opening a saved design restores its original style.
- **Verify** at `/orbit#verify` draws the same Cloud with a single-use Nova token. The display checks its status, counts successful scans and replaces the code after use or expiry. Tokens last up to 60 seconds from issuance, including any time prefetched.
- **Scan** at `/orbit#scan` recognizes both modes and the original round Nova codes from `/nova`. The old `/nova-scan` link opens this scanner too. Use the phone camera to open the link from the small QR, then use the web scanner on the animated code.

Each camera frame uses the display clock even if the browser's video timestamps stop advancing. The readers keep separate crops and motion history. A personal ID stays in the browser. For verification, the 16-byte payload is the ASCII prefix `MQ:NOV1:` followed by the eight-character Nova token. The scanner redeems only the token after reconstructing the complete payload. The original Nova format still requires a rotation check. Both camera scans and video imports can redeem tokens.

The demo API needs shared Redis storage to enforce single use across server instances. With in-memory storage the display and scanner may reach different instances. Scanning proves that the server accepted a token, not who presented it. A recording of an unused token can be replayed before expiry.

## Design and scan

1. Keep Cloud or choose Mesh for a flowing particle code. Its cyan and violet colors carry data. For motion-only scanning choose **Drift**. Set the motion style and speed. Capsule, Dot and Diamond offer initials and custom colors. Choose **Test scan** to check the moving preview.
2. Select **Save design** to keep it in this browser. Select it again after editing. Use **New code** for a fresh ID. To reopen an existing design, choose its initials and ID from the saved codes menu.
3. Optionally choose **Add private note** and use a unique passphrase. Adding a note also saves the current design.
4. Choose **Export video** and keep the tab visible for six seconds. The video contains the artwork and identifier. The note stays in this browser.
5. Choose **Scan → Open video** to read a clip. For camera scanning, play it on a second screen, choose **Start camera** and keep the whole animation in view. The guide follows Drift, Cloud and Nova automatically. Center other styles in the square. Hold steady for about a second after the camera focuses. If a note matches, enter the passphrase. Choose **Lock** when finished.

## How it works

Mesh draws a single animated surface of particles. Their colors encode the ID directly. The scanner measures color across the folds, estimates the position and orientation of the pattern and checks the recovered data. Mesh uses a fixed palette. Avoid filters, grayscale conversion, heavy compression and glare. Use the original exported video for best results.

Drift uses a folded 3D mesh with fine dots and capped highlights. The ID controls the surface motion and the paths, sizes and shading of the dots. The speed slider controls the larger folds independently of the data. The scanner finds the silhouette across the camera view and estimates its center, angle, size and tilt on each frame. For small targets on higher-resolution cameras it samples a tighter region from the original video while keeping the full preview visible. It compares motion and changes in dot coverage in 64 regions across grayscale images about 72 ms apart. The reader estimates exposure changes across the frame and retains the crop through brief focus interruptions. A single frame cannot identify the code. Use at least 20 distinct frames per second and keep the whole surface visible. If bright dots bleed into each other, turn down the display brightness. If the dots disappear, move closer.

Drift transmits eight patterns per second through a sequence of six distinct patterns. Four carry the 128-bit ID and two carry parity. Any four different patterns can reconstruct the ID, even across the turnaround when all directions reverse. The reader checks each pattern and the reconstructed ID. The reader also accepts the previous rounded surface and earlier horizontal-motion recordings. To use the new timing with an existing ID, open it in the designer, choose Drift and export a new clip. Use the updated scanner to read these clips.

Capsule, Dot and Diamond use four independently moving rings. Their patterns change together. Each ring carries part of the ID and indicates its own rotation. The reader uses the two continuous rims to estimate perspective.

For Mesh and the ring styles, each of the eight patterns holds 16 bits of the 128-bit ID. Each pattern lasts 100 ms, so the sequence repeats every 0.8 seconds, independent of the animation speed slider. The camera requests 30 fps and the reader uses each available video frame. It can start anywhere in the loop and fill gaps on the next pass. It discards samples older than four seconds and ignores duplicates. Low light, glare, motion and camera focus can increase scan time.

Earlier two-pattern videos with corner targets and fixed-ring circular clips still work in this reader. Use the updated reader for new circular exports. Personal scans process frames locally and make no token API requests.

## Personal code limits

- Anyone with an Orbit reader can recognize a code, and recordings can be replayed. Changing a design keeps its ID, so older exports still match. This format is unsuitable for identity verification or single-use access.
- Design settings and IDs are visible in local storage. Optional notes are encrypted using Web Crypto AES-GCM with a passphrase-derived key. Anyone with a copy of the saved record and the passphrase can read that note.
- Return to the same browser profile, hostname and port. No cloud sync, backup or passphrase reset is provided. Clearing site data removes designs and notes. Keep a separate copy of important information.
- Camera access requires permission and localhost or HTTPS. Export format and playback support depend on the browser. Live camera performance still needs testing on physical devices.

## Personal Cloud

Open /orbit#cloud or choose Cloud in the Shape controls. Select Test scan to decode the moving canvas. To read a recording, choose Scan and Open video. Use this updated scanner on both devices for a camera test over HTTPS.

Cloud carries the same 128-bit ID and six patterns as Drift. A repeatable scatter breaks up the mesh, and the inner particles swirl while the outer folds provide alignment. The scanner estimates the white level inside the detected field and converts the blue-on-white dots to positive grayscale contrast before comparing frames. It ignores straight edges around the display. Any four distinct valid patterns reconstruct the ID. A recording can still be replayed. This is a visual identifier for Orbit and does not pair Apple devices.
