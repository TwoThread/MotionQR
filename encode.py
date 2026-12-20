#!/usr/bin/env python3
"""Command-line encoder: write a motion-defined QR video for a payload.

Example:
    python encode.py "https://ex.co/hi" out/hello.mp4 --duration 6 --fps 30
"""

from __future__ import annotations

import argparse
import sys

from motion_qr.encoder import EncoderConfig, encode
from motion_qr.qr import PayloadTooLargeError


def build_parser() -> argparse.ArgumentParser:
    """Create the argument parser for the encoder CLI."""
    defaults = EncoderConfig()
    p = argparse.ArgumentParser(
        description="Encode a payload as a QR code that is only visible while the video plays."
    )
    p.add_argument("payload", help="text or URL to encode")
    p.add_argument("output", help="output .mp4 path")
    p.add_argument("--width", type=int, default=defaults.width, help="frame width (px)")
    p.add_argument("--height", type=int, default=defaults.height, help="frame height (px)")
    p.add_argument("--fps", type=float, default=defaults.fps, help="frames per second")
    p.add_argument("--duration", type=float, default=defaults.duration, help="length in seconds")
    p.add_argument("--density", type=float, default=defaults.density,
                   help="fraction of the frame covered by dots, 0-1")
    p.add_argument("--dot-size", type=int, default=defaults.dot_size, help="dot side length (px)")
    p.add_argument("--speed", type=float, default=defaults.speed, help="dot speed (px/frame)")
    p.add_argument("--lifetime", type=int, default=defaults.lifetime,
                   help="frames before a dot respawns randomly (0 disables)")
    p.add_argument("--max-version", type=int, default=defaults.max_version,
                   help="highest QR version allowed (keep low for big modules)")
    p.add_argument("--crf", type=int, default=defaults.crf, help="x264 CRF (lower = higher quality)")
    p.add_argument("--seed", type=int, default=None, help="random seed for reproducible output")
    return p


def main(argv: list[str] | None = None) -> int:
    """Entry point. Returns a process exit code."""
    args = build_parser().parse_args(argv)
    config = EncoderConfig(
        width=args.width,
        height=args.height,
        fps=args.fps,
        duration=args.duration,
        density=args.density,
        dot_size=args.dot_size,
        speed=args.speed,
        lifetime=args.lifetime,
        max_version=args.max_version,
        seed=args.seed,
        crf=args.crf,
    )
    try:
        path = encode(args.payload, args.output, config)
    except (PayloadTooLargeError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(f"wrote {path} ({config.n_frames} frames, {config.width}x{config.height} @ {config.fps:g} fps)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
