// node lab/run.mjs gs-tracks '{"Fk":[[0.04,0.065],[0.03,0.0565]]}'
// Tracks the sim keeps by itself: a Gray-Scott pair (c, d) whose d is the track, instead of a painted param. For each
// (F, k): a drawn line with a right-angle corner, a T junction off it and a lone dot (d 0.3 under them, c 0.4), run
// for a while: how many cells are track (d over 0.2) against how many were drawn, how wide the line is, and whether
// the shapes kept (still on track: the corner, the T's foot, the dot; and off track: a spot beside the line, so it
// hasn't spread). Stable lines that neither grow nor die are tracks you can draw; growing ones generate their own.
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const RULE: R.RuleDef = {
  name: 'GS tracks (lab)', description: '', reagents: ['c', 'd'], rest: [1, 0], seed: [null, null], seedNoise: [0, 0],
  params: [{ name: 'timestep', value: 1, min: 0, max: 1 }, { name: 'Dc', value: 0.3, min: 0, max: 1 }, { name: 'Dd', value: 0.15, min: 0, max: 1 },
    { name: 'F', value: 0.04, min: 0, max: 0.1 }, { name: 'k', value: 0.065, min: 0, max: 0.1 }],
  paintable: [],
  formula: `delta_c = Dc*laplacian_c - c*d*d + F*(1.0 - c);
delta_d = Dd*laplacian_d + c*d*d - (F + k)*d;`,
  view: { reagent: 'd', low: 0, high: 0.4 }, initial: [],
};

export default async function (cfg: { Fk?: [number, number][]; steps?: number; w?: number }) {
  const N = 256, w = cfg.w ?? 3, steps = cfg.steps ?? 20000;
  const segs = [[40, 60, 180, 60], [180, 60, 180, 200], [110, 60, 110, 140]];
  const near = (x: number, y: number) => segs.some(([ax, ay, bx, by]) => {
    const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - ax - t * dx, y - ay - t * dy) <= w;
  }) || Math.hypot(x - 60, y - 180) <= 5;
  for (const [F, k] of cfg.Fk ?? [[0.04, 0.065], [0.035, 0.065], [0.03, 0.062], [0.04, 0.062], [0.03, 0.0565], [0.025, 0.06]]) {
    const l = await makeLab(RULE, N, { F, k }, 'rest');
    const { state, params } = await l.sim.readRegion(0, 0, N, N);
    const S4 = l.layout.S * 4;
    let drawn = 0;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (near(x + 0.5, y + 0.5)) { state[(y * N + x) * S4] = 0.4; state[(y * N + x) * S4 + 1] = 0.3; drawn++; }
    l.sim.writeRegion(0, 0, N, N, params, state);
    const out: string[] = [];
    for (const at of [2000, steps]) {
      await l.run(at - (at === steps ? 2000 : 0));
      const { state: st } = await l.read();
      const d = (x: number, y: number) => st[(y * N + x) * S4 + 1];
      let n = 0; for (let i = 0; i < N * N; i++) if (st[i * S4 + 1] > 0.2) n++;
      // the line's width across the first straight, at x 75
      let wid = 0; for (let y = 40; y < 80; y++) if (d(75, y) > 0.2) wid++;
      const keep = [d(180, 61) > 0.2 ? 'corner' : '', d(110, 138) > 0.2 ? 'T' : '', d(60, 180) > 0.2 ? 'dot' : '', d(75, 75) > 0.2 ? 'SPREAD' : ''].filter(Boolean).join(',');
      out.push(`${at}: ${n} (${(n / drawn).toFixed(2)}x drawn), width ${wid}, kept ${keep || 'nothing'}`);
    }
    log(`F ${F} k ${k}: ${out.join('; ')}`);
    await saveFrame(`F${F}-k${k}.png`, l, { ri: 1, lo: 0, hi: 0.4, scale: 1, caption: `F ${F} k ${k} step ${steps}` });
  }
}
