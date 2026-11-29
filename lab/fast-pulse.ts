// node lab/run.mjs fast-pulse '{"ce":[0.5,1,2,4]}'
// How fast can the track pulses go? Speed goes as about sqrt(D_e*ce), and D_e (0.2) is near the explicit limit, so
// raise ce, the kinetics' rate. For each ce: a pulse kicked at one end of an L-shaped track (a straight 300 then a
// right-angle corner and 150 down, the contraptions' width 9) runs along it, one way (refractory behind the kick).
// Logged: its speed on the straight, whether it gets round the corner, how long it lasts at a spot (e over 0.3) and
// how long its recovery r stays over 0.1 there (the trail a recovery-switched absorber would see).
import * as R from '../src/rule';
import { makeLab, log } from './lab';

const RULE: R.RuleDef = {
  name: 'fast pulse (lab)', description: '', reagents: ['e', 'r'], rest: [0, 0], seed: [null, null], seedNoise: [0, 0],
  params: [{ name: 'timestep', value: 1, min: 0, max: 1 }, { name: 'D_e', value: 0.2, min: 0, max: 1 }, { name: 'ce', value: 0.5, min: 0, max: 10 },
    { name: 'ea', value: 0.05, min: 0, max: 1 }, { name: 'eps', value: 0.0005, min: 0, max: 0.1 }, { name: 'gr', value: 2.5, min: 0, max: 10 },
    { name: 'track', value: 0, min: 0, max: 1 }],
  paintable: ['track'],
  formula: `delta_e = track*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r)) - (1.0 - track)*e;
delta_r = track*eps*(e - gr*r) - (1.0 - track)*r;`,
  view: { reagent: 'e', low: 0, high: 1 }, initial: [],
};

// semi: the cubic's -e^3 implicit (e^2 times the new e, divided through), so a fast rate doesn't blow up the step
const SEMI: R.RuleDef = { ...RULE, formula: `delta_e = track*((e + timestep*(D_e*laplacian_e + ce*((1.0 + ea)*e*e - ea*e - r)))/(1.0 + timestep*ce*e*e) - e)/timestep - (1.0 - track)*e;
delta_r = track*eps*(e - gr*r) - (1.0 - track)*r;` };

export default async function (cfg: { ce?: number[]; D_e?: number; eps?: number; semi?: boolean; g?: Record<string, number> }) {
  const N = 512, tw = 9, y0 = 100, x0 = 40, x1 = 340, y1 = y0 + 150;
  for (const ce of cfg.ce ?? [0.5, 1, 2, 4]) {
    const l = await makeLab(cfg.semi ? SEMI : RULE, N, { ce, ...(cfg.D_e ? { D_e: cfg.D_e } : {}), ...(cfg.eps ? { eps: cfg.eps } : {}), ...cfg.g }, 'rest');
    const { state, params } = await l.sim.readRegion(0, 0, N, N);
    const S4 = l.layout.S * 4, P4 = l.layout.P * 4, it = l.layout.paramNames.indexOf('track');
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const px = x + 0.5, py = y + 0.5, i = y * N + x;
      const on = (Math.abs(py - y0) <= tw && px >= x0 && px <= x1 + tw) || (Math.abs(px - x1) <= tw && py >= y0 - tw && py <= y1);
      params[i * P4 + it] = on ? 1 : 0;
      if (on && py < y0 + tw + 1 && px < x0 + 10) state[i * S4 + 1] = 0.25;
      if (on && py < y0 + tw + 1 && px >= x0 + 10 && px < x0 + 20) state[i * S4] = 1;
    }
    l.sim.writeRegion(0, 0, N, N, params, state);
    // the front: the furthest cell along the straight with e over 0.3; then the bottom of the down leg
    let tA = 0, tB = 0, tEnd = 0, on = 0, rOn = 0, onT = 0, rT = 0, dead = false;
    const spot = (st: Float32Array, k: number) => st[(y0 * N + 200) * S4 + k];
    for (let n = 10; n <= 12000; n += 10) {
      await l.run(10);
      const { state: st } = await l.read();
      const at = (x: number, y: number) => st[(y * N + x) * S4] > 0.3;
      if (!tA && at(100, y0)) tA = n;
      if (!tB && at(300, y0)) tB = n;
      if (!tEnd && at(x1, y1 - 5)) tEnd = n;
      if (spot(st, 0) > 0.3) { if (!on) on = n; onT = n - on; }
      if (spot(st, 1) > 0.1) { if (!rOn) rOn = n; rT = n - rOn; }
      if (n > 300 && !tB && !st.some((v, i) => i % S4 === 0 && v > 0.3)) { dead = true; break; }
    }
    log(`ce ${ce}: ${tA && tB ? `speed ${(200 / (tB - tA)).toFixed(3)} cells/step` : 'no pulse'}, ${tEnd ? `round the corner, at the end by ${tEnd}` : dead ? 'died' : 'not round the corner'}; e over 0.3 for ${onT}, r over 0.1 for ${rT} steps at a spot`);
  }
}
