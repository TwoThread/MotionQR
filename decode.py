#!/usr/bin/env python3
"""Command-line decoder: recover the payload from a motion-defined QR video.

Examples:
    python decode.py out/hello.mp4 --mask-out debug/mask.png
    python decode.py 0            # live decoding from webcam 0
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import cv2

from motion_qr.decoder import DecoderConfig, decode_frames
from motion_qr.flow import FlowParams
from motion_qr.video_io import read_gray_frames


def build_parser() -> argparse.ArgumentParser:
    """Create the argument parser for the decoder CLI."""
    defaults = DecoderConfig()
    p = argparse.ArgumentParser(
        description="Decode a QR code that is only visible in motion (video file or webcam)."
    )
    p.add_argument("source", help="video file path, or a webcam index such as 0")
    p.add_argument("-n", "--frames", type=int, default=defaults.n_frames,
                   help="consecutive frames to analyse (file mode)")
    p.add_argument("--start", type=int, default=0, help="first frame to analyse (file mode)")
    p.add_argument("--mask-out", default=None,
                   help="where to save the reconstructed mask PNG (default: <video>_mask.png)")
    p.add_argument("--winsize", type=int, default=defaults.flow.winsize,
                   help="Farneback window size")
    p.add_argument("--levels", type=int, default=defaults.flow.levels,
                   help="Farneback pyramid levels (raise for fast motion)")
    return p


def decode_file(path: str, config: DecoderConfig, start: int, mask_out: Path) -> int:
    """Decode a video file, save the mask and print the payload."""
    frames = read_gray_frames(path, limit=start + config.n_frames)[start:]
    if len(frames) < 2:
        print(f"error: need at least 2 frames, got {len(frames)}", file=sys.stderr)
        return 2
    result = decode_frames(frames, config)
    mask_out.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(mask_out), result.mask)
    print(f"mask saved to {mask_out} ({result.pairs} frame pairs)", file=sys.stderr)
    if result.payload is None:
        print("no QR code decoded", file=sys.stderr)
        return 1
    print(result.payload)
    return 0


def main(argv: list[str] | None = None) -> int:
    """Entry point. Returns a process exit code (0 = decoded)."""
    args = build_parser().parse_args(argv)
    if args.frames < 2:
        print("error: --frames must be at least 2", file=sys.stderr)
        return 2
    config = DecoderConfig(
        n_frames=args.frames,
        flow=FlowParams(winsize=args.winsize, levels=args.levels),
    )
    source = Path(args.source)
    mask_out = Path(args.mask_out) if args.mask_out else source.with_name(f"{source.stem}_mask.png")
    try:
        return decode_file(args.source, config, args.start, mask_out)
    except OSError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
