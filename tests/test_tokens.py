"""Single-use token store behaviour."""

from __future__ import annotations

import pytest

from motion_qr.qr import make_qr_matrix
from motion_qr.tokens import RedeemStatus, Token, TokenStore, parse_payload


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_token_payload_fits_small_qr() -> None:
    payload = TokenStore().active.payload
    assert parse_payload(payload) is not None
    assert make_qr_matrix(payload, max_version=3) is not None  # raises if too large


def test_redeem_once_then_rotates() -> None:
    rotated: list[Token] = []
    store = TokenStore(on_rotate=rotated.append)
    first = store.active
    assert store.redeem(first.value) is RedeemStatus.OK
    assert store.active.value != first.value
    assert rotated == [store.active]


def test_replay_is_rejected() -> None:
    store = TokenStore()
    token = store.active.value
    assert store.redeem(token) is RedeemStatus.OK
    assert store.redeem(token) is RedeemStatus.ALREADY_USED


def test_unknown_token() -> None:
    assert TokenStore().redeem("not-a-token") is RedeemStatus.UNKNOWN


def test_ttl_expiry_rotates_and_rejects_old_code() -> None:
    clock = FakeClock()
    store = TokenStore(ttl=10, clock=clock)
    old = store.active.value
    clock.now += 11
    store.tick()
    assert store.active.value != old
    assert store.redeem(old) is RedeemStatus.EXPIRED


def test_no_ttl_never_expires() -> None:
    clock = FakeClock()
    store = TokenStore(ttl=None, clock=clock)
    token = store.active.value
    clock.now += 10**6
    assert store.redeem(token) is RedeemStatus.OK


def test_invalid_ttl() -> None:
    with pytest.raises(ValueError):
        TokenStore(ttl=0)


def test_parse_payload_rejects_foreign_codes() -> None:
    assert parse_payload("https://example.com") is None
