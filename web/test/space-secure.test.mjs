// Signed Space codes: what the server accepts, once, and what it refuses.
import assert from "node:assert/strict";
import { test } from "node:test";

import handler from "../api/token.js";
import { SPACE_TTL_SECONDS, issueSpaceCode, redeemSpaceCode, verifySpaceCode } from "../api/_space.js";
import { SpaceReader } from "../space/reader.js";
import { patterns, validId } from "../space/format.js";
import { DEFAULT, draw } from "../space/art.js";
import { grayscale } from "../js/common.js";

async function call(method, url, { body, authorization } = {}) {
  const res = { setHeader() {}, end(text) { this.body = JSON.parse(text); } };
  await handler({ method, url, body, headers: { authorization } }, res);
  return { code: res.statusCode, ...res.body };
}
const post = payload => call("POST", "/api/token", { body: { payload } });

test("a code is accepted once, and the display learns about it", async () => {
  const { payload, token } = await call("GET", "/api/token?format=space");
  assert.ok(validId(token));
  assert.equal((await call("GET", `/api/token?status=${payload}`)).used, false);
  assert.equal((await post(payload)).status, "ok");
  assert.equal((await post(payload)).status, "already_used");
  assert.equal((await call("GET", `/api/token?status=${payload}`)).used, true);
});

test("two scans at the same moment: only one wins", async () => {
  const { payload } = issueSpaceCode();
  const results = await Promise.all(Array.from({ length: 8 }, () => redeemSpaceCode(payload)));
  assert.equal(results.filter(r => r === "ok").length, 1);
});

test("changing any bit of a code breaks its signature", () => {
  const { token } = issueSpaceCode();
  for (let bit = 0; bit < 64; bit++) {
    const raw = Buffer.from(token, "hex");
    raw[bit >> 3] ^= 1 << (bit & 7);
    assert.equal(verifySpaceCode("SP:" + raw.toString("hex")), "unknown");
  }
});

test("other spellings and other formats are refused", async () => {
  const { token, payload } = issueSpaceCode();
  const nova = await call("GET", "/api/token?format=nova");
  for (const bad of [token, payload.toUpperCase(), payload + " ", "MQ:" + token, "SP:" + nova.token, "SP:0123456789abcdef", ""]) {
    assert.equal(verifySpaceCode(bad), "unknown", bad);
  }
  assert.equal((await post("MQ:" + token)).status, "unknown");
});

test("a code expires, and stays dead when its short time stamp comes round again", async () => {
  const now = 1_800_000_000_000;
  for (const start of [now, now + 1_015_000]) {
    const { payload } = issueSpaceCode(start);
    assert.equal(verifySpaceCode(payload, start + (SPACE_TTL_SECONDS - 1) * 1000), "ok");
    assert.equal(verifySpaceCode(payload, start + SPACE_TTL_SECONDS * 1000), "expired");
    assert.equal(await redeemSpaceCode(payload, start + SPACE_TTL_SECONDS * 1000), "expired");
    for (const rounds of [1, 2, 5]) assert.equal(verifySpaceCode(payload, start + rounds * 1024 * 1000), "unknown");
  }
});

test("with a screen key set, only a screen that has it gets codes", async () => {
  process.env.SCREEN_KEY = "test-screen-key";
  try {
    assert.equal((await call("GET", "/api/token?format=space")).code, 401);
    assert.equal((await call("GET", "/api/token?format=space", { authorization: "Bearer wrong" })).code, 401);
    const issued = await call("GET", "/api/token?format=space", { authorization: "Bearer test-screen-key" });
    assert.equal(issued.code, 200);
    assert.equal((await post(issued.payload)).status, "ok");
  } finally {
    delete process.env.SCREEN_KEY;
  }
});

test("the scanner reads the new code soon after the display swaps it", () => {
  const n = 480, codes = [issueSpaceCode().token, issueSpaceCode().token];
  const g = { canvas: { width: n }, createImageData: w => ({ width: w, data: new Uint8ClampedArray(4 * w * w) }), putImageData(image) { this.pixels = image.data; } };
  for (const swap of [0.1, 0.17, 0.3]) {
    // Four patterns are asked for so that the old code cannot finish first.
    const reader = new SpaceReader(4);
    let read = null;
    for (let i = 0; i < 60 && !read; i++) {
      draw(g, patterns(codes[Number(i / 30 >= swap)]), DEFAULT, 2 + i / 30);
      const result = reader.push(grayscale(g.pixels), n, i * 1000 / 30);
      if (result?.key) read = { key: result.key, t: i / 30 };
    }
    assert.equal(read?.key, codes[1]);
    assert.ok(read.t < swap + 1.2, `${swap}: ${read.t}`);
  }
});
