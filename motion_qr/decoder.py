"""Motion-defined QR decoder: frames -> flow -> binary mask -> payload."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

import cv2
import numpy as np

from motion_qr.flow import FlowParams, accumulate_vertical_flow

try:  # pyzbar needs the native zbar library, which is not always installed.
    from pyzbar import pyzbar as _pyzbar
except (ImportError, OSError):  # pragma: no cover - depends on the host system
    _pyzbar = None


@dataclass(frozen=True)
class DecoderConfig:
    """Parameters for turning accumulated flow into a decodable QR image.

    Attributes:
        n_frames: Frames read from a video (``n_frames - 1`` flow pairs).
        blur_fraction: Gaussian sigma as a fraction of the shorter image side.
        morph_fraction: Morphological kernel size as a fraction of the shorter side.
        flow: Optical-flow parameters.
    """

    n_frames: int = 24
    blur_fraction: float = 0.004
    morph_fraction: float = 0.01
    flow: FlowParams = field(default_factory=FlowParams)


def flow_to_mask(vertical: np.ndarray, config: DecoderConfig = DecoderConfig()) -> np.ndarray:
    """Convert accumulated vertical flow into a clean black-on-white QR image.

    Upward motion (negative flow) is the figure, i.e. dark modules. Steps:
    Gaussian blur (spatial averaging of the noisy field), threshold at zero
    (the sign of the motion), then morphological open and close to remove
    speckles and fill pinholes.

    Returns:
        ``uint8`` image, 0 for dark modules and 255 for background.
    """
    side = min(vertical.shape)
    sigma = max(1.0, config.blur_fraction * side)
    smooth = cv2.GaussianBlur(vertical.astype(np.float32), (0, 0), sigma)
    mask = np.where(smooth < 0, 0, 255).astype(np.uint8)

    k = max(3, int(round(config.morph_fraction * side)) | 1)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (k, k))
    # Operate on the dark modules as foreground (255) for open/close.
    fg = cv2.bitwise_not(mask)
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, kernel)
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, kernel)
    return cv2.bitwise_not(fg)


def _candidates(image: np.ndarray) -> Iterable[np.ndarray]:
    """Variants of ``image`` to try: as-is, with a white margin, and resized."""
    yield image
    pad = max(8, min(image.shape) // 10)
    padded = cv2.copyMakeBorder(image, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=255)
    yield padded
    for size in (400, 800):
        yield cv2.resize(padded, (size, size), interpolation=cv2.INTER_NEAREST)


def decode_qr_image(image: np.ndarray) -> str | None:
    """Decode a QR code from a grayscale image.

    Tries ``cv2.QRCodeDetector`` first and falls back to pyzbar when it is
    available.

    Returns:
        The payload, or ``None`` if no code could be decoded.
    """
    if image.ndim == 3:
        image = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    detector = cv2.QRCodeDetector()
    for candidate in _candidates(image):
        try:
            text, _points, _ = detector.detectAndDecode(candidate)
        except cv2.error:
            text = ""
        if text:
            return text
    if _pyzbar is not None:
        for candidate in _candidates(image):
            for result in _pyzbar.decode(candidate):
                if result.type == "QRCODE":
                    return result.data.decode("utf-8", errors="replace")
    return None


@dataclass
class DecodeResult:
    """Outcome of decoding a sequence of frames."""

    payload: str | None
    mask: np.ndarray
    pairs: int


def decode_frames(frames: Sequence[np.ndarray], config: DecoderConfig = DecoderConfig()) -> DecodeResult:
    """Recover the QR payload from consecutive grayscale frames.

    Raises:
        ValueError: If fewer than two frames are given.
    """
    vertical = accumulate_vertical_flow(frames, config.flow)
    mask = flow_to_mask(vertical, config)
    return DecodeResult(payload=decode_qr_image(mask), mask=mask, pairs=len(frames) - 1)
