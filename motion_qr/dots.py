"""Random-dot layers and the motion-defined compositing step.

A naive random-dot kinematogram moves each dot according to the region it is
currently in. That leaks the shape: dots pile up or thin out where regions
with opposite motion meet, so a single frame shows density differences.

Instead we keep two independent, full-frame dot layers:

* a *figure* layer whose dots all move in direction A, and
* a *ground* layer whose dots all move in direction B.

Each layer on its own is spatially uniform at every instant (uniform spawn,
uniform wrap-around, uniform respawn). A frame shows figure dots whose centre
lies inside the mask and ground dots whose centre lies outside it. Because
both layers have the same density, dot size and colour, the composite is
statistically identical to one uniform layer. The shape only exists in the
temporal correlation: dots appear and disappear at the boundary (accretion and
deletion), and dots on either side move in opposite directions.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np


@dataclass
class DotLayer:
    """A set of dots that all share one velocity and wrap around the frame.

    Attributes:
        width: Frame width in pixels.
        height: Frame height in pixels.
        count: Number of dots in the layer.
        velocity: ``(vx, vy)`` in pixels per frame. Positive ``vy`` is down.
        lifetime: Frames a dot lives before respawning at a random position.
            ``0`` disables respawning (dots live forever).
        rng: Random generator used for spawning.
    """

    width: int
    height: int
    count: int
    velocity: tuple[float, float]
    lifetime: int
    rng: np.random.Generator
    positions: np.ndarray = field(init=False)
    ages: np.ndarray = field(init=False)

    def __post_init__(self) -> None:
        if self.count < 0:
            raise ValueError("count must be non-negative")
        self.positions = self._random_positions(self.count)
        # Stagger ages so respawns are spread evenly over time; otherwise the
        # whole field would re-randomise at once and flicker every `lifetime`.
        if self.lifetime > 0:
            self.ages = self.rng.integers(0, self.lifetime, size=self.count)
        else:
            self.ages = np.zeros(self.count, dtype=np.int64)

    def _random_positions(self, n: int) -> np.ndarray:
        return self.rng.uniform((0.0, 0.0), (self.width, self.height), size=(n, 2))

    def step(self) -> None:
        """Advance every dot by one frame (move, wrap, age, respawn)."""
        self.positions += np.asarray(self.velocity, dtype=float)
        self.positions[:, 0] %= self.width
        self.positions[:, 1] %= self.height
        if self.lifetime > 0:
            self.ages += 1
            expired = self.ages >= self.lifetime
            n_expired = int(expired.sum())
            if n_expired:
                self.positions[expired] = self._random_positions(n_expired)
                self.ages[expired] = 0


def dot_count(width: int, height: int, density: float, dot_size: int) -> int:
    """Number of dots that cover roughly ``density`` of the frame area."""
    if not 0.0 < density <= 1.0:
        raise ValueError(f"density must be in (0, 1], got {density}")
    return max(1, round(density * width * height / (dot_size * dot_size)))


def select_dots(layer: DotLayer, mask: np.ndarray, inside: bool) -> np.ndarray:
    """Return the positions of dots whose *centre* is inside (or outside) ``mask``.

    Selecting whole dots by their centre, rather than clipping dot pixels by
    the mask, avoids half-dots along module edges that would outline the code
    in a still frame.
    """
    xs = layer.positions[:, 0].astype(np.int64) % mask.shape[1]
    ys = layer.positions[:, 1].astype(np.int64) % mask.shape[0]
    hit = mask[ys, xs]
    return layer.positions[hit if inside else ~hit]


def render_dots(
    positions: np.ndarray,
    width: int,
    height: int,
    dot_size: int,
    dot_value: int = 255,
    background: int = 0,
) -> np.ndarray:
    """Rasterise square dots into a single-channel ``uint8`` frame.

    Dots wrap around the frame edges so a dot leaving one side re-enters on
    the other without being cut.
    """
    frame = np.full((height, width), background, dtype=np.uint8)
    if len(positions) == 0:
        return frame
    half = dot_size // 2
    offsets = np.arange(dot_size) - half
    cx = np.rint(positions[:, 0]).astype(np.int64)
    cy = np.rint(positions[:, 1]).astype(np.int64)
    xs = (cx[:, None, None] + offsets[None, None, :]) % width
    ys = (cy[:, None, None] + offsets[None, :, None]) % height
    xs, ys = np.broadcast_arrays(xs, ys)
    frame[ys.ravel(), xs.ravel()] = dot_value
    return frame


def composite_frame(
    figure: DotLayer,
    ground: DotLayer,
    mask: np.ndarray,
    dot_size: int,
    dot_value: int = 255,
    background: int = 0,
) -> np.ndarray:
    """Compose one motion-defined frame from the figure and ground layers."""
    height, width = mask.shape
    positions = np.concatenate(
        [select_dots(figure, mask, inside=True), select_dots(ground, mask, inside=False)]
    )
    return render_dots(positions, width, height, dot_size, dot_value, background)
