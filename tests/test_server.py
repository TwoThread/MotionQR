"""End-to-end: live server -> rendered frames -> decoder -> redeem -> new code."""

from __future__ import annotations

import threading
from collections.abc import Iterator
from http.server import ThreadingHTTPServer

import cv2
import numpy as np
import pytest

from motion_qr.client import redeem
from motion_qr.decoder import decode_frames
from motion_qr.encoder import EncoderConfig
from motion_qr.server import LiveDisplay, make_handler


@pytest.fixture()
def live_server() -> Iterator[tuple[LiveDisplay, str]]:
    display = LiveDisplay(EncoderConfig(seed=5), ttl=None)
    display.start()
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(display))
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield display, f"http://127.0.0.1:{httpd.server_address[1]}"
    finally:
        httpd.shutdown()
        httpd.server_close()
        display.stop()


def _capture(display: LiveDisplay, n: int) -> list:
    """Collect ``n`` consecutive rendered frames from the display."""
    frames, last = [], -1
    while len(frames) < n:
        frame_id, jpeg = display.wait_frame(last, timeout=5)
        if frame_id != last and jpeg:
            if last != -1 and frame_id != last + 1:
                frames.clear()  # skipped a frame; motion would be inconsistent
            last = frame_id
            frames.append(cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_GRAYSCALE))
    return frames


def test_scan_redeems_once_and_code_changes(live_server: tuple[LiveDisplay, str]) -> None:
    display, base = live_server
    first = decode_frames(_capture(display, 24)).payload
    assert first is not None and first.startswith("MQ:")

    assert redeem(f"{base}/redeem", first) == "ok"
    assert redeem(f"{base}/redeem", first) == "already_used"

    second = decode_frames(_capture(display, 24)).payload
    assert second is not None and second != first
    assert redeem(f"{base}/redeem", second) == "ok"


def test_redeem_rejects_bad_requests(live_server: tuple[LiveDisplay, str]) -> None:
    _, base = live_server
    assert redeem(f"{base}/redeem", "MQ:forged-token") == "unknown"
    assert redeem(f"{base}/redeem", "not a motion-qr payload") == "error: HTTP 400"
