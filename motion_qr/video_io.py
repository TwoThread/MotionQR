"""Video reading and writing helpers.

Writing goes through the ffmpeg binary bundled with ``imageio-ffmpeg`` because
the OpenCV wheels on PyPI usually lack an H.264 encoder. Reading uses
``cv2.VideoCapture`` so that files and webcams share a single code path.
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from pathlib import Path

import cv2
import imageio_ffmpeg
import numpy as np


def write_h264(
    frames: Iterable[np.ndarray],
    path: str | Path,
    width: int,
    height: int,
    fps: float,
    crf: int = 16,
    preset: str = "medium",
) -> None:
    """Encode grayscale or BGR ``uint8`` frames into an H.264 MP4.

    Random-dot noise is the worst case for a video codec. A low CRF keeps the
    dots sharp so the motion signal survives compression, and ``yuv420p``
    keeps the file playable in browsers and phone galleries.

    Args:
        frames: Iterable of ``(height, width)`` or ``(height, width, 3)`` frames.
        path: Output ``.mp4`` path; parent directories are created.
        width: Frame width (must be even for yuv420p).
        height: Frame height (must be even for yuv420p).
        fps: Frames per second.
        crf: x264 constant rate factor (lower is higher quality).
        preset: x264 speed/size preset.
    """
    if width % 2 or height % 2:
        raise ValueError("width and height must be even for H.264 yuv420p output")
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    writer = imageio_ffmpeg.write_frames(
        str(path),
        (width, height),
        fps=fps,
        codec="libx264",
        pix_fmt_in="rgb24",
        pix_fmt_out="yuv420p",
        output_params=["-crf", str(crf), "-preset", preset, "-movflags", "+faststart"],
        macro_block_size=1,
    )
    writer.send(None)  # prime the generator
    try:
        for frame in frames:
            if frame.shape[:2] != (height, width):
                raise ValueError(f"frame shape {frame.shape[:2]} != {(height, width)}")
            if frame.ndim == 2:
                rgb = np.repeat(frame[:, :, None], 3, axis=2)
            else:
                rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            writer.send(np.ascontiguousarray(rgb))
    finally:
        writer.close()


def open_capture(source: str | int) -> cv2.VideoCapture:
    """Open a video file path or a webcam index.

    A string made only of digits is treated as a webcam index.
    """
    if isinstance(source, str) and source.isdigit():
        source = int(source)
    cap = cv2.VideoCapture(source)
    if not cap.isOpened():
        raise OSError(f"could not open video source {source!r}")
    return cap


def iter_gray_frames(cap: cv2.VideoCapture, limit: int | None = None) -> Iterator[np.ndarray]:
    """Yield grayscale ``uint8`` frames from ``cap`` until it ends or ``limit`` is reached."""
    count = 0
    while limit is None or count < limit:
        ok, frame = cap.read()
        if not ok:
            return
        yield frame if frame.ndim == 2 else cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        count += 1


def read_gray_frames(
    path: str | Path, limit: int | None = None, *, start: int = 0
) -> list[np.ndarray]:
    """Read up to ``limit`` grayscale frames beginning at zero-based ``start``."""
    if start < 0:
        raise ValueError("start must be non-negative")
    cap = open_capture(str(path))
    try:
        # Skip sequentially for frame accuracy without storing the prefix.
        for _ in range(start):
            if not cap.grab():
                return []
        return list(iter_gray_frames(cap, limit))
    finally:
        cap.release()
