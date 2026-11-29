// node lab/run.mjs maze-pulse '{}'
// Tracks the sim grows itself: a Gray-Scott labyrinth (c, d at F 0.04, k 0.062: stripes ~20 wide that fill the field)
// grown from a seed, its stripes the track (m = abs(inv - smoothstep(lo, hi, d))) for the excitable pulses (e, r as on the
// contraptions' tracks). A pacemaker dot near the seed kicks a pulse every `period` steps: does each one follow the
// maze out (splitting at its forks, dying where two meet), how far does it get, and does it keep doing so as the maze
// grows and shifts? (inv 1: the track where d is low instead, the channels between spots or holes.) Logged per pulse: the share of the maze it reached (e over 0.3 at some point) and how far out.
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const RULE: R.RuleDef = {
  name: 'maze pulse (lab)', description: '', reagents: ['c', 'd', 'e', 'r', 'clock'], rest: [1, 0, 0, 0, 0], seed: [null, null, null, null, null], seedNoise: [0, 0, 0, 0, 0],
  params: [{ name: 'timestep', value: 1, min: 0, max: 1 }, { name: 'Dc', value: 0.3, min: 0, max: 1 }, { name: 'Dd', value: 0.15, min: 0, max: 1 },
    { name: 'F', value: 0.04, min: 0, max: 0.1 }, { name: 'k', value: 0.062, min: 0, max: 0.1 },
    { name: 'lo', value: 0.12, min: 0, max: 1 }, { name: 'hi', value: 0.25, min: 0, max: 1 },
    { name: 'D_e', value: 0.2, min: 0, max: 0.25 }, { name: 'ce', value: 0.5, min: 0, max: 2 }, { name: 'ea', value: 0.05, min: 0, max: 1 },
    { name: 'eps', value: 0.0005, min: 0, max: 0.1 }, { name: 'gr', value: 2.5, min: 0, max: 10 },
    { name: 'inv', value: 0, min: 0, max: 1 }, { name: 'pace', value: 0, min: 0, max: 1 }, { name: 'period', value: 3000, min: 100, max: 20000 }],
  paintable: ['pace'],
  formula: `delta_c = Dc*laplacian_c - c*d*d + F*(1.0 - c);
delta_d = Dd*laplacian_d + c*d*d - (F + k)*d;
delta_e = abs(inv - smoothstep(lo, hi, d))*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + pace*step(0.97, clock/period - floor(clock/period))) - (1.0 - abs(inv - smoothstep(lo, hi, d)))*e;
delta_r = abs(inv - smoothstep(lo, hi, d))*eps*(e - gr*r) - (1.0 - abs(inv - smoothstep(lo, hi, d)))*r;
delta_clock = 1.0;`,
  view: { reagent: 'd', low: 0, high: 0.4 }, initial: [],
};

export default async function (cfg: { steps?: number; grow?: number; period?: number; video?: number; g?: Record<string, number> }) {
  const N = 512, steps = cfg.steps ?? 30000, period = cfg.period ?? 3000;
  const l = await makeLab(RULE, N, { period, ...cfg.g }, 'rest');
  const { state, params } = await l.sim.readRegion(0, 0, N, N);
  const S4 = l.layout.S * 4, P4 = l.layout.P * 4, ip = l.layout.paramNames.indexOf('pace');
  // the seed: a disc of d in the middle; the pacemaker just in its middle
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, r = Math.hypot(x - 256, y - 256);
    if (r < 20) { state[i * S4] = 0.5; state[i * S4 + 1] = 0.25 + 0.05 * Math.sin(x * 0.7 + y * 1.3); }
    if (r < 4) params[i * P4 + ip] = 0.3;
  }
  l.sim.writeRegion(0, 0, N, N, params, state);
  // let the maze grow a while before the pulses start (the clock is offset so the first kick comes at `grow`)
  const grow = cfg.grow ?? 6000;
  const c4 = 4;
  { const { state: s0, params: p0 } = await l.sim.readRegion(0, 0, N, N); for (let i = 0; i < N * N; i++) s0[i * S4 + c4] = -grow + period * 0.97; l.sim.writeRegion(0, 0, N, N, p0, s0); }
  const c = (r: number, g: number, b: number) => [r, g, b] as [number, number, number];
  const mix = [{ ri: 1, lo: 0, hi: 0.4, color: c(120, 120, 130) }, { ri: 3, lo: 0, hi: 0.35, color: c(90, 30, 20) }, { ri: 2, lo: 0, hi: 1, color: c(255, 90, 40) }, { ri: ip, lo: 0, hi: 0.3, color: c(255, 230, 0), param: true }];
  const reach = new Uint8Array(N * N);
  let pulse = -1;
  for (let n = 50; n <= steps; n += 50) {
    await l.run(50);
    const { state: st } = await l.read();
    const k = Math.floor((n - grow) / period);
    if (n >= grow && k !== pulse) {
      if (pulse >= 0) {
        let maze = 0, got = 0, far = 0;
        for (let i = 0; i < N * N; i++) if ((st[i * S4 + 1] > 0.2) !== !!cfg.g?.inv) { maze++; if (reach[i]) { got++; far = Math.max(far, Math.hypot((i % N) - 256, Math.floor(i / N) - 256)); } }
        log(`pulse ${pulse} (from ${grow + pulse * period}): reached ${(got / Math.max(1, maze) * 100).toFixed(0)}% of the maze (${maze} cells), out to ${far.toFixed(0)}`);
      }
      pulse = k; reach.fill(0);
    }
    for (let i = 0; i < N * N; i++) if (st[i * S4 + 2] > 0.3) reach[i] = 1;
    if (!Number.isFinite(st[(256 * N + 256) * S4 + 2])) { log('NaN'); break; }
    if (cfg.video && n % cfg.video === 0) await saveFrame(`video/f${String(n / cfg.video).padStart(5, '0')}.png`, l, { ri: 1, lo: 0, hi: 0.4, scale: 1, mix, caption: `step ${n}  grey: maze (GS stripes)  red: pulse  yellow: pacemaker` });
    if ([grow, grow + 600, grow + 1500, steps].includes(n)) await saveFrame(`at-${n}.png`, l, { ri: 1, lo: 0, hi: 0.4, scale: 1, mix, caption: `step ${n}` });
  }
}
