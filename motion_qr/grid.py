"""Module-grid resampling for noisy motion-derived QR images.

A pixel mask built from optical flow is noisy at module edges, and a few
wrong pixels inside a finder pattern can stop a QR detector from locking on
even when the data modules are almost perfect. Once the code's four corners
are known, we can do better than per-pixel thresholding:

1. Warp the *continuous* flow field into a square and average the flow over
   the centre of every module. One vote per module is far more reliable than
   one vote per pixel.
2. Overwrite the function patterns (finders, separators, timing and the
   alignment pattern) with their ideal shapes. They carry no data and are
   fixed by the QR specification, so repairing them is lossless, and it
   makes the detector's job trivial. Data errors are left to Reed-Solomon.
"""

from __future__ import annotations

from collections.abc import Iterable

import cv2
import numpy as np

#: Module counts of QR versions 1-3 (21, 25, 29), the sizes the encoder produces.
DEFAULT_SIZES: tuple[int, ...] = (21, 25, 29)
_CELL = 12  # pixels per module in the warped image


def resample_modules(field: np.ndarray, corners: np.ndarray, size: int) -> np.ndarray:
    """Average ``field`` over the centre of each module of a ``size x size`` grid.

    Args:
        field: Per-pixel signal, negative inside dark modules (e.g. vertical flow).
        corners: ``(4, 2)`` corner points of the code (TL, TR, BR, BL) in
            ``field`` coordinates, without the quiet zone.
        size: Number of modules per side.

    Returns:
        ``bool`` grid, ``True`` for dark modules.
    """
    side = size * _CELL
    dst = np.float32([[0, 0], [side, 0], [side, side], [0, side]])
    transform = cv2.getPerspectiveTransform(np.float32(corners).reshape(4, 2), dst)
    warped = cv2.warpPerspective(field.astype(np.float32), transform, (side, side), flags=cv2.INTER_LINEAR)
    lo, hi = _CELL // 4, _CELL - _CELL // 4  # ignore module borders
    cells = warped.reshape(size, _CELL, size, _CELL)[:, lo:hi, :, lo:hi].mean(axis=(1, 3))
    return cells < 0


def _finder() -> np.ndarray:
    f = np.ones((7, 7), dtype=bool)
    f[1:6, 1:6] = False
    f[2:5, 2:5] = True
    return f


def repair_function_patterns(grid: np.ndarray) -> np.ndarray:
    """Return a copy of ``grid`` with finder, separator, timing and alignment patterns redrawn.

    Supports versions 1-6 (one alignment pattern at most).
    """
    size = grid.shape[0]
    version = (size - 17) // 4
    if size != 17 + 4 * version or not 1 <= version <= 6:
        raise ValueError(f"unsupported QR size {size}")
    g = grid.copy()
    finder = _finder()
    for r, c in ((0, 0), (0, size - 7), (size - 7, 0)):
        # Separator: clear an 8x8 area (clipped to the grid), then draw the finder.
        r0, c0 = max(r - 1, 0), max(c - 1, 0)
        g[r0 : min(r + 8, size), c0 : min(c + 8, size)] = False
        g[r : r + 7, c : c + 7] = finder
    idx = np.arange(8, size - 8)
    g[6, idx] = idx % 2 == 0
    g[idx, 6] = idx % 2 == 0
    if version >= 2:
        center = size - 7
        align = np.ones((5, 5), dtype=bool)
        align[1:4, 1:4] = False
        align[2, 2] = True
        g[center - 2 : center + 3, center - 2 : center + 3] = align
    g[size - 8, 8] = True  # the "dark module", always set
    return g


def render_grid(grid: np.ndarray, module_px: int = 10, border: int = 4) -> np.ndarray:
    """Render a boolean module grid as a crisp black-on-white ``uint8`` image."""
    img = np.where(grid, 0, 255).astype(np.uint8)
    img = cv2.copyMakeBorder(img, border, border, border, border, cv2.BORDER_CONSTANT, value=255)
    return cv2.resize(img, None, fx=module_px, fy=module_px, interpolation=cv2.INTER_NEAREST)


def candidate_grids(
    field: np.ndarray, corners: np.ndarray, sizes: Iterable[int] = DEFAULT_SIZES
) -> Iterable[np.ndarray]:
    """Yield repaired, rendered grid images for each plausible size and orientation.

    Detectors do not always report the corner next to the missing finder
    pattern last, so every cyclic rotation of ``corners`` is tried; repair
    assumes finders at the top-left, top-right and bottom-left of the grid.
    """
    corners = np.float32(corners).reshape(4, 2)
    for size in sizes:
        for shift in range(4):
            rotated = np.roll(corners, -shift, axis=0)
            grid = repair_function_patterns(resample_modules(field, rotated, size))
            yield render_grid(grid)
