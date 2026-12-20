#!/usr/bin/env python3
"""Run the live single-use motion-QR display.

Open http://127.0.0.1:8000/ in a browser (full screen works best). Every
code shown can be redeemed once; it changes the moment it is redeemed, and
after --ttl seconds if nobody scans it.

Example:
    python serve.py --port 8000 --ttl 60
    python decode.py 0 --redeem-url http://127.0.0.1:8000/redeem
"""

from __future__ import annotations

import argparse
import logging
import sys

from motion_qr.encoder import EncoderConfig
from motion_qr.server import serve


def build_parser() -> argparse.ArgumentParser:
    """Create the argument parser for the live server CLI."""
    defaults = EncoderConfig()
    p = argparse.ArgumentParser(description="Serve rotating single-use motion-defined QR codes.")
    p.add_argument("--host", default="127.0.0.1",
                   help="interface to bind (use 0.0.0.0 to allow other devices on the LAN)")
    p.add_argument("--port", type=int, default=8000, help="TCP port")
    p.add_argument("--ttl", type=float, default=60.0,
                   help="seconds before an unscanned code rotates (0 = only rotate on scan)")
    p.add_argument("--size", type=int, default=defaults.width, help="frame width and height (px)")
    p.add_argument("--fps", type=float, default=defaults.fps, help="frames per second")
    p.add_argument("--density", type=float, default=defaults.density, help="dot coverage 0-1")
    p.add_argument("--dot-size", type=int, default=defaults.dot_size, help="dot side length (px)")
    p.add_argument("--speed", type=float, default=defaults.speed, help="dot speed (px/frame)")
    p.add_argument("-v", "--verbose", action="store_true", help="log every request")
    return p


def main(argv: list[str] | None = None) -> int:
    """Entry point. Returns a process exit code."""
    args = build_parser().parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
    )
    config = EncoderConfig(
        width=args.size, height=args.size, fps=args.fps,
        density=args.density, dot_size=args.dot_size, speed=args.speed,
    )
    serve(args.host, args.port, config, ttl=args.ttl or None)
    return 0


if __name__ == "__main__":
    sys.exit(main())
