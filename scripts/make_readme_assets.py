#!/usr/bin/env python3
"""Generate the images used in README.md.

Writes, into the output directory (default: docs/):
    frame_0.png, frame_1.png, frame_2.png  three consecutive still frames
    mask.png                                mask reconstructed by the decoder
    demo.gif                                small animated preview of the effect

Usage:
    python scripts/make_readme_assets.py --payload "https://ex.co/hi" --out docs
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

# Allow running as `python scripts/make_readme_assets.py` from the repo root.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from motion_qr.decoder import decode_frames  # noqa: E402
from motion_qr.encoder import EncoderConfig, generate_frames  # noqa: E402


def save_gif(frames: list[np.ndarray], path: Path, fps: float) -> None:
    """Save grayscale frames as a looping GIF."""
    images = [Image.fromarray(f).convert("P") for f in frames]
    images[0].save(
        path, save_all=True, append_images=images[1:], duration=round(1000 / fps), loop=0
    )


def main(argv: list[str] | None = None) -> int:
    """Entry point. Returns a process exit code."""
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--payload", default="https://ex.co/hi", help="text to encode")
    p.add_argument("--out", default="docs", help="output directory")
    p.add_argument("--seed", type=int, default=42, help="random seed")
    p.add_argument("--frames", type=int, default=24, help="frames used for decoding")
    args = p.parse_args(argv)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    config = EncoderConfig(duration=2.0, seed=args.seed)
    frames = list(generate_frames(args.payload, config))
    for i in range(3):
        cv2.imwrite(str(out / f"frame_{i}.png"), frames[i])

    result = decode_frames(frames[: args.frames])
    cv2.imwrite(str(out / "mask.png"), result.mask)
    print(f"decoded payload: {result.payload!r}")

    # Smaller, shorter clip for the README so the GIF stays a few MB.
    gif_config = EncoderConfig(width=320, height=320, dot_size=3, speed=2.0, duration=1.5,
                               fps=20, seed=args.seed)
    save_gif(list(generate_frames(args.payload, gif_config)), out / "demo.gif", gif_config.fps)
    print(f"assets written to {out}/")
    return 0 if result.payload == args.payload else 1


if __name__ == "__main__":
    sys.exit(main())
