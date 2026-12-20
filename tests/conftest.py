"""Shared fixtures: encode one known payload once per test session."""

from __future__ import annotations

from pathlib import Path

import pytest

from motion_qr.encoder import EncoderConfig, encode

PAYLOAD = "https://ex.co/motion"
#: Short clip keeps the suite fast; the decoder only needs ~12-24 frames.
CONFIG = EncoderConfig(duration=1.5, seed=1234)


@pytest.fixture(scope="session")
def encoded_video(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Path to an MP4 encoding :data:`PAYLOAD` with :data:`CONFIG`."""
    return encode(PAYLOAD, tmp_path_factory.mktemp("video") / "code.mp4", CONFIG)
