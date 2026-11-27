/* Quickcli.ps - the sound of the timeline: every audible clip (videos with sound, audio clips)
 * mixed at 48 kHz with its volume (and volume keyframes), fades, speed, and the track's mute.
 * The preview plays these mixes through Web Audio; the export encodes the very same mix. */
import { AudioReader, SR } from "./media.js";
import { end, mediaTime, mediaOf, trackOf, valueAt } from "./model.js";
import { clamp } from "./util.js";

export function audible(p, c, pool) {
  if (c.muted) return false;
  const tr = trackOf(p, c);
  if (!tr || tr.muted) return false;
  if (c.type !== "audio" && c.type !== "video") return false;
  const m = mediaOf(p, c);
  if (c.type === "audio") return !!(m && (!pool || (pool.get(m.id) && pool.get(m.id).at)));     // an AI sound still being made has no file yet
  return !!(m && m.hasAudio && (!pool || (pool.get(m.id) && pool.get(m.id).at)));
}

/** Gain of a clip at timeline time t (volume, its keyframes, fades in and out). */
export function gainAt(c, t) {
  const rel = t - c.start;
  let g = valueAt(c, "volume", rel, c.volume ?? 1);
  if (c.fadeIn > 0 && rel < c.fadeIn) g *= clamp(rel / c.fadeIn, 0, 1);
  if (c.fadeOut > 0 && rel > c.duration - c.fadeOut) g *= clamp((c.duration - rel) / c.fadeOut, 0, 1);
  return g;
}

export class Mixer {
  constructor(getProject, pool) { this.getProject = getProject; this.pool = pool; this.readers = new Map(); this.master = 1; }
  reader(c, m) {
    let r = this.readers.get(c.id);
    if (!r || r.media !== m.id) { if (r) r.r.close(); r = { r: new AudioReader(this.pool.get(m.id)), media: m.id }; this.readers.set(c.id, r); }
    return r.r;
  }
  /** n frames from timeline time t0: {L, R} */
  async mix(t0, n) {
    const p = this.getProject();
    const L = new Float32Array(n), R = new Float32Array(n);
    const t1 = t0 + n / SR;
    const jobs = [];
    for (const c of p.clips) {
      if (c.start >= t1 || end(c) <= t0 || !audible(p, c, this.pool)) continue;
      const m = mediaOf(p, c);
      const a = Math.max(t0, c.start), b = Math.min(t1, end(c));
      const i0 = Math.max(0, Math.round((a - t0) * SR)), cnt = Math.min(n - i0, Math.round((b - a) * SR));
      if (cnt <= 0) continue;
      const mt = mediaTime(c, a);
      if (mt >= m.duration) continue;
      // gain at 64-frame steps, linear in between
      const step = 64, gains = new Float32Array(Math.ceil(cnt / step) + 2);
      for (let k = 0; k < gains.length; k++) gains[k] = gainAt(c, a + (k * step) / SR) * this.master;
      const gain = (i) => { const k = i / step, j = k | 0; return gains[j] + (gains[j + 1] - gains[j]) * (k - j); };
      jobs.push(this.reader(c, m).mix(mt, cnt, c.speed || 1, L, R, i0, gain));
    }
    await Promise.all(jobs);
    // soft limit so that loud overlapping clips do not crackle
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      if (l > 0.95 || l < -0.95) L[i] = Math.tanh(l);
      if (r > 0.95 || r < -0.95) R[i] = Math.tanh(r);
    }
    return { L, R };
  }
  /** Forget readers of clips that no longer exist. */
  prune() {
    const ids = new Set(this.getProject().clips.map((c) => c.id));
    for (const [id, r] of this.readers) if (!ids.has(id)) { r.r.close(); this.readers.delete(id); }
  }
  async close() { for (const r of this.readers.values()) await r.r.close(); this.readers.clear(); }
}

/** Plays the mix in time with a clock, scheduling 0.1 s chunks a little ahead. */
export class AudioOut {
  constructor(mixer) {
    this.mixer = mixer;
    this.ctx = null; this.sources = new Set(); this.running = false; this.volume = 1;
  }
  context() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      try { this.ctx = new AC({ sampleRate: SR, latencyHint: "interactive" }); } catch (e) { this.ctx = new AC(); }
      this.gain = this.ctx.createGain(); this.gain.connect(this.ctx.destination);
    }
    return this.ctx;
  }
  /** Start playing from timeline time t. Returns the clock function. */
  async start(t) {
    this.stop();
    const ctx = this.context();
    if (ctx.state !== "running") { try { await ctx.resume(); } catch (e) {} }
    this.running = true;
    this.t0 = t; this.c0 = ctx.currentTime + 0.12; this.next = t; this.gen = (this.gen || 0) + 1;
    this.pump(this.gen);
  }
  now() { return this.ctx && this.running ? this.t0 + Math.max(0, this.ctx.currentTime - this.c0) : this.t0; }
  async pump(gen) {
    const CH = 0.1;
    while (this.running && gen === this.gen) {
      const ctx = this.ctx;
      const playing = this.now();
      if (this.next < playing + 0.02) this.next = playing + 0.05;            // fell behind: skip ahead
      if (this.next - playing > 0.35) { await new Promise((r) => setTimeout(r, 30)); continue; }
      const t = this.next;
      this.next += CH;
      let mix;
      try { mix = await this.mixer.mix(t, Math.round(CH * SR)); } catch (e) { console.warn(e); continue; }
      if (!this.running || gen !== this.gen) return;
      let silent = true;
      for (let i = 0; i < mix.L.length; i += 32) if (mix.L[i] || mix.R[i]) { silent = false; break; }
      if (silent) continue;
      const buf = ctx.createBuffer(2, mix.L.length, SR);
      buf.copyToChannel(mix.L, 0); buf.copyToChannel(mix.R, 1);
      const src = ctx.createBufferSource();
      src.buffer = buf; src.connect(this.gain);
      const at = this.c0 + (t - this.t0);
      if (at < ctx.currentTime) continue;
      src.start(at);
      this.sources.add(src);
      src.onended = () => this.sources.delete(src);
    }
  }
  /** Scrubbing: play ~80 ms of the mix at t, then the next bit, as long as the playhead keeps
   *  moving (silence ~150 ms after it stops). Called on every move; starts the loop once. */
  scrub(t) {
    this.scrubT = t; this.scrubMoved = performance.now();
    if (this.scrubbing) return;
    this.scrubbing = true;
    const ctx = this.context();
    if (ctx.state !== "running") ctx.resume().catch(() => {});      // still inside the pointer gesture
    this.scrubLoop(++this.scrubGen || (this.scrubGen = 1));
  }
  async scrubLoop(gen) {
    const CH = 0.08, FADE = Math.round(0.004 * SR), n = Math.round(CH * SR);
    let target = null, start = 0, endAt = 0;
    while (this.scrubbing && gen === this.scrubGen) {
      const ctx = this.ctx;
      if (performance.now() - this.scrubMoved > 150) { target = null; await new Promise((r) => setTimeout(r, 20)); continue; }
      // a new position: play from there; same position: carry on from the last bit
      if (this.scrubT !== target) { target = this.scrubT; start = target; } else start += CH;
      let mix;
      try { mix = await this.mixer.mix(start, n); } catch (e) { console.warn(e); await new Promise((r) => setTimeout(r, 20)); continue; }
      if (!this.scrubbing || gen !== this.scrubGen) return;
      for (let i = 0; i < FADE; i++) { const g = i / FADE; mix.L[i] *= g; mix.R[i] *= g; mix.L[n - 1 - i] *= g; mix.R[n - 1 - i] *= g; }
      const buf = ctx.createBuffer(2, n, SR);
      buf.copyToChannel(mix.L, 0); buf.copyToChannel(mix.R, 1);
      const src = ctx.createBufferSource();
      src.buffer = buf; src.connect(this.gain);
      const at = Math.max(ctx.currentTime + 0.01, endAt);
      src.start(at); endAt = at + CH;
      this.sources.add(src); src.onended = () => this.sources.delete(src);
      // the next bit is mixed shortly before this one ends
      const wait = (endAt - ctx.currentTime - 0.03) * 1000;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
  }
  scrubStop() {
    this.scrubbing = false; this.scrubGen = (this.scrubGen || 0) + 1;
    for (const s of this.sources) try { s.stop(); } catch (e) {}
    this.sources.clear();
  }
  stop() {
    this.running = false; this.gen = (this.gen || 0) + 1;
    for (const s of this.sources) try { s.stop(); } catch (e) {}
    this.sources.clear();
  }
  setVolume(v) { this.volume = v; if (this.gain) this.gain.gain.value = v; }
}
