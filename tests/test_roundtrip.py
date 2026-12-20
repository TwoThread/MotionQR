"""Encode a known payload, decode the video, and compare."""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
import pytest

import decode as decode_cli
import encode as encode_cli
from motion_qr import encoder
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
    frames = read_gray_frames(encoded_video, limit=24, start=start)
    assert decode_frames(frames).payload == PAYLOAD


def test_frame_window_near_end(encoded_video: Path) -> None:
    frames = read_gray_frames(encoded_video, start=CONFIG.n_frames - 2, limit=5)
    assert len(frames) == 2
    np.testing.assert_array_equal(frames, read_gray_frames(encoded_video)[-2:])
    assert read_gray_frames(encoded_video, start=CONFIG.n_frames + 1) == []


def test_negative_start_is_rejected(capsys: pytest.CaptureFixture[str]) -> None:
    assert decode_cli.main(["unused.mp4", "--start", "-1"]) == 2
    assert "--start" in capsys.readouterr().err


def test_cli_roundtrip(encoded_video: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    mask_path = tmp_path / "mask.png"
    assert decode_cli.main([str(encoded_video), "--mask-out", str(mask_path)]) == 0
    assert capsys.readouterr().out.strip() == PAYLOAD
    assert mask_path.exists()


@pytest.mark.parametrize("name", ["directory.png", "mask.unsupported"])
def test_mask_write_failure(
    encoded_video: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str], name: str
) -> None:
    path = tmp_path / name
    if name == "directory.png":
        path.mkdir()
    status = decode_cli.main([str(encoded_video), "--mask-out", str(path)])
    result = capsys.readouterr()
    assert status == 2
    assert "could not save mask" in result.err
    assert "mask saved" not in result.err
    assert not result.out


def test_non_square_resolution(tmp_path: Path) -> None:
    config = EncoderConfig(width=800, height=600, duration=1.0, seed=7)
    path = encode("hello", tmp_path / "wide.mp4", config)
    assert decode_frames(read_gray_frames(path, limit=24)).payload == "hello"


def test_payload_too_large_is_rejected(tmp_path: Path) -> None:
    path = tmp_path / "big.mp4"
    path.write_bytes(b"previous video")
    with pytest.raises(PayloadTooLargeError):
        encode("x" * 200, path, EncoderConfig(duration=0.1))
    assert path.read_bytes() == b"previous video"


@pytest.mark.parametrize("flag, value", [
    ("--fps", "0"), ("--duration", "-1"), ("--width", "0"), ("--height", "-2"),
    ("--dot-size", "0"), ("--speed", "nan"), ("--lifetime", "-1"), ("--crf", "52"),
])
def test_invalid_settings_leave_video_intact(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], flag: str, value: str
) -> None:
    path = tmp_path / "existing.mp4"
    path.write_bytes(b"previous video")
    assert encode_cli.main(["hello", str(path), flag, value]) == 2
    assert flag[2:] in capsys.readouterr().err
    assert path.read_bytes() == b"previous video"


@pytest.mark.parametrize("error", ["disk full", "empty video"])
def test_failed_write_preserves_video(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], error: str
) -> None:
    path = tmp_path / "existing.mp4"
    path.write_bytes(b"previous video")

    def failed_write(frames, destination, *args, **kwargs):
        if error == "empty video":
            destination.touch()
            return
        destination.write_bytes(b"partial video")
        raise OSError("disk full")

    monkeypatch.setattr(encoder, "write_h264", failed_write)
    assert encode_cli.main(["hello", str(path)]) == 2
    assert error in capsys.readouterr().err
    assert path.read_bytes() == b"previous video"
    assert list(tmp_path.iterdir()) == [path]
