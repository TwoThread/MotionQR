"""A single frame must not reveal the code: only motion does."""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
import pytest

from motion_qr.decoder import decode_frames, decode_qr_image
from motion_qr.encoder import generate_frames
from motion_qr.qr import make_qr_mask
from motion_qr.video_io import read_gray_frames
from tests.conftest import CONFIG, PAYLOAD


@pytest.fixture(scope="module")
def still(encoded_video: Path) -> np.ndarray:
    return read_gray_frames(encoded_video, limit=10)[9]


def test_decoder_rejects_single_frame(still: np.ndarray) -> None:
    """Motion cannot be measured from one frame, so decoding must refuse."""
    with pytest.raises(ValueError):
        decode_frames([still])


def test_qr_detectors_fail_on_still_frame(still: np.ndarray) -> None:
    """Off-the-shelf QR decoding of a paused frame finds nothing..."""
    assert decode_qr_image(still) is None


@pytest.mark.parametrize("sigma", [2, 4, 8, 16])
def test_qr_detectors_fail_on_smoothed_still_frame(still: np.ndarray, sigma: int) -> None:
    """...even after blurring and thresholding, which would expose any local
    density or brightness difference between modules and background."""
    smooth = cv2.GaussianBlur(still, (0, 0), sigma)
    _, binary = cv2.threshold(smooth, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    assert decode_qr_image(binary) is None
    assert decode_qr_image(cv2.bitwise_not(binary)) is None


def test_zero_motion_reveals_nothing(still: np.ndarray) -> None:
    """A paused video (the same frame repeated) has no motion to decode."""
    assert decode_frames([still] * 12).payload is None


def test_still_frames_have_no_density_leak() -> None:
    """Dot coverage inside dark modules matches the background in every frame."""
    mask = make_qr_mask(PAYLOAD, CONFIG.width, CONFIG.height)
    for i, frame in enumerate(generate_frames(PAYLOAD, CONFIG)):
        if i >= 10:
            break
        inside = (frame[mask] > 0).mean()
        outside = (frame[~mask] > 0).mean()
        assert inside == pytest.approx(outside, rel=0.05), f"frame {i}: {inside:.4f} vs {outside:.4f}"
