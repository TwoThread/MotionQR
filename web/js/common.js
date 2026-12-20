// Helpers shared by the display and scanner pages.

/**
 * Grab the centre square of `source` (video or canvas), scaled to n x n, as
 * RGBA bytes. `crop` is the fraction of the shorter side to keep.
 */
export function framePixels(source, scratch, n, crop = 1) {
  const w = source.videoWidth || source.width;
  const h = source.videoHeight || source.height;
  const side = Math.min(w, h) * crop;
  if (scratch.width !== n) {
    scratch.width = n;
    scratch.height = n;
  }
  const g = scratch.getContext("2d", { willReadFrequently: true });
  g.drawImage(source, (w - side) / 2, (h - side) / 2, side, side, 0, 0, n, n);
  return g.getImageData(0, 0, n, n).data;
}

export function framesToGray(source, scratch, n, crop = 1) {
  return grayscale(framePixels(source, scratch, n, crop));
}

export function grayscale(data) {
  const gray = new Uint8Array(data.length / 4);
  for (let i = 0; i < gray.length; i++) {
    const o = i * 4;
    gray[i] = (data[o] * 77 + data[o + 1] * 150 + data[o + 2] * 29) >> 8;
  }
  return gray;
}

/** POST a scanned payload; resolves to ok | already_used | expired | unknown | error. */
export async function redeem(payload) {
  try {
    const res = await fetch("/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payload }),
    });
    if (!res.ok) return "error";
    return (await res.json()).status;
  } catch {
    return "error";
  }
}

export const STATUS_TEXT = {
  ok: ["✓ קוד תקף! נוצל עכשיו, והמסך יחליף קוד", "ok"],
  already_used: ["✗ הקוד הזה כבר נוצל", "bad"],
  expired: ["✗ פג התוקף של הקוד", "warn"],
  unknown: ["✗ קוד לא מוכר", "bad"],
  error: ["שגיאת רשת, נסה שוב", "warn"],
};
