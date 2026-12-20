#!/usr/bin/env python3
"""Command-line decoder: recover the payload from a motion-defined QR video.

Examples:
    python decode.py out/hello.mp4 --mask-out debug/mask.png
    python decode.py 0            # live decoding from webcam 0
    python decode.py 0 --redeem-url http://127.0.0.1:8000/redeem --continuous
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import cv2

from motion_qr.client import redeem
from motion_qr.decoder import DecoderConfig, decode_frames
from motion_qr.flow import FlowParams
from motion_qr.live import LiveConfig, decode_live
from motion_qr.video_io import read_gray_frames


def build_parser() -> argparse.ArgumentParser:
    """Create the argument parser for the decoder CLI."""
    defaults = DecoderConfig()
    p = argparse.ArgumentParser(
        description="Decode a QR code that is only visible in motion (video file or webcam)."
    )
    p.add_argument("source", help="video file path, stream URL, or a webcam index such as 0")
    p.add_argument("-n", "--frames", type=int, default=defaults.n_frames,
                   help="consecutive frames to analyse (file mode)")
    p.add_argument("--start", type=int, default=0, help="first frame to analyse (file mode)")
    p.add_argument("--mask-out", default=None,
                   help="where to save the reconstructed mask PNG (default: <video>_mask.png)")
    p.add_argument("--winsize", type=int, default=defaults.flow.winsize,
                   help="Farneback window size")
    p.add_argument("--levels", type=int, default=defaults.flow.levels,
                   help="Farneback pyramid levels (raise for fast motion)")
    p.add_argument("--live", action="store_true",
                   help="treat the source as a live stream (implied for webcam indices)")
    p.add_argument("--no-window", action="store_true",
                   help="live mode: do not open a preview window")
    p.add_argument("--timeout", type=float, default=None,
                   help="live mode: give up after this many seconds")
    p.add_argument("--redeem-url", default=None,
                   help="POST each decoded payload to this serve.py /redeem endpoint")
    p.add_argument("--continuous", action="store_true",
                   help="live mode: keep scanning after each code (useful with rotating codes)")
    return p


def decode_file(
    path: str, config: DecoderConfig, start: int, mask_out: Path, redeem_url: str | None = None
) -> int:
    """Decode a video file, save the mask and print the payload."""
    frames = read_gray_frames(path, limit=config.n_frames, start=start)
    if len(frames) < 2:
        print(f"error: need at least 2 frames, got {len(frames)}", file=sys.stderr)
        return 2
    result = decode_frames(frames, config)
    mask_out.parent.mkdir(parents=True, exist_ok=True)
    try:
        saved = cv2.imwrite(str(mask_out), result.mask)
    except cv2.error as exc:
        raise OSError(f"could not save mask to {mask_out}: {exc.err}") from exc
    if not saved:
        raise OSError(f"could not save mask to {mask_out}")
    print(f"mask saved to {mask_out} ({result.pairs} frame pairs)", file=sys.stderr)
    if result.payload is None:
        print("no QR code decoded", file=sys.stderr)
        return 1
    report(result.payload, redeem_url)
    return 0


def report(payload: str, redeem_url: str | None) -> None:
    """Print a decoded payload and, if configured, redeem it."""
    print(payload, flush=True)
    if redeem_url:
        print(f"redeem: {redeem(redeem_url, payload)}", file=sys.stderr, flush=True)


def decode_stream(
    source: str,
    config: DecoderConfig,
    show: bool,
    timeout: float | None,
    redeem_url: str | None,
    continuous: bool,
) -> int:
    """Decode from a webcam or live stream until a code is found (or forever)."""
    if show:
        print("press q or Esc in the preview window to quit", file=sys.stderr)

    def on_payload(payload: str) -> bool:
        report(payload, redeem_url)
        return continuous

    payload = decode_live(source, config, LiveConfig(show=show, timeout=timeout), on_payload)
    if payload is None:
        print("no QR code decoded", file=sys.stderr)
        return 1
    return 0


def main(argv: list[str] | None = None) -> int:
    """Entry point. Returns a process exit code (0 = decoded)."""
    args = build_parser().parse_args(argv)
    if args.start < 0:
        print("error: --start must be non-negative", file=sys.stderr)
        return 2
    if args.frames < 2:
        print("error: --frames must be at least 2", file=sys.stderr)
        return 2
    config = DecoderConfig(
        n_frames=args.frames,
        flow=FlowParams(winsize=args.winsize, levels=args.levels),
    )
    is_url = "://" in args.source
    if args.live or args.continuous or is_url or args.source.isdigit():
        try:
            return decode_stream(
                args.source, config, show=not args.no_window, timeout=args.timeout,
                redeem_url=args.redeem_url, continuous=args.continuous,
            )
        except OSError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 2
        except cv2.error as exc:
            print(f"error: preview window unavailable ({exc.msg.strip()}); "
                  "install opencv-python (not -headless) or pass --no-window", file=sys.stderr)
            return 2

    source = Path(args.source)
    mask_out = Path(args.mask_out) if args.mask_out else source.with_name(f"{source.stem}_mask.png")
    try:
        return decode_file(args.source, config, args.start, mask_out, args.redeem_url)
    except OSError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
