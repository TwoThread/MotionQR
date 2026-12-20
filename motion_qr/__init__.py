"""motion-qr: QR codes that exist only in motion.

Every individual frame of a motion-qr video is uniform random-dot noise. The
code is carried purely by the *direction* in which dots move: dots inside dark
QR modules drift one way, background dots drift the other way. The human visual
system groups dots that share a common fate, so the code pops out while the
video plays and vanishes as soon as it is paused.
"""

__version__ = "0.1.0"
