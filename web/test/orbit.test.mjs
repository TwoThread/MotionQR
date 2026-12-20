import { test } from "node:test";
import assert from "node:assert/strict";
import { CELLS, ANCHOR, phases, parsePhase, Reader, newId } from "../js/orbit/format.js";
import { readPhase } from "../js/orbit/reader.js";
import { seal, unseal } from "../js/orbit/vault.js";

const id = "4201fa3c81bccc55a4bed74b898742a0";
const [a, b] = phases(id);
test("Orbit needs both phases and tolerates quarter turns and reversed order", () => {
  const reader = new Reader();
  assert.equal(reader.push(parsePhase(b), 0), null);
  assert.equal(reader.push(parsePhase(b), 100), null);
  const rotated = a.map((_, i) => a[(i & ~31) + ((i + 8) % 32)]);
  assert.equal(reader.push(parsePhase(rotated), 900), id);
});
test("rejects corrupt cells, mixed IDs and stale frames", () => {
  const reader = new Reader();
  for (let i = 0; i < a.length; i++) {
    const changed = a.slice();
    changed[i] ^= 1;
    assert.equal(parsePhase(changed), null);
  }
  assert.equal(reader.push(parsePhase(a), 0), null);
  assert.equal(reader.push(parsePhase(b), 5000), null);
  assert.equal(reader.push(parsePhase(phases(newId())[0]), 5500), null);
  assert.equal(readPhase(new Uint8Array(480 ** 2), 480), null);
});
test("reader locates both patterns on an offset, rotated canvas", () => {
  const reader = new Reader();
  const size = 480;
  const results = [a, b].map((bits, phase) => {
    const gray = new Uint8Array(size ** 2).fill(20);
    function spot(x, y, r, color) {
      const cx = 221 + 0.4 * x - 0.06 * y, cy = 240 + 0.06 * x + 0.4 * y;
      for (let j = -16; j <= 16; j++) for (let k = -16; k <= 16; k++) {
        if (Math.hypot(j, k) <= r * 0.4) gray[(Math.round(cy) + j) * size + Math.round(cx) + k] = color;
      }
    }
    for (const x of [-ANCHOR, ANCHOR]) for (const y of [-ANCHOR, ANCHOR]) {
      spot(x, y, 35, 222);
      spot(x, y, 25, 15);
      spot(x, y, 13, 222);
    }
    CELLS.forEach(({ x, y }, i) => spot(x, y, 14, bits[i] ? 190 : 38));
    return reader.push(readPhase(gray, size), 800 * phase);
  });
  assert.deepEqual(results, [null, id]);
});
test("encrypted note requires its passphrase and matching ID", async () => {
  const password = "example test phrase only";
  const message = "A private note 🌊";
  const record = await seal(id, message, password);
  assert.ok(!JSON.stringify(record).includes(message));
  assert.equal(await unseal(id, record, password), message);
  await assert.rejects(unseal(id, record, "a different test phrase"));
  await assert.rejects(unseal(newId(), record, password));
});
