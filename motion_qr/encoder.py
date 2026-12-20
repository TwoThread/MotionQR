"""Motion-defined QR encoder: payload -> random-dot video."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from motion_qr.dots import DotLayer, composite_frame, dot_count
from motion_qr.qr import DEFAULT_BORDER, make_qr_mask
from motion_qr.video_io import write_h264


@dataclass(frozen=True)
class EncoderConfig:
    """Parameters controlling the generated video.

    Attributes:
        width: Frame width in pixels.
        height: Frame height in pixels.
        fps: Frames per second.
        duration: Video length in seconds.
        density: Fraction of the frame area covered by dots (0-1].
        dot_size: Side length of each square dot in pixels.
        speed: Dot speed in pixels per frame.
        lifetime: Frames before a dot respawns at a random place (0 = never).
        max_version: Highest QR version allowed.
        border: Quiet-zone width in modules.
        seed: Random seed for reproducible output (``None`` = random).
        crf: x264 quality setting (lower is better).
    """

    width: int = 720
    height: int = 720
    fps: float = 30.0
    duration: float = 6.0
    density: float = 0.12
    dot_size: int = 4
    speed: float = 3.0
    lifetime: int = 20
    max_version: int = 3
    border: int = DEFAULT_BORDER
    seed: int | None = None
    crf: int = 16

    @property
    def n_frames(self) -> int:
        """Total number of frames in the video."""
        return max(2, round(self.fps * self.duration))


#: Figure (dark module) dots move up, ground dots move down. The decoder
#: relies on this convention: negative vertical flow means "dark module".
FIGURE_DIRECTION = (0.0, -1.0)
GROUND_DIRECTION = (0.0, 1.0)


def generate_frames(payload: str, config: EncoderConfig) -> Iterator[np.ndarray]:
    """Yield the grayscale frames of a motion-defined QR video.

    Args:
        payload: Text or URL to encode.
        config: Rendering parameters.

    Yields:
        ``uint8`` frames of shape ``(height, width)``: white dots on black.
    """
    mask = make_qr_mask(
        payload, config.width, config.height, max_version=config.max_version, border=config.border
    )
    rng = np.random.default_rng(config.seed)
    count = dot_count(config.width, config.height, config.density, config.dot_size)

    def layer(direction: tuple[float, float]) -> DotLayer:
        velocity = (direction[0] * config.speed, direction[1] * config.speed)
        return DotLayer(config.width, config.height, count, velocity, config.lifetime, rng)

    figure = layer(FIGURE_DIRECTION)
    ground = layer(GROUND_DIRECTION)

    for _ in range(config.n_frames):
        yield composite_frame(figure, ground, mask, config.dot_size)
        figure.step()
        ground.step()


def encode(payload: str, output: str | Path, config: EncoderConfig | None = None) -> Path:
    """Render ``payload`` as a motion-defined QR video and write it to ``output``.

    Returns:
        The path of the written MP4 file.
    """
    config = config or EncoderConfig()
    output = Path(output)
    write_h264(
        generate_frames(payload, config),
        output,
        config.width,
        config.height,
        config.fps,
        crf=config.crf,
    )
    return output
