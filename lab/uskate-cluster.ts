// U-skate clusters (Dan: a splash more complicated than one U-skate, our own find): in U-skate world (excited
// background, F 0.062, k ≈ 0.0609) drop 2–4 U-skates close together, each turned at random, and run them. Holes are
// tracked as blobs of 0.4 − b. A trial is kept when its holes stay together (one compact group, more than one hole,
// neither died out nor spread over the field) and keep changing: a glider when the group drifts steadily, a rotor or
// oscillator when it stays put but isn't frozen. Each keeper's final frame is saved, its frames over the last stretch
// too, and it's captured as a stamp (keep-*.json) to bundle.
import { GRAY_SCOTT } from '../src/rule';
import { stampToJSON } from '../src/stamps';
import { makeLab, runAll, blobs, saveFrame, capture, log, STARTERS, type Lab, type Blob } from './lab';

interface Drop { x: number; y: number; rot: number }
interface Trial { seed: number; k: number; drops: Drop[]; lab?: Lab; hist: { t: number; bl: Blob[]; cx: number; cy: number; rg: number; area: number; b: Float32Array }[] }

// a seeded random (mulberry32), so a find can be made again from its seed
const rng = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export default async function (cfg: { N?: number; trials?: number; first?: number; batch?: number; steps?: number; every?: number; ks?: number[]; counts?: number[]; spread?: number; frames?: number; keepTop?: number; maxArea?: number; gap?: number; film?: { seeds: number[]; frames?: number; gap?: number; box?: number } }) {
  const N = cfg.N ?? 128, F = 0.062, steps = cfg.steps ?? 40000, every = cfg.every ?? 2000, spread = cfg.spread ?? 30;
  const ks = cfg.ks ?? [0.0609], counts = cfg.counts ?? [2, 3, 4];
  const sk = STARTERS('starter-uskate');
  const S4 = 4;
  // the stamp's holes only (cells well below the background's b), so overlapping drops don't wipe each other
  const bg = { a: sk.state[0], b: sk.state[1] };
  const holeCells: [number, number, number, number][] = [];
  for (let j = 0; j < sk.h; j++) for (let i = 0; i < sk.w; i++) {
    const q = (j * sk.w + i) * S4;
    if (bg.b - sk.state[q + 1] > 0.02) holeCells.push([i - sk.w / 2, j - sk.h / 2, sk.state[q], sk.state[q + 1]]);
  }
  const turn = (x: number, y: number, rot: number) => [[x, y], [-y, x], [-x, -y], [y, -x]][rot & 3];

  const all: Trial[] = [];
  // (film: just these seeds, made again from the same config, then filmed: see the end)
  const seeds = cfg.film?.seeds ?? Array.from({ length: cfg.trials ?? 256 }, (_, n) => (cfg.first ?? 1) + n);
  for (const seed of seeds) {
    const r = rng(seed * 7919);
    const k = ks[Math.floor(r() * ks.length)], count = counts[Math.floor(r() * counts.length)];
    const drops: Drop[] = [];
    for (let d = 0; d < count; d++) drops.push({ x: (r() - 0.5) * spread, y: (r() - 0.5) * spread, rot: Math.floor(r() * 4) });
    all.push({ seed, k, drops, hist: [] });
  }

  const holeView = (st: Float32Array) => { const o = st.slice(); for (let i = 1; i < o.length; i += 4) o[i] = 0.4 - o[i]; return o; };
  const ang = (v: number) => (2 * Math.PI * v) / N;
  const group = (bl: Blob[]) => {
    const area = bl.reduce((a, b) => a + b.area, 0);
    if (!area) return { cx: NaN, cy: NaN, rg: 0, area };
    const m = (f: (b: Blob) => number) => {
      const sx = bl.reduce((a, b) => a + b.area * Math.cos(ang(f(b))), 0), sy = bl.reduce((a, b) => a + b.area * Math.sin(ang(f(b))), 0);
      return (((Math.atan2(sy, sx) / (2 * Math.PI)) * N) + N) % N;
    };
    const cx = m((b) => b.x), cy = m((b) => b.y);
    const wd = (a: number, b: number) => ((b - a + N * 1.5) % N) - N / 2;
    const rg = Math.max(...bl.map((b) => Math.hypot(wd(cx, b.x), wd(cy, b.y))));
    return { cx, cy, rg, area };
  };

  const keepers: { t: Trial; kind: string; score: number; note: string }[] = [];
  for (let i0 = 0; i0 < all.length; i0 += cfg.batch ?? 32) {
    const batch = all.slice(i0, i0 + (cfg.batch ?? 32));
    for (const t of batch) {
      const lab = await makeLab(GRAY_SCOTT, N, { F, k: t.k });
      const { state } = await lab.read();
      for (let c = 0; c < N * N; c++) { state[c * S4] = bg.a; state[c * S4 + 1] = bg.b; }
      for (const d of t.drops) for (const [x, y, a, b] of holeCells) {
        const [u, v] = turn(x, y, d.rot);
        const X = ((Math.round(N / 2 + d.x + u) % N) + N) % N, Y = ((Math.round(N / 2 + d.y + v) % N) + N) % N;
        const q = (Y * N + X) * S4;
        // the deeper hole wins where two overlap
        if (b < state[q + 1]) { state[q] = a; state[q + 1] = b; }
      }
      lab.sim.writeRegion(0, 0, N, N, undefined, state);
      t.lab = lab;
    }
    for (let s = every; s <= steps; s += every) {
      await runAll(batch.map((t) => t.lab!), every);
      for (const t of batch) {
        const st = (await t.lab!.read()).state;
        const bl = blobs(holeView(st), N, 1, 1, 0.25);
        const b = new Float32Array(N * N);
        for (let c = 0; c < N * N; c++) b[c] = st[c * S4 + 1];
        t.hist.push({ t: s, bl, ...group(bl), b });
        if (t.hist.length > 2) t.hist[t.hist.length - 3].b = new Float32Array(0);
      }
    }
    if (cfg.film) continue;
    for (const t of batch) {
      const h = t.hist, last = h[h.length - 1], tail = h.slice(Math.floor(h.length * 0.6));
      const desc = `seed ${t.seed} k ${t.k} ×${t.drops.length}`;
      const changed = (() => { const a = h[h.length - 2].b, b = last.b; let s = 0; for (let c = 0; c < a.length; c++) s += Math.abs(a[c] - b[c]); return s / a.length; })();
      const ok = tail.every((x) => x.area > 40 && x.area < (cfg.maxArea ?? 1100) && x.rg < 30 && x.bl.length >= 2);
      const steadyCount = new Set(tail.map((x) => x.bl.length)).size <= 2;
      if (!ok || !steadyCount || changed < 2e-4) {
        log(`${desc}: no (${!ok ? `area ${last.area}, rg ${last.rg.toFixed(0)}, ${last.bl.length} holes` : !steadyCount ? 'holes keep changing in number' : 'frozen'})`);
        t.lab!.sim.destroy();
        continue;
      }
      const wd = (a: number, b: number) => ((b - a + N * 1.5) % N) - N / 2;
      const vs = tail.slice(1).map((x, i) => [wd(tail[i].cx, x.cx), wd(tail[i].cy, x.cy)]);
      const vx = vs.reduce((a, v) => a + v[0], 0) / vs.length, vy = vs.reduce((a, v) => a + v[1], 0) / vs.length;
      const speed = Math.hypot(vx, vy) / every;
      const wobble = Math.sqrt(vs.reduce((a, v) => a + (v[0] - vx) ** 2 + (v[1] - vy) ** 2, 0) / vs.length) / every;
      const kind = speed > 2e-4 && wobble < speed * 1.2 ? 'glider' : speed < 1e-4 ? 'rotor' : 'wanderer';
      const score = last.bl.length * (kind === 'glider' ? 2 : 1) + Math.min(5, last.area / 200);
      const note = `${kind}: ${last.bl.length} holes, area ${last.area}, radius ${last.rg.toFixed(0)}, ${(speed * 1000).toFixed(2)} cells/1000 steps (wobble ${(wobble * 1000).toFixed(2)}), change ${changed.toExponential(1)}; drops ${JSON.stringify(t.drops.map((d) => [+d.x.toFixed(1), +d.y.toFixed(1), d.rot]))}`;
      log(`${desc}: KEEP ${note}`);
      keepers.push({ t, kind, score, note });
    }
    // keepers' labs stay for frames; the rest were freed
  }
  if (cfg.film) {
    // each a box×box cut of b (0–0.45 as a byte) centred on its holes' middle, frame by frame, with that middle's
    // track unwrapped; turned to face up afterwards (lab/uskate-film.py)
    const box = cfg.film.box ?? 112, frames = cfg.film.frames ?? 96, gap = cfg.film.gap ?? 250;
    for (const t of all) {
      const lab = t.lab!, bytes = new Uint8Array(box * box * frames), track: [number, number][] = [];
      let ux = NaN, uy = NaN;
      for (let f = 0; f < frames; f++) {
        const st = (await lab.read()).state, g = group(blobs(holeView(st), N, 1, 1, 0.25));
        if (Number.isNaN(ux)) { ux = g.cx; uy = g.cy; } else { ux += ((g.cx - ux + N * 1.5) % N) - N / 2; uy += ((g.cy - uy + N * 1.5) % N) - N / 2; }
        track.push([+ux.toFixed(2), +uy.toFixed(2)]);
        const x0 = Math.round(g.cx - box / 2), y0 = Math.round(g.cy - box / 2);
        for (let j = 0; j < box; j++) for (let i = 0; i < box; i++) {
          const X = (((x0 + i) % N) + N) % N, Y = (((y0 + j) % N) + N) % N;
          bytes[f * box * box + j * box + i] = Math.max(0, Math.min(255, Math.round((st[(Y * N + X) * S4 + 1] / 0.45) * 255)));
        }
        await runAll([lab], gap);
      }
      let bin = '';
      for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      await window.__saveText(`film-s${t.seed}.json`, JSON.stringify({ seed: t.seed, k: t.k, drops: t.drops, box, frames, gap, track, b: btoa(bin) }));
      log(`filmed s${t.seed}`);
      lab.sim.destroy();
    }
    return;
  }
  keepers.sort((a, b) => b.score - a.score);
  log(`${keepers.length} kept of ${all.length}`);
  for (const [i, kp] of keepers.entries()) {
    const t = kp.t, lab = t.lab!, last = t.hist[t.hist.length - 1];
    const tag = `keep-${String(i).padStart(2, '0')}-${kp.kind}-s${t.seed}`;
    if (i < (cfg.keepTop ?? 24)) {
      // a short run of frames from here, a few hundred steps apart, to see it move
      for (let f = 0; f < (cfg.frames ?? 12); f++) {
        await saveFrame(`${tag}/f${String(f).padStart(2, '0')}.png`, lab, { ri: 1, lo: 0, hi: 0.4, scale: 2, caption: `${kp.kind} s${t.seed} +${f * (cfg.gap ?? 500)}` });
        await runAll([lab], cfg.gap ?? 500);
      }
      const g = group(blobs(holeView((await lab.read()).state), N, 1, 1, 0.25));
      const st = await capture(lab, g.cx, g.cy, 80, 80, `uskate-cluster-s${t.seed}`, `U-skate cluster (seed ${t.seed}, ${kp.kind})`);
      await window.__saveText(`${tag}.json`, JSON.stringify({ ...stampToJSON(st), note: kp.note, k: t.k, drops: t.drops }));
    }
    void last;
    lab.sim.destroy();
  }
}
