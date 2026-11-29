// node lab/run.mjs cross-tracks '{"mode":"x"}'   or   '{"mode":"8"}'
// Two pulse types that can cross: e/r on track A and e2/r2 on track B, both painted in one track value (1 = A, 2 = B,
// 3 = both, where they cross), so neither sees the other's track and a pulse goes straight over a crossing.
// mode "x": an A track (across) and a B track (down) crossing, a pulse on each; single: both A (the control: a pulse
// meeting a crossing of its own type spreads into every arm).
// mode "8": closing the loop: a figure-eight track, its first half A and second half B, so it crosses itself in the
// middle (A over B); at each join a converter (xab: A's pulse starts B's; xba: B's starts A's), so one kick goes round
// and round, over its own crossing.
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const RULE: R.RuleDef = {
  ...R.SENSOR_LOOP,
  name: 'crossing tracks (lab)',
  reagents: ['e', 'r', 'e2', 'r2'],
  rest: [0, 0, 0, 0],
  seed: [null, null, null, null],
  seedNoise: [0, 0, 0, 0],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1 },
    { name: 'D_e', value: 0.2, min: 0, max: 0.3 }, { name: 'ce', value: 0.5, min: 0, max: 0.7 }, { name: 'ea', value: 0.05, min: 0, max: 0.5 },
    { name: 'eps', value: 0.0005, min: 0, max: 0.01 }, { name: 'gr', value: 2.5, min: 0, max: 5 },
    { name: 'track', value: 0, min: 0, max: 3 }, { name: 'xab', value: 0, min: 0, max: 0.2 }, { name: 'xba', value: 0, min: 0, max: 0.2 },
  ],
  paintable: ['track', 'xab', 'xba'],
  paramHints: {},
  // (track A where track is 1 or 3, B where it's 2 or 3)
  formula: `delta_e = step(0.5, track - 2.0*step(1.5, track))*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + xba*max(e2 - 0.5, 0.0)) - (1.0 - step(0.5, track - 2.0*step(1.5, track)))*e;
delta_r = step(0.5, track - 2.0*step(1.5, track))*eps*(e - gr*r) - (1.0 - step(0.5, track - 2.0*step(1.5, track)))*r;
delta_e2 = step(1.5, track)*(D_e*laplacian_e2 + ce*(e2*(1.0 - e2)*(e2 - ea) - r2) + xab*max(e - 0.5, 0.0)) - (1.0 - step(1.5, track))*e2;
delta_r2 = step(1.5, track)*eps*(e2 - gr*r2) - (1.0 - step(1.5, track))*r2;`,
  initial: [],
  view: { reagent: 'e', low: 0, high: 1 },
};

export default async function (cfg: { mode?: 'x' | '8'; single?: boolean; onlyA?: boolean; x?: number; size?: number; steps?: number; every?: number; video?: number }) {
  const N = 512, tw = 9, steps = cfg.steps ?? (cfg.mode === '8' ? 16000 : 4000), every = cfg.every ?? 50;
  const l = await makeLab(RULE, N, {}, 'rest');
  const { state, params } = await l.sim.readRegion(0, 0, N, N);
  const S4 = l.layout.S * 4, P4 = l.layout.P * 4, pn = l.layout.paramNames, rg = l.layout.reagents;
  const P = (n: string) => pn.indexOf(n), ie = rg.indexOf('e'), ir = rg.indexOf('r'), ie2 = rg.indexOf('e2'), ir2 = rg.indexOf('r2');
  const probes: [string, number, number][] = [];
  if (cfg.mode !== '8') {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, px = x + 0.5, py = y + 0.5;
      const a = Math.abs(py - 256) <= tw && px > 60 && px < 452, b = Math.abs(px - 256) <= tw && py > 60 && py < 452;
      params[i * P4 + P('track')] = cfg.single ? (a || b ? 1 : 0) : (a ? 1 : 0) + (b ? 2 : 0);
      // a pulse at the left end of the across track heading right, one at the top of the down track heading down
      if (a && px > 64 && px < 80) state[i * S4 + ie] = 1;
      if (b && !cfg.onlyA && py > 64 && py < 80) state[i * S4 + (cfg.single ? ie : ie2)] = 1;
    }
    probes.push(['right', 430, 256], ['bottom', 256, 430], ['left', 120, 256], ['top', 256, 120]);
  } else {
    // a lemniscate of Bernoulli about the centre, size across; t from 0 at its right end; A for t in [0, pi), B after
    const A = cfg.size ?? 200, pt = (t: number) => [256 + (A * Math.cos(t)) / (1 + Math.sin(t) ** 2), 256 + (A * Math.sin(t) * Math.cos(t)) / (1 + Math.sin(t) ** 2)];
    const K = 2000, curve = Array.from({ length: K }, (_, k) => pt((2 * Math.PI * k) / K));
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = y * N + x, px = x + 0.5, py = y + 0.5;
      let onA = false, onB = false, near = 1e9, nearK = 0;
      for (let k = 0; k < K; k += 1) {
        const d = Math.hypot(px - curve[k][0], py - curve[k][1]);
        if (d <= tw) { if (k < K / 2) onA = true; else onB = true; }
        if (d < near) { near = d; nearK = k; }
      }
      params[i * P4 + P('track')] = (onA ? 1 : 0) + (onB ? 2 : 0);
      // converters at the joins (t = pi: A's end, B's start; t = 0: B's end, A's start), where both tracks overlap
      const t = (2 * Math.PI * nearK) / K, xk = cfg.x ?? 0.05;
      if (onA && onB && Math.abs(t - Math.PI) < 0.2) params[i * P4 + P('xab')] = xk;
      if (onA && onB && (t < 0.2 || t > 2 * Math.PI - 0.2)) params[i * P4 + P('xba')] = xk;
      // the kick: an A pulse a little after t = 0, heading on (t increasing), refractory behind it
      if (onA && !onB && near <= tw && t > 0.35 && t < 0.42) state[i * S4 + ie] = 1;
      if (onA && !onB && near <= tw && t > 0.1 && t <= 0.35) state[i * S4 + ir] = 0.25;
    }
    for (const [name, t] of [['A t=0.6', 0.6], ['A crossing (t=pi/2)', Math.PI / 2], ['A t=2.6', 2.6], ['B t=3.7', 3.7], ['B crossing (t=3pi/2)', (3 * Math.PI) / 2], ['B t=5.7', 5.7]] as [string, number][]) {
      const [x, y] = pt(t); probes.push([name, Math.round(x), Math.round(y)]);
    }
  }
  l.sim.writeRegion(0, 0, N, N, params, state);
  const on = probes.map(() => ''), fires: string[][] = probes.map(() => []);
  const mix = [{ ri: ie, lo: 0, hi: 1, color: [255, 90, 40] as [number, number, number] }, { ri: ie2, lo: 0, hi: 1, color: [60, 200, 255] as [number, number, number] },
    { ri: ir, lo: 0, hi: 0.4, color: [90, 40, 30] as [number, number, number] }, { ri: ir2, lo: 0, hi: 0.4, color: [20, 60, 90] as [number, number, number] }];
  for (let n = every; n <= steps; n += every) {
    await l.run(every);
    const { state: s } = await l.read();
    probes.forEach(([, x, y], j) => {
      const e = s[(y * N + x) * S4 + ie], e2 = s[(y * N + x) * S4 + ie2], v = e > 0.3 ? 'A' : e2 > 0.3 ? 'B' : '';
      if (v && v !== on[j]) fires[j].push(`${v}@${n}`);
      on[j] = v;
    });
    if (cfg.video && n % cfg.video === 0) await saveFrame(`video/f${String(n / cfg.video).padStart(4, '0')}.png`, l, { ri: ie, lo: 0, hi: 1, scale: 1, caption: `step ${n}`, mix });
  }
  probes.forEach(([name], j) => log(`${name}: ${fires[j].join(' ') || '-'}`));
  await saveFrame(`cross-${cfg.mode ?? 'x'}${cfg.single ? '-single' : ''}.png`, l, { ri: ie, lo: 0, hi: 1, scale: 1, caption: `step ${steps}`, mix });
  log('SUMMARY done');
}
