// node lab/run.mjs fuzz '{"batch":"/lab/out/fuzz-db/batch.json"}'
// Runs a batch of fuzzed rules (lab/fuzz-worker.ts writes the batch and reads the result): each from its relaxed rest,
// perturbed (noise, smooth noise or spots), screened (blown up, flat, white noise: dropped), its speed measured, and for
// the keepers a short clip's frames saved (every reagent in a colour of its own, at a steps/frame that shows it moving)
// to lab/out/fuzz/<id>/f0000.jpg…, after an intro of its start (Dan, 2026-12-02: keep the frames from the start that
// were thrown away, and not sped up): the warm-up and probe again from the same seed, at the clip's steps/frame, all of
// them (Dan, the same day: no jump from the start to well on; slow ones get a long intro, 2400 frames at 1 step/frame)
import type { RuleDef } from '../src/rule';
import { makeLab, gpu, log, type Lab } from './lab';
import { grey, morph } from './fuzz/morph';
import { ALIAS, FLICKER, interest } from './fuzz/interest';
import { small, flicker } from './fuzz/flicker';
import { endMove, recur } from './fuzz/motion';

// (frames, seed, hue: a longer run of a kept clip, Dan's ⏩ longer: from its seed, in its colours)
// (psi: a complex field's two reagents, for gnoise's amplitude and phase)
interface Item { id: string; rule: RuleDef; init: 'noise' | 'smooth' | 'spots' | 'soup' | 'gnoise' | 'gsoup' | 'own'; psi?: [number, number]; spot: [number, number]; spot2?: [number, number]; frames?: number; seed?: number; walls?: boolean; hue?: number; warm?: number; alias?: number }
const N = 256, WARM = 2000, PROBE = 400, FRAMES = 120;

type Stats = { mean: number; std: number; rough: number; finite: boolean; big: boolean; lo: number; hi: number }[];
function stats(st: Float32Array, S4: number, R: number): Stats {
  return Array.from({ length: R }, (_, r) => {
    let s = 0, s2 = 0, n = 0, d = 0, finite = true, big = false;
    const v: number[] = [];
    for (let i = 0; i < N * N; i += 3) {
      const x = st[i * S4 + r];
      if (!Number.isFinite(x)) { finite = false; continue; }
      if (Math.abs(x) > 1e6) big = true;
      s += x; s2 += x * x; n++;
      const xr = st[(i - (i % N) + ((i % N) + 1) % N) * S4 + r];
      if (Number.isFinite(xr)) d += Math.abs(x - xr);
      if (i % 9 === 0) v.push(x);
    }
    const mean = s / Math.max(1, n), std = Math.sqrt(Math.max(0, s2 / Math.max(1, n) - mean * mean));
    v.sort((a, b) => a - b);
    return { mean, std, rough: d / Math.max(1, n) / (std + 1e-12), finite, big, lo: v[Math.floor(v.length * 0.02)] ?? 0, hi: v[Math.floor(v.length * 0.98)] ?? 1 };
  });
}
const flat = (x: Stats[number]) => x.std < 1e-5 * (1 + Math.abs(x.mean));
/** How much of a field's detail is at the grid's own scale (Dan, 2026-12-02: aliasy fronts): per live reagent, what's
 * left after a 4-neighbour average over the gradient's energy, ~sin²(π/λ)/4 for waves λ cells long (0.25 at 2, 0.125
 * at 4, 0.024 at 10); the worst reagent's. Mostly a numerical instability, bounded by a clamp or a tanh. */
function alias(st: Float32Array<ArrayBufferLike>, S4: number, rs: number[]) {
  let worst = 0;
  for (const r of rs) {
    let h = 0, g = 0;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const at = (dx: number, dy: number) => st[(((y + dy + N) % N) * N + ((x + dx + N) % N)) * S4 + r];
      const c = at(0, 0), e = at(1, 0), n = at(0, 1), m = (e + at(-1, 0) + n + at(0, -1)) / 4;
      h += (c - m) ** 2; g += (e - c) ** 2 + (n - c) ** 2;
    }
    if (g > 1e-12) worst = Math.max(worst, h / g);
  }
  return worst;
}

function change(a: Float32Array, b: Float32Array, S4: number, R: number, s: Stats) {
  let worst = 0;
  for (let r = 0; r < R; r++) {
    if (flat(s[r])) continue;
    let d = 0;
    for (let i = 0; i < N * N; i += 3) d += Math.abs(a[i * S4 + r] - b[i * S4 + r]);
    worst = Math.max(worst, d / (N * N / 3) / (s[r].std + 1e-12));
  }
  return worst;
}

// a seeded random, so a rule's start can be made again
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
// smooth gradient (Perlin) noise wrapping on the N grid: octaves of period 64, 32, 16 at halving weight, then
// rank-remapped to an even 0-1 (its raw values bunch in the middle), so a start uses its whole range evenly
function gnoise(rnd: () => number): Float32Array {
  const out = new Float32Array(N * N);
  for (const [P, w] of [[64, 1], [32, 0.5], [16, 0.25]] as const) {
    const G = N / P, ang = Array.from({ length: G * G }, () => rnd() * 2 * Math.PI);
    const dot = (gx: number, gy: number, dx: number, dy: number) => { const a = ang[((gy + G) % G) * G + ((gx + G) % G)]; return Math.cos(a) * dx + Math.sin(a) * dy; };
    const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const fx = x / P, fy = y / P, gx = Math.floor(fx), gy = Math.floor(fy), dx = fx - gx, dy = fy - gy, u = fade(dx), v = fade(dy);
      const a = dot(gx, gy, dx, dy) + u * (dot(gx + 1, gy, dx - 1, dy) - dot(gx, gy, dx, dy));
      const b = dot(gx, gy + 1, dx, dy - 1) + u * (dot(gx + 1, gy + 1, dx - 1, dy - 1) - dot(gx, gy + 1, dx, dy - 1));
      out[y * N + x] += w * (a + v * (b - a));
    }
  }
  const idx = Array.from(out.keys()).sort((i, j) => out[i] - out[j]), eq = new Float32Array(N * N);
  idx.forEach((i, k) => (eq[i] = (k + 0.5) / idx.length));
  return eq;
}
// (own: one of rdui's rules from its own start, its overlays, with white noise on it as noise's)
async function perturb(l: Lab, it: Item, seed: number) {
  const { state, params } = await l.sim.readRegion(0, 0, N, N);
  const S4 = l.layout.S * 4, R = it.rule.reagents.length, rest = l.rule.rest, rnd = rng(seed);
  const amp = rest.map((x) => 0.05 * Math.max(0.2, Math.abs(x)));
  if (it.init === 'spots') {
    const [r, val] = it.spot;
    for (let k = 0; k < 16; k++) {
      const cx = rnd() * N, cy = rnd() * N, rad = 3 + rnd() * 9;
      for (let y = Math.floor(cy - rad); y <= cy + rad; y++) for (let x = Math.floor(cx - rad); x <= cx + rad; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > rad * rad) continue;
        // soupy: random density inside (Lenia's creatures come out of soups)
        state[(((y % N) + N) % N * N + ((x % N) + N) % N) * S4 + r] = val * (0.3 + 0.7 * rnd());
      }
    }
  }
  if (it.init === 'soup') {
    // a soup: about 40% of 16-cell blocks filled with random density (Lenia-style)
    const [r, val] = it.spot;
    for (let by = 0; by < N; by += 16) for (let bx = 0; bx < N; bx += 16) {
      if (rnd() > 0.4) continue;
      for (let y = by; y < by + 16; y++) for (let x = bx; x < bx + 16; x++) state[(y * N + x) * S4 + r] = val * rnd() * 1.25;
    }
  }
  if (it.init === 'gsoup') {
    // the soup from gradient noise (Dan, 2026-12-03: the blocks looked low-fi): soft-edged patches over ~40% of the
    // field (where one noise is in its top 40%), filled with another to 0-1.25× the spot value
    const [r, val] = it.spot, A = gnoise(rnd), B = gnoise(rnd);
    for (let i = 0; i < N * N; i++) { const t = Math.min(1, Math.max(0, (A[i] - 0.58) / 0.1)); state[i * S4 + r] = val * 1.25 * B[i] * t * t * (3 - 2 * t); }
  }
  if (it.init === 'gnoise') {
    // (a complex field: amplitude 0.6-1.4× its rest's, phase two turns over the noise's range; else the spot reagent
    // over 0-1.25× its value)
    const A = gnoise(rnd), Ph = it.psi ? gnoise(rnd) : A;
    if (it.psi) {
      const [ip, iq] = it.psi, r0 = Math.hypot(rest[ip], rest[iq]) || 1;
      for (let i = 0; i < N * N; i++) { const a = r0 * (0.6 + 0.8 * A[i]), ph = 4 * Math.PI * Ph[i]; state[i * S4 + ip] = a * Math.cos(ph); state[i * S4 + iq] = a * Math.sin(ph); }
    } else { const [r, val] = it.spot; for (let i = 0; i < N * N; i++) state[i * S4 + r] = val * 1.25 * A[i]; }
  }
  if (it.spot2) {
    // and a second species' spots on it (solitons in Smoke)
    const [r, val] = it.spot2;
    for (let k = 0; k < 24; k++) {
      const cx = rnd() * N, cy = rnd() * N, rad = 3 + rnd() * 3;
      for (let y = Math.floor(cy - rad); y <= cy + rad; y++) for (let x = Math.floor(cx - rad); x <= cx + rad; x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= rad * rad) state[(((y % N) + N) % N * N + ((x % N) + N) % N) * S4 + r] = val;
    }
  }
  // walls (a still w, for the Smoke with solitons rules that had them): a few soft-edged discs and bars
  const iw = it.walls ? it.rule.reagents.indexOf('w') : -1;
  if (iw >= 0) {
    const sh = Array.from({ length: 7 }, (_, k) => ({ bar: k >= 4, cx: rnd() * N, cy: rnd() * N, r: 6 + rnd() * 8, ang: rnd() * Math.PI, len: 30 + rnd() * 60 }));
    for (let i = 0; i < N * N; i++) {
      const x = i % N, y = (i - x) / N;
      let d = Infinity;
      for (const s of sh) {
        let dx = x - s.cx, dy = y - s.cy;
        dx -= N * Math.round(dx / N); dy -= N * Math.round(dy / N);
        if (!s.bar) d = Math.min(d, Math.hypot(dx, dy) - s.r);
        else { const c = Math.cos(s.ang), sn = Math.sin(s.ang), t = Math.max(-s.len / 2, Math.min(s.len / 2, dx * c + dy * sn)); d = Math.min(d, Math.hypot(dx - t * c, dy - t * sn) - 2.5); }
      }
      state[i * S4 + iw] = 0.5 - 0.5 * Math.tanh(d / 1.5);
    }
  }
  // smooth: a few wrapping waves of random direction; noise (and on spots too): white
  const waves = Array.from({ length: 6 }, () => ({ kx: Math.floor(rnd() * 9) - 4, ky: Math.floor(rnd() * 9) - 4, ph: rnd() * 6.283 }));
  for (let i = 0; i < N * N; i++) {
    const x = i % N, y = (i - x) / N;
    for (let r = 0; r < Math.min(R, rest.length); r++) {
      if (r === iw) continue;
      if (it.rule.reagents[r].startsWith('hz')) {
        // a patchy medium: smooth waves, 0-1
        let h = 0;
        for (const w of waves) h += Math.sin((2 * Math.PI * (w.kx * x + w.ky * y)) / N + w.ph * 1.7 + r);
        state[i * S4 + r] = 0.5 + 0.5 * Math.tanh(h / 2);
        continue;
      }
      let n: number;
      if (it.init === 'smooth') { n = 0; for (const w of waves) n += Math.sin((2 * Math.PI * (w.kx * x + w.ky * y)) / N + w.ph + r); n *= amp[r] * 0.8; }
      else if (it.init === 'gnoise' || it.init === 'gsoup') n = 0;
      else n = (rnd() * 2 - 1) * amp[r];
      state[i * S4 + r] += n;
    }
  }
  l.sim.writeRegion(0, 0, N, N, params, state);
}

// each reagent its own colour, summed: a hue round the wheel, bright
function hueRgb(h: number): [number, number, number] {
  return [0, 2, 4].map((o) => Math.max(0, Math.min(1, Math.abs(((h * 6 + o) % 6) - 3) - 1))) as [number, number, number];
}
type Chans = { r: number; lo: number; hi: number; c: [number, number, number] }[];
async function frame(l: Lab, S4: number, chans: Chans, name: string, raw?: (state: Float32Array<ArrayBufferLike>) => void) {
  const { state } = await l.sim.readRegion(0, 0, N, N);
  raw?.(state);
  return paint(state, S4, chans, name);
}
async function paint(state: Float32Array<ArrayBufferLike>, S4: number, chans: Chans, name: string) {
  const img = new ImageData(N, N), k = 1.5 / Math.sqrt(chans.length);
  for (let i = 0; i < N * N; i++) {
    let R = 0.03, G = 0.035, B = 0.06;
    for (const ch of chans) {
      const t = Math.max(0, Math.min(1, (state[i * S4 + ch.r] - ch.lo) / (ch.hi - ch.lo)));
      R += ch.c[0] * t * k; G += ch.c[1] * t * k; B += ch.c[2] * t * k;
    }
    img.data.set([255 * Math.min(1, R) ** 0.85, 255 * Math.min(1, G) ** 0.85, 255 * Math.min(1, B) ** 0.85, 255], i * 4);
  }
  const c = document.createElement('canvas');
  c.width = c.height = 2 * N;
  const x = c.getContext('2d')!, t = document.createElement('canvas');
  t.width = t.height = N;
  t.getContext('2d')!.putImageData(img, 0, 0);
  x.imageSmoothingEnabled = true;
  x.drawImage(t, 0, 0, 2 * N, 2 * N);
  await window.__save(name, c.toDataURL('image/jpeg', 0.9));
  return img;
}

/** How a frame looks, per colour channel (the best one counts): its contrast; its sharpness (the steepest 1% of
 *  gradients, 2×2-smoothed, over its range: blurry blobs are under ~0.09, fronts, lines and spots over 0.11); how many
 *  features (crossings of mid-range per row); and its heterogeneity: how much the local texture (gradient energy in 32-cell
 *  tiles) differs from place to place, so mixed, life-like structure rates higher than an even labyrinth. And two
 *  entropies, in bits: of its values (32 bins over its range, at most 5) and of its local patterns (3×3 cells thresholded
 *  at mid-range, at most 9: 0 for uniform, near 9 for noise, structure between). */
function look(img: ImageData) {
  let best = NOLOOK;
  for (let c = 0; c < 3; c++) {
    const at = (X: number, Y: number) => img.data[(((Y + N) % N) * N + ((X + N) % N)) * 4 + c];
    const l = lookAt(smooth2(at));
    if (l && l.sharp > best.sharp) best = l;
  }
  return best;
}
const NOLOOK = { contrast: 0, sharp: 0, zc: 0, het: 0, hv: 0, hp: 0 };
/** A field 2×2-smoothed (the corner up and left of each cell), from its values by cell. */
function smooth2(at: (X: number, Y: number) => number) {
  const x = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) { const X = i % N, Y = (i - X) / N; x[i] = (at(X, Y) + at(X - 1, Y) + at(X, Y - 1) + at(X - 1, Y - 1)) / 4; }
  return x;
}
/** look's measures of one channel (0-255 brightness), or none where it's nearly flat. */
function lookAt(x: Float32Array) {
  const H = (counts: Float64Array | number[], n: number) => { let h = 0; for (const c of counts) if (c) h -= (c / n) * Math.log2(c / n); return h; };
  const g = new Float32Array(N * N);
  // (crossings of the range's middle, not the median: a flat background can be over half the field)
  const sorted = x.slice().sort(), lo = sorted[Math.floor(N * N * 0.02)], hi = sorted[Math.floor(N * N * 0.98)], med = (lo + hi) / 2;
  if (hi - lo < 20) return null;
  let zc = 0;
  for (let i = 0; i < N * N; i++) {
    const X = i % N, up = x[(i + N) % (N * N)], rt = x[i - X + ((X + 1) % N)];
    g[i] = Math.hypot(x[i] - up, x[i] - rt);
    if ((x[i] > med) !== (rt > med)) zc++;
    if ((x[i] > med) !== (up > med)) zc++;
  }
  const gs = g.slice().sort(), sharp = gs[Math.floor(N * N * 0.99)] / (hi - lo);
  const T = 32, tiles: number[] = [];
  for (let ty = 0; ty < N; ty += T) for (let tx = 0; tx < N; tx += T) {
    let e = 0;
    for (let y = ty; y < ty + T; y++) for (let xx = tx; xx < tx + T; xx++) e += g[y * N + xx];
    tiles.push(e);
  }
  const m = tiles.reduce((a, b) => a + b, 0) / tiles.length, sd = Math.sqrt(tiles.reduce((a, b) => a + (b - m) ** 2, 0) / tiles.length);
  const vb = new Float64Array(32), pb = new Float64Array(512);
  for (let i = 0; i < N * N; i++) {
    vb[Math.max(0, Math.min(31, Math.floor(((x[i] - lo) / (hi - lo)) * 32)))]++;
    const X = i % N, Y = (i - X) / N;
    let code = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) code = (code << 1) | (x[((Y + dy + N) % N) * N + ((X + dx + N) % N)] > med ? 1 : 0);
    pb[code]++;
  }
  return { contrast: hi - lo, sharp, zc: (zc / (N * N)) * 128, het: sd / (m + 1e-9), hv: H(vb, N * N), hp: H(pb, N * N) };
}

// The same measures from the raw reagents (Dan, 2026-12-04: the clip's colouring can fool them: its random hues decide
// which reagents share a channel, overlaps clip, the warm-up's range flattens what outgrows it), each live reagent on
// its own, as 0-255 over its warm-up range but unclipped; a rule's raw interest is its best reagent's. Kept beside the
// clip's (res.raw) until Dan's ratings say which tracks his likes better.
type RawTrack = { r: number; lo: number; hi: number; smalls: Float32Array[]; greys: Float32Array[]; look?: typeof NOLOOK };
function rawFrame(tracks: RawTrack[], state: Float32Array<ArrayBufferLike>, S4: number, fi: number, NF: number) {
  for (const t of tracks) {
    const k = 255 / (t.hi - t.lo), px = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) px[i] = (state[i * S4 + t.r] - t.lo) * k;
    t.smalls.push(small(px, N, 1));
    if (fi % 30 === 29 || fi === NF - 1) t.greys.push(grey(px, N, 1));
    if (fi === 60) t.look = lookAt(smooth2((X, Y) => px[((Y + N) % N) * N + ((X + N) % N)])) ?? NOLOOK;
  }
}
function rawResult(tracks: RawTrack[], names: string[]) {
  let best: Record<string, number | string> | undefined, bi = -1;
  for (const t of tracks) {
    if (!t.look) continue;
    const ms = t.greys.slice(1).map((g, i) => morph(t.greys[i], g));
    const m = { ...t.look, morph: ms.reduce((a, b) => a + b, 0) / Math.max(1, ms.length), flicker: flicker(t.smalls), endMove: endMove(t.smalls), recur: recur(t.smalls) };
    const i = interest(m);
    if (i > bi) { bi = i; best = { reagent: names[t.r], ...Object.fromEntries(Object.entries(m).map(([k, v]) => [k, +v.toFixed(4)])), interest: +i.toFixed(4) }; }
  }
  return best;
}

export default async function (cfg: { batch: string }) {
  const batch: { items: Item[] } = await (await fetch(cfg.batch, { cache: 'no-store' })).json();
  const d = await gpu();
  const out = [];
  for (const it of batch.items) {
    const t0 = performance.now(), R = it.rule.reagents.length;
    const res: Record<string, unknown> = { id: it.id };
    let l: Lab | undefined;
    try {
      d.pushErrorScope('validation');
      l = await makeLab(it.rule, N, {}, it.init === 'own' ? 'initial' : 'rest');
      const err = await d.popErrorScope();
      if (err) { out.push({ ...res, status: 'error', reason: 'shader: ' + err.message.slice(0, 200) }); log(`${it.id} shader error`); continue; }
      res.rest = l.rule.rest;
      const seed = it.seed ?? (Number(it.id.replace(/\D/g, '')) || 1);
      await perturb(l, it, seed);
      const S4 = l.layout.S * 4;
      // warm up, watching for a blow-up
      let s: Stats = [], st: Float32Array<ArrayBufferLike> = new Float32Array(0), bad = '';
      // each reagent's mean as it goes (the whole field swinging in step isn't a pattern)
      const means: number[][] = Array.from({ length: R }, () => []);
      // (Coral sparks' coral takes ~6000 steps to grow and its sparks longer to charge: a longer warm-up)
      const warm = it.warm ?? WARM;
      for (let n = 0; n < warm; n += 500) {
        await l.run(500);
        st = (await l.read()).state;
        s = stats(st, S4, R);
        s.forEach((x, r) => means[r].push(x.mean));
        if (s.some((x) => !x.finite || x.big)) { bad = `blew up by ${n + 500}`; break; }
        // died out (or filled up): everything flat, early
        if (s.every((x, r) => flat(x) || it.rule.reagents[r].startsWith('hz'))) { bad = `died by ${n + 500}`; break; }
      }
      if (bad) { out.push({ ...res, status: 'rejected', reason: bad }); log(`${it.id} ${bad}`); continue; }
      const a = st;
      await l.run(PROBE);
      const b = (await l.read()).state, s2 = stats(b, S4, R);
      if (s2.some((x) => !x.finite || x.big)) { out.push({ ...res, status: 'rejected', reason: `blew up by ${warm + PROBE}` }); continue; }
      s2.forEach((x, r) => means[r].push(x.mean));
      const swing = means.map((m) => Math.max(...m.slice(1)) - Math.min(...m.slice(1)));
      if (s2.every((x, r) => it.rule.reagents[r].startsWith('hz') || x.std < 0.05 * swing[r] + 1e-3 * (1 + Math.abs(x.mean)))) {
        out.push({ ...res, status: 'rejected', reason: 'uniform' }); log(`${it.id} uniform`); continue;
      }
      // (not a patchy medium, nor one the rule keeps out of its colours: kses's u, its level wandering far)
      const live = s2.map((x, r) => ({ x, r })).filter(({ x, r }) => !flat(x) && !it.rule.reagents[r].startsWith('hz') && !it.rule.view.customOff?.includes(it.rule.reagents[r]));
      // (each reagent's 2-98% range, by name: to check the genes' Scales against)
      res.ranges = Object.fromEntries(it.rule.reagents.map((n, r) => [n, [+s2[r].lo.toPrecision(3), +s2[r].hi.toPrecision(3)]]));
      if (!live.length) { out.push({ ...res, status: 'rejected', reason: 'flat' }); log(`${it.id} flat`); continue; }
      const rough = Math.min(...live.map(({ x }) => x.rough));
      if (rough > 0.9) { out.push({ ...res, status: 'rejected', reason: `white noise (${rough.toFixed(2)})` }); log(`${it.id} noise`); continue; }
      const ch = change(a, b, S4, R, s2);
      // (Dan, 2026-12-01: dynamic patterns only, for now: steady states are dropped)
      res.change = ch;
      if (ch < 0.02) { out.push({ ...res, status: 'rejected', reason: `steady (${ch.toFixed(4)})` }); log(`${it.id} steady`); continue; }
      // steps a frame: about 4% of a reagent's spread changing each frame (static ones, slowly coarsening, at 100)
      const spf = Math.max(1, Math.min(100, Math.round((PROBE * 0.04) / Math.max(ch, 1e-6))));
      const hue0 = it.hue ?? Math.random();
      res.hue = +hue0.toFixed(4);
      const chans = live.map(({ x, r }, k) => ({ r, lo: x.lo, hi: x.hi > x.lo ? x.hi : x.lo + 1e-6, c: hueRgb((hue0 + k / live.length) % 1) }));
      let lateBad = '', seen = { contrast: 0, sharp: 0, zc: 0, het: 0, hv: 0, hp: 0 }, mid: Float32Array<ArrayBufferLike> = new Float32Array(0), midS: Stats = [];
      const greys: Float32Array[] = [], smalls: Float32Array[] = [], fname = (i: number) => `${it.id}/f${String(i).padStart(4, '0')}.jpg`;
      // (the intro's frames, made last for keepers only, come first)
      // (at most ~240 frames: a long warm-up's intro skips steps between them)
      const ispf = Math.max(spf, Math.ceil((warm + PROBE) / 240)), intro = Math.ceil((warm + PROBE) / ispf);
      const NF = it.frames ?? FRAMES;
      const tracks: RawTrack[] = chans.map((c) => ({ r: c.r, lo: c.lo, hi: c.hi, smalls: [], greys: [] }));
      for (let fi = 0; fi < NF; fi++) {
        const img = await frame(l, S4, chans, fname(intro + fi), (st) => rawFrame(tracks, st, S4, fi, NF));
        if (fi % 30 === 29 || fi === NF - 1) greys.push(grey(img.data, N));
        smalls.push(small(img.data, N));
        if (fi === 60) {
          // the still: dull ones are dropped here
          seen = look(img);
          mid = (await l.read()).state; midS = stats(mid, S4, R);
          // (with reagents kept out of the colours, on those: the shown ones are views of them, kses's z u less its local
          // average, which the measure takes for grid-scale detail)
          const off = it.rule.view.customOff?.map((n) => it.rule.reagents.indexOf(n)).filter((r) => r >= 0 && !flat(s2[r]));
          res.alias = +alias(mid, S4, off?.length ? off : live.map(({ r }) => r)).toFixed(4);
          // (Coral sparks' own fine coral reads ~0.31 alone: its cut set higher by the worker)
          if ((res.alias as number) > (it.alias ?? ALIAS)) { lateBad = `aliased (${res.alias})`; break; }
          if (!seen.contrast) { lateBad = 'uniform (in the clip)'; break; }
          if (seen.sharp < 0.09) { lateBad = `blurry (${seen.sharp.toFixed(3)})`; break; }
          // (no cut for few features: sparse spots and lone gliders have few too)
        }
        await l.run(spf);
        if (fi % 20 === 19) {
          const s3 = stats((await l.read()).state, S4, R);
          if (s3.some((x) => !x.finite || x.big)) { lateBad = `blew up in the clip (frame ${fi})`; break; }
          if (s3.every(flat)) { lateBad = `went flat in the clip (frame ${fi})`; break; }
        }
      }
      if (!lateBad && mid.length) {
        // settled during the clip: its second half hardly changed
        const late = change(mid, (await l.read()).state, S4, R, midS);
        if (late < 0.05) lateBad = `settled in the clip (${late.toFixed(4)})`;
      }
      // flickering over most of the frame (lab/fuzz/flicker.ts)
      if (!lateBad) { res.flicker = +flicker(smalls).toFixed(4); if ((res.flicker as number) > FLICKER) lateBad = `flickery (${res.flicker})`; }
      // (and how still its end is, and whether it only oscillates: for interest, lab/fuzz/motion.ts)
      if (!lateBad) { res.endMove = +endMove(smalls).toFixed(4); res.recur = +recur(smalls).toFixed(4); }
      // (a longer run is kept however it ends, short of blowing up: how it ends is what was asked for)
      if (it.frames && lateBad && !/^blew up/.test(lateBad)) { log(`${it.id} (longer) ${lateBad}: kept`); lateBad = ''; }
      if (lateBad) { out.push({ ...res, status: 'rejected', reason: lateBad }); log(`${it.id} ${lateBad}`); continue; }
      // the intro: from the same seed again, at the clip's speed
      {
        const l2 = await makeLab(it.rule, N, {}, it.init === 'own' ? 'initial' : 'rest');
        try {
          await perturb(l2, it, seed);
          for (let fi = 0; fi < intro; fi++) { await frame(l2, S4, chans, fname(fi)); await l2.run(ispf); }
        } finally { l2.sim.destroy(); }
      }
      // how much its shapes change, past sliding and pulsing: frames 30 apart, at their best shift
      const ms = greys.slice(1).map((g, i) => morph(greys[i], g)), mo = ms.reduce((a, b) => a + b, 0) / Math.max(1, ms.length);
      const kind = ch < 0.005 ? 'static' : ch > 0.5 ? 'turbulent' : 'moving';
      out.push({ ...res, status: 'kept', intro, kind, spf, change: ch, rough, live: live.length, ...seen, morph: mo, raw: rawResult(tracks, it.rule.reagents), ms: Math.round(performance.now() - t0) });
      log(`${it.id} kept: ${kind}, change ${ch.toFixed(4)}, rough ${rough.toFixed(2)}, ${spf} steps/frame, morph ${mo.toFixed(2)}, ${Math.round(performance.now() - t0)} ms`);
    } catch (e) {
      out.push({ ...res, status: 'error', reason: (e as Error).message.slice(0, 200) });
      log(`${it.id} error: ${(e as Error).message.slice(0, 120)}`);
    } finally {
      l?.sim.destroy();
    }
  }
  return out;
}
