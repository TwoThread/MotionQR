"""QR matrix generation and conversion to a pixel mask.

The encoder needs a binary mask at video resolution telling it, for every
pixel, whether that pixel belongs to a dark QR module. We keep the QR as small
as possible (low version, high error correction) so that each module becomes
large on screen; large modules are much easier to perceive as motion-defined
regions and much easier to recover from noisy optical flow.
"""

from __future__ import annotations

import cv2
import numpy as np
import qrcode
from qrcode.constants import ERROR_CORRECT_H

#: Smallest number of quiet-zone modules allowed by the QR specification.
DEFAULT_BORDER = 4


class PayloadTooLargeError(ValueError):
    """Raised when a payload does not fit into the allowed QR versions."""


def make_qr_matrix(payload: str, max_version: int = 3, border: int = DEFAULT_BORDER) -> np.ndarray:
    """Build the QR module matrix for ``payload``.

    Args:
        payload: Text or URL to encode.
        max_version: Largest QR version allowed (1-40). Versions 1-3 keep the
            modules big enough to read reliably from motion alone.
        border: Quiet-zone width in modules on every side.

    Returns:
        A square ``bool`` array where ``True`` marks a dark module. The quiet
        zone is included.

    Raises:
        PayloadTooLargeError: If the payload needs a version above ``max_version``.
    """
    if not 1 <= max_version <= 40:
        raise ValueError(f"max_version must be in 1..40, got {max_version}")

    qr = qrcode.QRCode(version=None, error_correction=ERROR_CORRECT_H, border=border)
    qr.add_data(payload)
    qr.make(fit=True)
    if qr.version > max_version:
        raise PayloadTooLargeError(
            f"payload needs QR version {qr.version} at error correction H, "
            f"but max_version is {max_version}; shorten the payload or raise max_version"
        )
    return np.array(qr.get_matrix(), dtype=bool)


def matrix_to_mask(matrix: np.ndarray, width: int, height: int) -> np.ndarray:
    """Upscale a module matrix to a ``height x width`` boolean pixel mask.

    The code is fitted into the largest centred square that fits the frame.
    Nearest-neighbour scaling keeps module edges crisp; any area outside the
    square is treated as background (light).

    Args:
        matrix: Square boolean module matrix (``True`` = dark).
        width: Output width in pixels.
        height: Output height in pixels.

    Returns:
        ``bool`` array of shape ``(height, width)``.
    """
    side = min(width, height)
    scaled = cv2.resize(matrix.astype(np.uint8), (side, side), interpolation=cv2.INTER_NEAREST)
    mask = np.zeros((height, width), dtype=bool)
    y0 = (height - side) // 2
    x0 = (width - side) // 2
    mask[y0 : y0 + side, x0 : x0 + side] = scaled.astype(bool)
    return mask


def make_qr_mask(
    payload: str,
    width: int,
    height: int,
    max_version: int = 3,
    border: int = DEFAULT_BORDER,
) -> np.ndarray:
    """Convenience wrapper: payload -> pixel mask (``True`` = dark module)."""
    return matrix_to_mask(make_qr_matrix(payload, max_version=max_version, border=border), width, height)
