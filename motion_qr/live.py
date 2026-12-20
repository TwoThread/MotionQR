"""Live decoding from a webcam (or any cv2.VideoCapture source)."""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass

import cv2
import numpy as np

from motion_qr.decoder import DecoderConfig, decode_motion_field, flow_to_mask
from motion_qr.flow import FlowAccumulator
from motion_qr.video_io import open_capture

WINDOW_NAME = "motion-qr"


@dataclass(frozen=True)
class LiveConfig:
    """Parameters for live decoding.

    Attributes:
        max_side: Frames are downscaled so their longer side is at most this
            many pixels; dense flow is the bottleneck and scales with area.
        decay: Per-pair decay of the accumulated flow (exponential moving
            average). Lower values react faster when the camera moves.
        min_pairs: Frame pairs to collect before the first decode attempt.
        decode_every: Try to decode every N frames.
        timeout: Give up after this many seconds (``None`` = run until 'q').
        show: Display the camera feed and the live mask in a window.
    """

    max_side: int = 480
    decay: float = 0.93
    min_pairs: int = 8
    decode_every: int = 3
    timeout: float | None = None
    show: bool = True


def _downscale(frame: np.ndarray, max_side: int) -> np.ndarray:
    h, w = frame.shape[:2]
    scale = max_side / max(h, w)
    if scale >= 1.0:
        return frame
    return cv2.resize(frame, (round(w * scale), round(h * scale)), interpolation=cv2.INTER_AREA)


def decode_live(
    source: str | int,
    config: DecoderConfig = DecoderConfig(),
    live: LiveConfig = LiveConfig(),
    on_payload: Callable[[str], bool] | None = None,
) -> str | None:
    """Read frames from ``source`` until a QR payload is decoded.

    While running (with ``live.show``), a window shows the camera image next
    to the live reconstructed mask. Press ``q`` or ``Esc`` to quit.

    Args:
        source: Webcam index, video path or stream URL.
        config: Decoder parameters.
        live: Live-mode parameters.
        on_payload: Called with each newly decoded payload. Return ``True``
            to keep scanning (the motion history is cleared so the next code
            is read from fresh frames); return ``False`` to stop. Without a
            callback, scanning stops at the first payload.

    Returns:
        The last decoded payload, or ``None`` if nothing was decoded before
        the user quit, the stream ended or the timeout expired.
    """
    cap = open_capture(source)
    acc = FlowAccumulator(config.flow, decay=live.decay)
    started = time.monotonic()
    frame_index = 0
    payload: str | None = None
    last: str | None = None
    try:
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY) if frame.ndim == 3 else frame
            gray = _downscale(gray, live.max_side)
            acc.push(gray)
            frame_index += 1

            mask = None
            if acc.total is not None and acc.pairs >= live.min_pairs:
                if frame_index % live.decode_every == 0 or live.show:
                    mask = flow_to_mask(acc.total, config)
                if frame_index % live.decode_every == 0:
                    payload = decode_motion_field(acc.total, mask)
                    if payload is not None and payload == last:
                        payload = None  # still seeing the code we already handled

            if live.show:
                if mask is None:
                    mask = np.full_like(gray, 127)
                view = np.hstack([gray, mask])
                label = payload or f"collecting motion... ({acc.pairs} pairs)"
                cv2.putText(view, label, (10, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.6, 128, 2, cv2.LINE_AA)
                cv2.imshow(WINDOW_NAME, view)
                key = cv2.waitKey(1) & 0xFF
                if key in (ord("q"), 27):
                    break

            if payload is not None:
                last = payload
                payload = None
                if on_payload is None or not on_payload(last):
                    if live.show:
                        cv2.waitKey(1500)  # leave the decoded mask on screen briefly
                    break
                acc.reset()

            if live.timeout is not None and time.monotonic() - started > live.timeout:
                break
    finally:
        cap.release()
        if live.show:
            cv2.destroyAllWindows()
    return last
