"""Live single-use display: renders rotating codes and validates scans over HTTP.

Endpoints:
    ``GET /``             Minimal page that shows the live stream full-screen.
    ``GET /stream.mjpg``  The motion-defined QR as an MJPEG stream.
    ``POST /redeem``      Body ``{"token": "..."}`` or ``{"payload": "MQ:..."}``.
                          Returns ``{"status": "ok" | "already_used" | ...}``.
                          On ``ok`` the code on screen changes immediately.
    ``GET /health``       Liveness probe with counters (never reveals tokens).

Only the standard library is used for HTTP so the server runs anywhere the
encoder runs. It is meant for a local network or behind a reverse proxy
that terminates TLS; it does no authentication of its own.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import cv2
import numpy as np

from motion_qr.encoder import EncoderConfig, MotionField
from motion_qr.tokens import RedeemStatus, Token, TokenStore, parse_payload

log = logging.getLogger(__name__)

_PAGE = b"""<!doctype html>
<html><head><meta charset="utf-8"><title>motion-qr</title>
<style>html,body{margin:0;height:100%;background:#000}
img{display:block;margin:auto;height:100vh;max-width:100vw;object-fit:contain;image-rendering:pixelated}</style>
</head><body><img src="/stream.mjpg" alt="motion-defined QR code"></body></html>"""

_MAX_BODY = 4096


class LiveDisplay:
    """Renders frames on a background thread and rotates codes on redeem.

    Args:
        config: Encoder parameters (resolution, fps, dots...).
        ttl: Token time-to-live in seconds (``None`` = only rotate on scan).
        jpeg_quality: MJPEG quality. High values keep dots sharp, which the
            decoder depends on; noise does not compress well anyway.
    """

    def __init__(self, config: EncoderConfig, ttl: float | None = 60.0, jpeg_quality: int = 90) -> None:
        self.config = config
        self.jpeg_quality = jpeg_quality
        self._frame_cond = threading.Condition()
        self._jpeg: bytes = b""
        self._frame_id = 0
        self._stop = threading.Event()
        self.redeemed = 0
        # The field must exist before the store can call back into it.
        self._field: MotionField | None = None
        self.tokens = TokenStore(ttl=ttl, on_rotate=self._on_rotate)
        self._field = MotionField(self.tokens.active.payload, config)
        self._thread = threading.Thread(target=self._render_loop, name="motion-qr-render", daemon=True)

    def _on_rotate(self, token: Token) -> None:
        if self._field is not None:
            self._field.set_payload(token.payload)
        log.info("code rotated")

    def start(self) -> None:
        """Start the render thread."""
        self._thread.start()

    def stop(self) -> None:
        """Stop the render thread and wake any waiting stream clients."""
        self._stop.set()
        with self._frame_cond:
            self._frame_cond.notify_all()
        self._thread.join(timeout=2)

    def _render_loop(self) -> None:
        assert self._field is not None
        period = 1.0 / self.config.fps
        next_at = time.monotonic()
        params = [cv2.IMWRITE_JPEG_QUALITY, self.jpeg_quality]
        while not self._stop.is_set():
            self.tokens.tick()
            frame = self._field.next_frame()
            ok, buf = cv2.imencode(".jpg", frame, params)
            if ok:
                with self._frame_cond:
                    self._jpeg = buf.tobytes()
                    self._frame_id += 1
                    self._frame_cond.notify_all()
            next_at += period
            delay = next_at - time.monotonic()
            if delay > 0:
                time.sleep(delay)
            else:
                next_at = time.monotonic()  # fell behind; don't try to catch up

    def wait_frame(self, last_id: int, timeout: float = 1.0) -> tuple[int, bytes]:
        """Block until a frame newer than ``last_id`` exists; return ``(id, jpeg)``."""
        with self._frame_cond:
            self._frame_cond.wait_for(
                lambda: self._frame_id != last_id or self._stop.is_set(), timeout=timeout
            )
            return self._frame_id, self._jpeg

    def latest_frame(self) -> np.ndarray | None:
        """Decode and return the latest rendered frame (for tests and debugging)."""
        with self._frame_cond:
            data = self._jpeg
        if not data:
            return None
        return cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_GRAYSCALE)

    def redeem(self, token: str) -> RedeemStatus:
        """Redeem a token; on success the displayed code rotates."""
        status = self.tokens.redeem(token)
        if status is RedeemStatus.OK:
            self.redeemed += 1
        log.info("redeem attempt: %s", status.value)
        return status


def make_handler(display: LiveDisplay) -> type[BaseHTTPRequestHandler]:
    """Build a request handler class bound to ``display``."""

    class Handler(BaseHTTPRequestHandler):
        server_version = "motion-qr"

        def log_message(self, fmt: str, *args: object) -> None:  # route to logging
            log.debug("%s - " + fmt, self.address_string(), *args)

        def _send_json(self, status: HTTPStatus, body: dict[str, object]) -> None:
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802 (http.server naming)
            if self.path in ("/", "/index.html"):
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(_PAGE)))
                self.end_headers()
                self.wfile.write(_PAGE)
            elif self.path == "/stream.mjpg":
                self._stream()
            elif self.path == "/health":
                self._send_json(HTTPStatus.OK, {"status": "ok", "redeemed": display.redeemed})
            else:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "not found"})

        def _stream(self) -> None:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            last = -1
            try:
                while not display._stop.is_set():
                    last, jpeg = display.wait_frame(last)
                    if not jpeg:
                        continue
                    self.wfile.write(
                        b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                        + str(len(jpeg)).encode()
                        + b"\r\n\r\n"
                        + jpeg
                        + b"\r\n"
                    )
            except (BrokenPipeError, ConnectionResetError):
                pass  # viewer closed the page

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/redeem":
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "not found"})
                return
            length = int(self.headers.get("Content-Length") or 0)
            if not 0 < length <= _MAX_BODY:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "missing or oversized body"})
                return
            try:
                body = json.loads(self.rfile.read(length))
                token = body.get("token") or parse_payload(str(body.get("payload", "")))
            except (ValueError, AttributeError):
                token = None
            if not isinstance(token, str) or not token:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "expected {'token': ...} or {'payload': 'MQ:...'}"})
                return
            status = display.redeem(token)
            code = HTTPStatus.OK if status is RedeemStatus.OK else HTTPStatus.CONFLICT
            self._send_json(code, {"status": status.value})

    return Handler


def serve(
    host: str = "127.0.0.1",
    port: int = 8000,
    config: EncoderConfig | None = None,
    ttl: float | None = 60.0,
) -> None:
    """Run the live display server until interrupted."""
    display = LiveDisplay(config or EncoderConfig(), ttl=ttl)
    display.start()
    httpd = ThreadingHTTPServer((host, port), make_handler(display))
    httpd.daemon_threads = True
    log.info("serving on http://%s:%d/", host, port)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
        display.stop()
