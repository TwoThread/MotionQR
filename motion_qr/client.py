"""Client for the live server's redeem endpoint."""

from __future__ import annotations

import json
import urllib.error
import urllib.request


def redeem(url: str, payload: str, timeout: float = 5.0) -> str:
    """POST a decoded payload to ``url`` and return the server's status string.

    Args:
        url: Redeem endpoint, e.g. ``http://127.0.0.1:8000/redeem``.
        payload: The decoded QR text (``MQ:<token>``).
        timeout: Network timeout in seconds.

    Returns:
        ``"ok"``, ``"already_used"``, ``"expired"`` or ``"unknown"`` as reported
        by the server, or ``"error: ..."`` if the request itself failed.
    """
    request = urllib.request.Request(
        url,
        data=json.dumps({"payload": payload}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return str(json.load(response).get("status", "error: no status"))
    except urllib.error.HTTPError as exc:  # 409 carries a normal status body
        try:
            return str(json.load(exc).get("status") or f"error: HTTP {exc.code}")
        except ValueError:
            return f"error: HTTP {exc.code}"
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        return f"error: {exc}"
