"""Encode a known payload, decode the video, and compare."""

from __future__ import annotations

from pathlib import Path

import cv2
import pytest

import decode as decode_cli
from motion_qr.decoder import decode_frames
from motion_qr.encoder import EncoderConfig, encode
from motion_qr.qr import PayloadTooLargeError
from motion_qr.video_io import read_gray_frames
from tests.conftest import CONFIG, PAYLOAD


def test_video_has_expected_format(encoded_video: Path) -> None:
    cap = cv2.VideoCapture(str(encoded_video))
    try:
        assert int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) == CONFIG.width
        assert int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) == CONFIG.height
        assert cap.get(cv2.CAP_PROP_FPS) == pytest.approx(CONFIG.fps)
        assert int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) == CONFIG.n_frames
    finally:
        cap.release()


def test_roundtrip_decodes_payload(encoded_video: Path) -> None:
    result = decode_frames(read_gray_frames(encoded_video, limit=24))
    assert result.payload == PAYLOAD


@pytest.mark.parametrize("start", [0, 20])
def test_roundtrip_from_any_window(encoded_video: Path, start: int) -> None:
    frames = read_gray_frames(encoded_video, limit=start + 24)[start:]
    assert decode_frames(frames).payload == PAYLOAD


def test_cli_roundtrip(encoded_video: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    mask_path = tmp_path / "mask.png"
    assert decode_cli.main([str(encoded_video), "--mask-out", str(mask_path)]) == 0
    assert capsys.readouterr().out.strip() == PAYLOAD
    assert mask_path.exists()


def test_non_square_resolution(tmp_path: Path) -> None:
    config = EncoderConfig(width=800, height=600, duration=1.0, seed=7)
    path = encode("hello", tmp_path / "wide.mp4", config)
    assert decode_frames(read_gray_frames(path, limit=24)).payload == "hello"


def test_payload_too_large_is_rejected(tmp_path: Path) -> None:
    with pytest.raises(PayloadTooLargeError):
        encode("x" * 200, tmp_path / "big.mp4", EncoderConfig(duration=0.1))
