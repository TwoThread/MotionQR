"""Single-use tokens that rotate every time one is redeemed.

The live server shows exactly one *active* token at a time, encoded as a
motion-defined QR code. Redeeming it marks it used and immediately issues a
fresh token, so every code on screen can be scanned successfully once. An
optional time-to-live also rotates a code that nobody scanned, so a code
photographed or recorded earlier goes stale on its own.
"""

from __future__ import annotations

import secrets
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum

#: Payload prefix; lets a scanner tell motion-qr tokens from arbitrary QR text.
TOKEN_PREFIX = "MQ:"
#: 12 random bytes -> 16 URL-safe characters (96 bits). With the prefix the
#: payload is 19 bytes, which fits QR version 3 at error correction H (24 bytes).
TOKEN_BYTES = 12


class RedeemStatus(str, Enum):
    """Outcome of a redeem attempt."""

    OK = "ok"
    ALREADY_USED = "already_used"
    EXPIRED = "expired"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class Token:
    """An issued token and its validity window."""

    value: str
    issued_at: float
    expires_at: float | None

    @property
    def payload(self) -> str:
        """Text to encode in the QR code."""
        return TOKEN_PREFIX + self.value


def parse_payload(payload: str) -> str | None:
    """Extract the token from a decoded QR payload, or ``None`` if it is not one."""
    if payload.startswith(TOKEN_PREFIX):
        return payload[len(TOKEN_PREFIX) :]
    return None


class TokenStore:
    """Thread-safe store of single-use tokens with exactly one active token.

    Args:
        ttl: Seconds before an unscanned token is replaced (``None`` = never).
        on_rotate: Called with the new active :class:`Token` after every
            rotation (redeem or expiry). Runs while the store's lock is held,
            so it must be quick and must not call back into the store.
        clock: Time source, injectable for tests.
    """

    def __init__(
        self,
        ttl: float | None = 60.0,
        on_rotate: Callable[[Token], None] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if ttl is not None and ttl <= 0:
            raise ValueError("ttl must be positive or None")
        self._ttl = ttl
        self._on_rotate = on_rotate
        self._clock = clock
        self._lock = threading.Lock()
        # Every token ever issued -> whether it was redeemed. Kept so that a
        # replayed code is reported as "already used" rather than "unknown".
        self._history: dict[str, bool] = {}
        self._active = self._issue()

    def _issue(self) -> Token:
        now = self._clock()
        token = Token(
            value=secrets.token_urlsafe(TOKEN_BYTES),
            issued_at=now,
            expires_at=None if self._ttl is None else now + self._ttl,
        )
        self._history[token.value] = False
        return token

    def _rotate(self) -> Token:
        self._active = self._issue()
        if self._on_rotate is not None:
            self._on_rotate(self._active)
        return self._active

    def _expire_if_due(self) -> None:
        exp = self._active.expires_at
        if exp is not None and self._clock() >= exp:
            self._rotate()

    @property
    def active(self) -> Token:
        """The token currently on display (rotating it first if it expired)."""
        with self._lock:
            self._expire_if_due()
            return self._active

    def tick(self) -> None:
        """Rotate the active token if its TTL has passed. Call periodically."""
        with self._lock:
            self._expire_if_due()

    def redeem(self, value: str) -> RedeemStatus:
        """Redeem ``value``; on success the active token rotates immediately."""
        with self._lock:
            self._expire_if_due()
            if value not in self._history:
                return RedeemStatus.UNKNOWN
            if self._history[value]:
                return RedeemStatus.ALREADY_USED
            if value != self._active.value:
                return RedeemStatus.EXPIRED  # issued, never used, rotated away
            self._history[value] = True
            self._rotate()
            return RedeemStatus.OK
