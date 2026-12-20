"""Dense optical-flow accumulation.

Each frame pair gives a noisy estimate of where dots moved. Summing the
vertical flow component over many pairs averages that noise out: pixels in
figure regions consistently move up (negative ``dy``), background pixels move
down (positive ``dy``).
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass

import cv2
import numpy as np


@dataclass(frozen=True)
class FlowParams:
    """Parameters for ``cv2.calcOpticalFlowFarneback`` and accumulation.

    Small windows and a single pyramid level work best: the encoder's motion
    is only a few pixels per frame, and large windows straddle module
    boundaries where figure and ground move in opposite directions, which
    rounds off module corners. Raise ``levels`` for fast dot speeds or
    shaky webcam footage. ``clip`` bounds a single pair's contribution so a
    few wild flow vectors (e.g. at respawns) cannot dominate the sum.
    """

    pyr_scale: float = 0.5
    levels: int = 1
    winsize: int = 7
    iterations: int = 3
    poly_n: int = 5
    poly_sigma: float = 1.2
    clip: float = 8.0


def vertical_flow(prev: np.ndarray, curr: np.ndarray, params: FlowParams = FlowParams()) -> np.ndarray:
    """Vertical component of dense Farneback flow from ``prev`` to ``curr``.

    Args:
        prev: Grayscale ``uint8`` frame at time t.
        curr: Grayscale ``uint8`` frame at time t+1.
        params: Farneback parameters.

    Returns:
        ``float32`` array of per-pixel vertical displacement (positive = down).
    """
    flow = cv2.calcOpticalFlowFarneback(
        prev,
        curr,
        None,
        params.pyr_scale,
        params.levels,
        params.winsize,
        params.iterations,
        params.poly_n,
        params.poly_sigma,
        0,
    )
    return np.clip(flow[..., 1], -params.clip, params.clip)


class FlowAccumulator:
    """Running sum of vertical flow over consecutive frame pairs.

    Feed frames one at a time with :meth:`push`. ``decay`` < 1 turns the sum
    into an exponential moving average, which is what live webcam mode wants
    so that the estimate follows a moving phone screen.
    """

    def __init__(self, params: FlowParams = FlowParams(), decay: float = 1.0) -> None:
        if not 0.0 < decay <= 1.0:
            raise ValueError("decay must be in (0, 1]")
        self.params = params
        self.decay = decay
        self.total: np.ndarray | None = None
        self.pairs = 0
        self._prev: np.ndarray | None = None

    def push(self, frame: np.ndarray) -> None:
        """Add a grayscale frame; accumulates flow from the previous frame."""
        if self._prev is not None and self._prev.shape != frame.shape:
            self.reset()  # resolution changed (e.g. camera reconfigured)
        if self._prev is not None:
            dy = vertical_flow(self._prev, frame, self.params)
            self.total = dy if self.total is None else self.total * self.decay + dy
            self.pairs += 1
        self._prev = frame

    def reset(self) -> None:
        """Forget all accumulated flow."""
        self.total = None
        self.pairs = 0
        self._prev = None


def accumulate_vertical_flow(frames: Iterable[np.ndarray], params: FlowParams = FlowParams()) -> np.ndarray:
    """Sum vertical flow over all consecutive pairs in ``frames``.

    Raises:
        ValueError: If fewer than two frames are given, since motion cannot be
            measured from a single still image.
    """
    acc = FlowAccumulator(params)
    for frame in frames:
        acc.push(frame)
    if acc.total is None:
        raise ValueError("at least two frames are needed to measure motion")
    return acc.total
