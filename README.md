# motion-qr

A QR code that does not exist in any single video frame.

Pause the video and every frame is uniform random-dot noise. Press play and the
QR code appears. A bundled decoder recovers the payload from a video file, a
webcam or a live stream, and a small server can show **single-use codes that
change the moment they are scanned**.

| Still frame (t) | Still frame (t+1) | What the decoder sees in motion |
|:---:|:---:|:---:|
| ![frame 0](docs/frame_0.png) | ![frame 1](docs/frame_1.png) | ![mask](docs/mask.png) |

Playing (GitHub renders this GIF; look at it for a second):

![demo](docs/demo.gif)

## How the illusion works

The code is a *motion-defined form*, a variant of the random-dot
kinematogram used in vision science.

* Dots inside dark QR modules all move **up**.
* Dots everywhere else move **down**.
* Dot size, colour and density are identical inside and outside the code.

In a single frame there is nothing to see: the dots are uniformly
random. The shape lives only in *how dots move over time*. The visual system
groups elements that move together into one object. This is the Gestalt
principle of **common fate**, so while the video plays the modules separate
from the background as clearly as if they were printed in black.

Two implementation details keep still frames clean:

1. **Two full-frame layers instead of per-region dots.** A naive approach
   moves each dot by the region it is currently in. Dots then pile up or thin
   out where opposite motions meet, which leaks the code as a density
   pattern. motion-qr keeps two independent, uniformly distributed dot layers,
   one moving up and one moving down. Each frame shows the "up" dots whose
   centre lies inside the code and the "down" dots whose centre lies outside
   it. Because both layers have the same density, the composite is
   statistically one uniform field. Dots are picked whole, by their centre, so
   no half-dots outline module edges.
2. **Limited dot lifetime.** Each dot respawns at a random position after a
   short lifetime (20 frames by default, staggered so the whole field never
   resets at once). This breaks long trails that could hint at edges.

The test suite checks this directly. A still frame fails QR decoding even
after heavy blurring and thresholding, and dot coverage inside and outside
the code matches within 5% in every frame.

## Install

```bash
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

`pyzbar` is an optional fallback decoder and needs the native zbar library
(`apt install libzbar0` or `brew install zbar`). Everything works without it.
Use `opencv-python`, not `opencv-python-headless`, if you want the webcam
preview window.

## Usage

### Encode a video

```bash
python encode.py "https://ex.co/hi" out/hello.mp4
python encode.py "hello" out/hello.mp4 --duration 10 --fps 60 --width 1080 --height 1080 \
    --density 0.15 --dot-size 5 --speed 3 --lifetime 20 --seed 1
```

The output is H.264 MP4 (yuv420p), 720x720, 30 fps and 6 s by default. Every
parameter is listed in `python encode.py --help`. The encoder writes to a
temporary file first, so a rejected payload or a write exception leaves an
existing video intact.

Payloads are encoded at error-correction level **H** and capped at QR
**version 3** by default (`--max-version`). That keeps the modules large,
which matters both for the eye and for optical flow. At level H, version 3
holds 24 bytes, so use a short link.

### Decode a video

```bash
python decode.py out/hello.mp4                     # prints the payload
python decode.py out/hello.mp4 -n 48 --start 30 --mask-out debug/mask.png
```

The decoder reads N consecutive frames (24 by default) and runs these steps:

1. Compute dense optical flow (`cv2.calcOpticalFlowFarneback`) between each
   pair of frames, keeping the vertical component.
2. Sum the flow over all pairs, so random noise cancels out and the
   consistent up and down motion builds up.
3. Blur, mark pixels with confident upward motion as dark, then apply a
   morphological open and close.
4. Decode with `cv2.QRCodeDetector`, falling back to pyzbar.
5. If that fails, locate the code, average the flow over each module of the
   QR grid, and redraw the fixed finder, timing and alignment patterns (they
   carry no data). Then decode again and let Reed–Solomon level H fix the
   rest. This step makes filmed screens readable.

`--start` is a zero-based frame number. The decoder skips earlier frames
without keeping them in memory. It saves the reconstructed mask to
`<video>_mask.png` by default, even if it finds no code. The exit code is
0 on success, 1 when no code is found, and 2 for invalid arguments or file
errors, including a failed mask save.

### Decode from a webcam

```bash
python decode.py 0               # webcam index 0, shows camera + live mask
python decode.py 0 --no-window --timeout 30
```

Point the camera at a screen playing the video and fill most of the camera
view with the code. The window shows the camera image next to the live mask
and closes as soon as a payload is decoded. Press `q` to quit early.

### Single-use codes that change when scanned

```bash
python serve.py --port 8000 --ttl 60
# open http://127.0.0.1:8000/ full screen on the display
python decode.py 0 --redeem-url http://127.0.0.1:8000/redeem --continuous
```

`serve.py` renders the motion code live (an MJPEG stream in a full-screen page,
so any browser can be the display). Each code carries a random 96-bit token
(`MQ:` plus 16 characters, so it still fits QR version 3 at level H).

* `POST /redeem` with `{"payload": "MQ:..."}` (or `{"token": "..."}`) accepts
  a token **exactly once**. The code on screen switches to a new token
  immediately. The dots keep moving without a jump, and only the up-moving
  region changes.
* Replaying a used token returns `409 {"status": "already_used"}`. A token
  that rotated away unused returns `expired`, and a forged one returns
  `unknown`.
* `--ttl` rotates codes that nobody scans, so a recording of the screen goes
  stale. Pass `--ttl 0` to rotate only on scan.
* `GET /health` returns counters and never exposes the active token.

`decode.py` also accepts a stream URL, which is handy for testing without a
camera:

```bash
python decode.py http://127.0.0.1:8000/stream.mjpg --no-window \
    --redeem-url http://127.0.0.1:8000/redeem --continuous
```

The server binds to `127.0.0.1` by default. Use `--host 0.0.0.0` for other
devices on your LAN. It has no authentication or TLS, so put it behind a
reverse proxy before exposing it publicly.

## Regenerating the README images

```bash
python scripts/make_readme_assets.py --out docs
```

## Tests

```bash
pytest
```

* **Round trip:** encode a known payload, decode the file (library and CLI),
  and check the video format.
* **Still frames hide the code:** a single frame is rejected, plain and
  blurred and thresholded still frames don't decode, a repeated "paused"
  frame decodes nothing, and there is no density leak.
* **Single-use tokens:** the token is redeemed once, replay is rejected, the
  TTL expires it, and a full server → frames → decoder → redeem → new code
  loop runs.

## Project layout

```
motion_qr/
  qr.py        payload -> QR matrix (level H, v1-3) -> pixel mask
  dots.py      DotLayer (velocity, wrap, lifetime) and frame compositing
  encoder.py   EncoderConfig, MotionField, video generation
  video_io.py  H.264 writer (imageio-ffmpeg), frame readers
  flow.py      Farneback vertical flow + accumulation
  decoder.py   mask cleanup, QR decoding, grid-resampling fallback
  grid.py      module-grid resampling and function-pattern repair
  live.py      webcam / stream decoding loop
  tokens.py    single-use rotating tokens
  server.py    live display + redeem HTTP server
  client.py    redeem client
encode.py  decode.py  serve.py     command-line tools
scripts/make_readme_assets.py
tests/
```

## Limitations

* A **long exposure** (averaging many frames) shows faint streaks that end at
  horizontal module edges. That is motion information leaking into time, not
  into a single frame. Shorter `--lifetime` values reduce it.
* Video compression and camera noise weaken the motion signal. Keep the CRF
  low (the default is 16), keep the modules large, and fill the camera view
  with the code.
* Decoding relies on the up/down convention. A video played upside down
  decodes as the inverted code, which standard QR readers do not accept.
