"""Motion-defined QR encoder: payload -> random-dot video."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from math import isfinite
from pathlib import Path
from tempfile import TemporaryDirectory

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

    def validate_video(self) -> None:
        """Reject invalid file-encoding settings before rendering any frames."""
        for name in ("width", "height", "dot_size", "fps", "duration", "speed"):
            value = getattr(self, name)
            if not isfinite(value) or value <= 0:
                raise ValueError(f"{name.replace('_', '-')} must be finite and positive")
        if self.lifetime < 0:
            raise ValueError("lifetime must be non-negative")
        if not 0 <= self.crf <= 51:
            raise ValueError("crf must be in 0..51")

    @property
    def n_frames(self) -> int:
        """Total number of frames in the video."""
        return max(2, round(self.fps * self.duration))


#: Figure (dark module) dots move up, ground dots move down. The decoder
#: relies on this convention: negative vertical flow means "dark module".
FIGURE_DIRECTION = (0.0, -1.0)
GROUND_DIRECTION = (0.0, 1.0)


class MotionField:
    """Persistent figure/ground dot layers that render one frame at a time.

    The QR mask can be swapped at any moment with :meth:`set_payload`. The
    dots themselves keep moving without a jump, only the region that moves
    up changes, so a live display can rotate codes seamlessly.
    """

    def __init__(self, payload: str, config: EncoderConfig) -> None:
        self.config = config
        rng = np.random.default_rng(config.seed)
        count = dot_count(config.width, config.height, config.density, config.dot_size)

        def layer(direction: tuple[float, float]) -> DotLayer:
            velocity = (direction[0] * config.speed, direction[1] * config.speed)
            return DotLayer(config.width, config.height, count, velocity, config.lifetime, rng)

        self._figure = layer(FIGURE_DIRECTION)
        self._ground = layer(GROUND_DIRECTION)
        self.mask = self._make_mask(payload)

    def _make_mask(self, payload: str) -> np.ndarray:
        c = self.config
        return make_qr_mask(payload, c.width, c.height, max_version=c.max_version, border=c.border)

    def set_payload(self, payload: str) -> None:
        """Encode a new payload from the next frame on."""
        self.mask = self._make_mask(payload)

    def next_frame(self) -> np.ndarray:
        """Render the current frame, then advance both layers by one step."""
        frame = composite_frame(self._figure, self._ground, self.mask, self.config.dot_size)
        self._figure.step()
        self._ground.step()
        return frame


def generate_frames(payload: str, config: EncoderConfig) -> Iterator[np.ndarray]:
    """Yield the grayscale frames of a motion-defined QR video.

    Args:
        payload: Text or URL to encode.
        config: Rendering parameters.

    Yields:
        ``uint8`` frames of shape ``(height, width)``: white dots on black.
    """
    # Validate the payload before opening the writer, but render frames lazily.
    field = MotionField(payload, config)
    return (field.next_frame() for _ in range(config.n_frames))


def encode(payload: str, output: str | Path, config: EncoderConfig | None = None) -> Path:
    """Render ``payload`` as a motion-defined QR video and write it to ``output``.

    Returns:
        The path of the written MP4 file.
    """
    config = config or EncoderConfig()
    config.validate_video()
    output = Path(output)
    frames = generate_frames(payload, config)
    output.parent.mkdir(parents=True, exist_ok=True)
    # Keep the previous video intact if rendering or writing fails. A sibling
    # directory keeps the final rename on the same filesystem.
    with TemporaryDirectory(dir=output.parent) as tmp:
        video = Path(tmp) / output.name
        write_h264(frames, video, config.width, config.height, config.fps, crf=config.crf)
        if video.stat().st_size == 0:
            raise OSError(f"encoder produced an empty video for {output}")
        video.replace(output)
    return output
