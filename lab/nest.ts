// Nested Gray-Scott bubbles (Dan, 2026-12-13): Gray-Scott's "bubbles" (F 0.098, k 0.0555: disks of its b-rich state,
// a ≈ 0.40 and b ≈ 0.38, grow through the empty a = 1, b = 0, and where two meet a thin empty gap is left between them,
// a wall) twice over. Level 1 makes a few big bubbles; level 2 (the same chemistry at a smaller scale, its diffusion
// × s²) is held empty wherever level 1 has no bubble, so level 1's walls are level 2's too. Inside a bubble an age n
// counts up, and once it's past n_thr, sites (small disks in reagent q, laid down by this script) seed level 2:
// sub-bubbles nucleate, grow, meet in walls of their own.
//   node lab/run.mjs nest '{"N":512,"at":[2000,6000,12000]}'
import type { RuleDef } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const SEA_A = 0.4022, SEA_B = 0.3816;

const rule = (o: Record<string, number>): RuleDef => ({
  name: 'Nested bubbles (lab)',
  description: '',
  reagents: ['a1', 'b1', 'a2', 'b2', 'n', 'q'],
  params: Object.entries({
    timestep: 1, D_a: 0.3, D_b: 0.15, F: 0.098, k: 0.0555, s2: 1, F2: 0.098, k2: 0.0555,
    pin: 0.2, in_lo: 0.04, in_hi: 0.12, age: 0.001, n_thr: 1, kick: 0.2, win: 0.1, once: 0, D_n: 0.2, leak: 0.05, tau2: 1, ...o,
  }).map(([name, value]) => ({ name, value, min: 0, max: 1 })),
  paramHints: {},
  paintable: [],
  formula: `float in1 = smoothstep(in_lo, in_hi, b1);
delta_a1 = D_a*laplacian_a1 - a1*b1*b1 + F*(1.0 - a1);
delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k)*b1;
// level 2: free inside level 1's bubbles, held empty elsewhere
float hold = pin*(1.0 - in1);
// (held on from n_thr: a window let only the band of a site the clock was crossing go, a sliver too small to grow;
// held, the whole site comes up, and it lies inside the sub-bubble it starts)
float fire = mix(smoothstep(n_thr, n_thr*1.05, n), clamp((n - n_thr)*100.0, 0.0, 1.0)*clamp((n_thr + win - n)*100.0, 0.0, 1.0), once)*q*in1;
// (tau2 runs level 2's chemistry slower without shrinking it: its sub-bubbles grow slower than the firing spreads)
delta_a2 = tau2*(s2*s2*D_a*laplacian_a2 - a2*b2*b2 + F2*(1.0 - a2)) + hold*(1.0 - a2) + kick*fire*(${SEA_A} - a2);
delta_b2 = tau2*(s2*s2*D_b*laplacian_b2 + a2*b2*b2 - (F2 + k2)*b2) - hold*b2 + kick*fire*(${SEA_B} - b2);
// a bubble's clock: counts up inside, spread fast through the bubble (so it fires all at once), lost in walls
delta_n = D_n*laplacian_n + in1*age - (1.0 - in1)*n*leak;
delta_q = 0.0;`,
  rest: [1, 0, 1, 0, 0, 0],
  seed: [1, 0, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0],
  initial: [],
  view: { reagent: 'b2', low: 0, high: 0.4 },
});

// deterministic random
const rng = (seed: number) => { let x = seed >>> 0; return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296); };

export default async function (cfg: { N?: number; at?: number[]; set?: Record<string, number>; holes?: number; holeR?: number; sites?: number; siteR?: number; tag?: string; seed?: number; l1full?: boolean; gap?: number; probe?: boolean; probeAt?: number; l2seeds?: number }) {
  const N = cfg.N ?? 512, tag = cfg.tag ?? 'nest';
  const lab = await makeLab(rule(cfg.set ?? {}), N, {}, 'rest');
  const S4 = lab.layout.S * 4, R = rng(cfg.seed ?? 7);
  const { state } = await lab.read();
  // empty everywhere, level 2 too
  for (let i = 0; i < N * N; i++) state.set([1, 0, 1, 0, 0, 0], i * S4);
  const disk = (cx: number, cy: number, r: number, f: (i: number) => void) => {
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) f(((((cy + y) % N) + N) % N * N + ((((cx + x) % N) + N) % N)) * S4);
  };
  // a few level-1 bubbles
  for (let h = 0; h < (cfg.holes ?? 5); h++) disk((R() * N) | 0, (R() * N) | 0, cfg.holeR ?? 8, (i) => { state[i] = SEA_A; state[i + 1] = SEA_B; });
  // (a check: level 1 all bubble, level 2 seeded as level 1 is)
  if (cfg.l1full) for (let i = 0; i < N * N; i++) { state[i * S4] = SEA_A; state[i * S4 + 1] = SEA_B; }
  for (let h = 0; h < (cfg.l2seeds ?? 0); h++) disk((R() * N) | 0, (R() * N) | 0, cfg.holeR ?? 8, (i) => { state[i + 2] = SEA_A; state[i + 3] = SEA_B; });
  // nucleation sites
  // (evenly spread: each at least gap apart, darts thrown till enough misses in a row)
  const pts: [number, number][] = [], gap = cfg.gap ?? 40;
  for (let miss = 0; miss < 3000 && pts.length < (cfg.sites ?? 1e9);) {
    const x = R() * N, y = R() * N;
    if (pts.some(([u, v]) => { const dx = Math.abs(u - x), dy = Math.abs(v - y); return Math.hypot(Math.min(dx, N - dx), Math.min(dy, N - dy)) < gap; })) { miss++; continue; }
    miss = 0; pts.push([x, y]);
  }
  for (const [x, y] of pts) disk(x | 0, y | 0, cfg.siteR ?? 9, (i) => { state[i + 5] = 1; });
  lab.sim.writeRegion(0, 0, N, N, undefined, state);
  { let q = 0; for (let i = 0; i < N * N; i++) if (state[i * S4 + 5] > 0.5) q++; log(`${tag}: ${cfg.sites} sites asked, ${q} site cells (${(100 * q / N / N).toFixed(1)}%)`); }
  let t = 0;
  for (const T of cfg.at ?? [2000, 6000, 12000]) {
    await lab.run(T - t); t = T;
    const st = (await lab.read()).state;
    let h1 = 0, h2 = 0, nmax = 0, bad = 0, in1 = 0, in1n = 0;
    for (let i = 0; i < N * N; i++) { const b1 = st[i * S4 + 1], b2 = st[i * S4 + 3]; if (!Number.isFinite(b1 + b2)) bad++; if (b1 > 0.12) { h1++; in1 += b1; in1n++; if (b2 > 0.12) h2++; } nmax = Math.max(nmax, st[i * S4 + 4]); }
    log(`${tag} t=${T}: level-1 bubbles ${(100 * h1 / N / N).toFixed(1)}%, level-2 bubbles in them ${(100 * h2 / Math.max(h1, 1)).toFixed(1)}%, n max ${nmax.toFixed(2)}, mean b1 inside ${(in1 / Math.max(in1n, 1)).toFixed(3)}${bad ? ` NaN ${bad}` : ''}`);
    await saveFrame(`${tag}-${String(T).padStart(6, '0')}.png`, lab, {
      ri: 3, lo: 0, hi: 0.4, scale: 1, caption: `${tag} t=${T}`,
      mix: [{ ri: 1, lo: 0.1, hi: 0.4, color: [200, 140, 50] }, { ri: 3, lo: 0.1, hi: 0.4, color: [40, 90, 200] }],
    });
  }
  if (cfg.probe) {
    const st = (await lab.read()).state, [px, py] = pts[cfg.probeAt ?? 0];
    for (let dy = -12; dy <= 12; dy += 3) log(Array.from({ length: 9 }, (_, k) => { const x = ((px | 0) + (k - 4) * 3 + N) % N, y = ((py | 0) + dy + N) % N, i = (y * N + x) * S4; return `${st[i + 1].toFixed(2)}|${st[i + 2].toFixed(2)}/${st[i + 3].toFixed(2)}|${st[i + 4].toFixed(1)}${st[i + 5] > 0.5 ? '*' : ' '}`; }).join(' '));
  }
  log(`${tag} done`);
}
