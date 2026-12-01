// Canvas stills: what a frame shows when it isn't running live. Each is a JPEG of the
// frame's exact state from a warm headless page, plus ~320px and ~960px wide copies
// (downscaled in that same browser, so no image library). The canvas asks for the size
// that matches the frame's width on screen.
export const STILL_WIDTHS = [320, 960];

export class Stills {
  constructor({ store, pool, frameUrl, sigOf, sendEvent }) {
    Object.assign(this, { store, pool, frameUrl, sigOf, sendEvent });
    this.snaps = new Map(); // frameId -> { sig, rev, full, type, sizes: {320, 960}, v, pending }
    this.rev = 0;
    this.interest = new Set();
    this.onShot = []; // (frame, still, before) after a new still lands; before is the one it replaced
    this.onCodeChange = [];
  }

  #frame(id) { return this.store.board.frames.find((x) => x.id === id); }

  // force: take a new still even when the current one looks fresh (after the page reloaded).
  refresh(f, { force = false } = {}) {
    const s = this.snaps.get(f.id) ?? { v: 0, sizes: {} };
    this.snaps.set(f.id, s);
    if (s.pending) return force ? s.pending.then(() => this.refresh(f, { force })) : s.pending;
    const startRev = this.rev;
    s.pending = this.pool.run(async () => {
      const cur = this.#frame(f.id);
      if (!cur) return;
      const url = this.frameUrl(cur);
      const sig = this.sigOf(url, cur);
      if (!force && s.full && s.sig === sig && s.rev === this.rev) return;
      const full = await this.pool.screenshot(cur.id, url, cur, { type: 'jpeg', quality: 72 });
      const sizes = await this.#scale(full, 'image/jpeg');
      const before = { sig: s.sig, rev: s.rev, full: s.full, sizes: s.sizes };
      Object.assign(s, { sig, rev: startRev, full, type: 'image/jpeg', sizes, v: s.v + 1 });
      this.sendEvent('snap', { id: cur.id, v: s.v });
      for (const fn of this.onShot) {
        try { await fn(cur, s, before); } catch (e) { console.error('still hook', e); }
      }
    }).catch(() => {}).finally(() => { s.pending = null; });
    return s.pending;
  }

  async #scale(buf, type) {
    try {
      const out = await this.pool.downscale(buf, STILL_WIDTHS, type);
      return Object.fromEntries(STILL_WIDTHS.map((w, i) => [w, out[i]]).filter(([, b]) => b));
    } catch { return {}; }
  }

  // A state we already have pixels for (an agent just captured it).
  seed(frame, png) {
    const s = { sig: this.sigOf(this.frameUrl(frame), frame), rev: this.rev, full: png, type: 'image/png', sizes: {}, v: 1 };
    this.snaps.set(frame.id, s);
    this.#scale(png, 'image/png').then((sizes) => { s.sizes = sizes; s.v += 1; this.sendEvent('snap', { id: frame.id, v: s.v }); });
  }

  forget(id) { this.snaps.delete(id); }

  // Code changed: stills the canvas is showing get refreshed first.
  codeChanged() {
    this.rev += 1;
    for (const fn of this.onCodeChange) {
      try { fn(); } catch (e) { console.error('code change hook', e); }
    }
    for (const id of this.interest) {
      const f = this.#frame(id);
      if (f && this.snaps.get(id)?.full) this.refresh(f);
    }
  }

  versions() { return Object.fromEntries([...this.snaps].filter(([, v]) => v.v).map(([k, v]) => [k, v.v])); }

  #pick(s, w) {
    const want = Number(w);
    if (want && s.sizes) {
      const fit = STILL_WIDTHS.find((x) => x >= want && s.sizes[x]);
      if (fit) return { buf: s.sizes[fit], type: 'image/jpeg' };
    }
    return { buf: s.full, type: s.type ?? 'image/jpeg' };
  }

  // With wait false, a still that doesn't exist yet returns null at once (rendering starts;
  // a 'snap' event follows). The canvas uses that so pending stills never hold one of the
  // browser's six connections to this host.
  async get(id, w, { wait = true } = {}) {
    const f = this.store.frame(id);
    const s = this.snaps.get(f.id);
    if (s?.full) {
      const fresh = s.sig === this.sigOf(this.frameUrl(f), f) && s.rev === this.rev;
      if (!fresh) this.refresh(f); // stale-while-revalidate
      return this.#pick(s, w);
    }
    if (!wait) { this.refresh(f); return null; }
    await this.refresh(f);
    const now = this.snaps.get(f.id);
    if (!now?.full) throw new Error('Snapshot failed');
    return this.#pick(now, w);
  }
}
