// Keeps a signed, single-use code on the screen. The server makes every code;
// this page only shows it, asks whether it was used, and swaps in the next
// one when it was or shortly before it expires.

const POLL_MS = 350;
const EARLY_MS = 4000; // stop showing a code this long before it expires
const RETRY_MS = 2000;

export class SecureCodes {
  /**
   * `show(token)` draws a code (null: nothing to show). `report(event)` tells
   * the page what happened: "ready", "scanned", "expired", "offline" or
   * "key" (the server wants a screen key). `key()` returns the screen key.
   */
  constructor({ show, report, key }) {
    Object.assign(this, { show, report, key });
    this.run = null;
  }

  start() {
    this.stop();
    const run = { control: new AbortController(), code: null, scans: 0, timer: null };
    this.run = run;
    this.next(run, "ready");
  }

  stop() {
    if (!this.run) return;
    this.run.control.abort();
    clearTimeout(this.run.timer);
    this.run = null;
    this.show(null);
  }

  get secondsLeft() {
    const code = this.run?.code;
    return code ? Math.max(0, Math.ceil((code.until - performance.now()) / 1000)) : null;
  }

  async next(run, reason) {
    try {
      const key = this.key();
      const asked = performance.now();
      const res = await fetch("/api/token?format=space", {
        cache: "no-store", signal: run.control.signal, headers: key ? { Authorization: "Bearer " + key } : {}
      });
      if (this.run !== run) return;
      if (res.status === 401) {
        run.code = null;
        this.show(null);
        return this.report("key", run);
      }
      if (!res.ok) throw new Error("HTTP " + res.status);
      const { token, payload, expiresIn, demo } = await res.json();
      if (this.run !== run) return;
      run.code = { payload, until: asked + expiresIn - EARLY_MS };
      run.demo = demo;
      this.show(token);
      this.report(reason, run);
      run.timer = setTimeout(() => this.poll(run), POLL_MS);
    } catch {
      if (this.run !== run) return;
      run.code = null;
      this.show(null);
      this.report("offline", run);
      run.timer = setTimeout(() => this.next(run, "ready"), RETRY_MS);
    }
  }

  async poll(run) {
    const { code } = run;
    if (performance.now() >= code.until) return this.next(run, "expired");
    try {
      const res = await fetch("/api/token?status=" + encodeURIComponent(code.payload), { cache: "no-store", signal: run.control.signal });
      const { used } = await res.json();
      if (this.run !== run) return;
      if (used) {
        run.scans++;
        return this.next(run, "scanned");
      }
    } catch {
      if (this.run !== run) return;
    }
    run.timer = setTimeout(() => this.poll(run), POLL_MS);
  }
}
