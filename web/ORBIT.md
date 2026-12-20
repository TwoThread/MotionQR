# Orbit Studio

Orbit is a personal animated code format for MotionQR. Open it in the browser that will hold your designs. The standard MotionQR scanner and ordinary QR readers use different formats.

## Run locally

With Node.js 20 or newer, open a terminal in the extracted web folder and run `PORT=4182 npm run dev` on macOS or Linux. Open [Orbit Studio](http://localhost:4182/orbit). No dependency install is required. To run the tests, use `npm test`.

## Design and scan

1. Set your initials, two colors, shape, movement and speed. Choose **Test scan** to check the moving preview.
2. Select **Save design** to keep it in this browser. Select it again after editing. Use **New code** for a fresh ID. To reopen an existing design, choose its initials and ID from the saved codes menu.
3. Optionally choose **Add private note** and use a unique passphrase. Adding a note also saves the current design.
4. Choose **Export video** and keep the tab visible for six seconds. The video contains the artwork and identifier. The note stays in this browser.
5. Choose **Scan → Open video** to read a clip. For camera scanning, play it on a second screen, choose **Start camera** and center all four targets in the frame for two seconds. If a note matches, enter the passphrase. Choose **Lock** when finished.

## How it works

Four corner targets locate the design. The reader samples four rings of 32 cells to reconstruct a random 128-bit ID from two alternating patterns. Checksums help reject mixed and damaged patterns. A still frame supplies only one pattern. The scanner processes frames locally and makes no token API requests.

## Limits

- Anyone with an Orbit reader can recognize a code, and recordings can be replayed. Changing a design keeps its ID, so older exports still match. This format is unsuitable for identity verification or single-use access.
- Design settings and IDs are visible in local storage. Optional notes are encrypted using Web Crypto AES-GCM with a passphrase-derived key. Anyone with a copy of the saved record and the passphrase can read that note.
- Return to the same browser profile, hostname and port. No cloud sync, backup or passphrase reset is provided. Clearing site data removes designs and notes. Keep a separate copy of important information.
- Camera access requires permission and localhost or HTTPS. Export format and playback support depend on the browser. Live camera performance still needs testing on physical devices.
