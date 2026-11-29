// node lab/run.mjs coral-sparks '{}'
// Coral runner (builtin 136) with sparks the sim places itself: b, a blur of the coral (its track m relaxing with
// diffusion, ~10 cells), is high where the coral branches; where a pulse (e) passes a fork (b over th) with fuel (j)
// to spare, a spark (z) lights. While it's lit it rings, driving a wave (u, v) and burning its fuel; out of fuel it goes
// out, and the fuel comes back slowly. The ripples eat the coral (d) near the spark, kw*u², so the pulses' track is cut
// and the coral regrows round the hole, a different shape. Does it keep rewiring itself, and not eat the whole maze?
// Logged every 1000: coral cells, cells lit (z), sparks lit since the last line, and the share of the maze each pulse
// reached.
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const M = 'abs(inv - smoothstep(lo, hi, d))';
export const RULE: R.RuleDef = {
  name: 'coral sparks (lab)', description: '', reagents: ['c', 'd', 'e', 'r', 'clock', 'b', 'z', 'j', 'u', 'v'], rest: [1, 0, 0, 0, 0, 0, 0, 1, 0, 0],
  seed: Array(10).fill(null), seedNoise: Array(10).fill(0),
  params: [{ name: 'timestep', value: 1, min: 0, max: 1 }, { name: 'Dc', value: 0.3, min: 0, max: 1 }, { name: 'Dd', value: 0.15, min: 0, max: 1 },
    { name: 'F', value: 0.0545, min: 0, max: 0.1 }, { name: 'k', value: 0.062, min: 0, max: 0.1 },
    { name: 'lo', value: 0.12, min: 0, max: 1 }, { name: 'hi', value: 0.25, min: 0, max: 1 }, { name: 'inv', value: 0, min: 0, max: 1 },
    { name: 'D_e', value: 0.2, min: 0, max: 0.25 }, { name: 'ce', value: 0.5, min: 0, max: 1.5 }, { name: 'ea', value: 0.05, min: 0, max: 0.5 },
    { name: 'eps', value: 0.0005, min: 0, max: 0.01 }, { name: 'gr', value: 2.5, min: 0, max: 10 },
    { name: 'pace', value: 0, min: 0, max: 1 }, { name: 'period', value: 3000, min: 200, max: 20000 },
    { name: 'Db', value: 0.24, min: 0, max: 0.24 }, { name: 'kb', value: 0.0025, min: 0, max: 0.1 }, { name: 'th', value: 0.6, min: 0, max: 1 },
    { name: 'zi', value: 0.2, min: 0, max: 1 }, { name: 'jon', value: 0.9, min: 0, max: 1 }, { name: 'joff', value: 0.2, min: 0, max: 1 },
    { name: 'burn', value: 0.002, min: 0, max: 0.05 }, { name: 'jr', value: 0.00005, min: 0, max: 0.01 },
    { name: 'amp', value: 0.15, min: 0, max: 2 }, { name: 'omega', value: 0.1047, min: 0.01, max: 1 }, { name: 'c2', value: 0.3, min: 0, max: 0.45 },
    { name: 'sponge', value: 0.002, min: 0, max: 1 }, { name: 'kw', value: 2, min: 0, max: 50 }, { name: 'uk', value: 0.1, min: 0, max: 1 }, { name: 'ui', value: 0.02, min: 0, max: 1 }, { name: 'calm', value: 0, min: 0, max: 1 }],
  paintable: ['pace', 'sponge', 'calm'],
  formula: `delta_c = Dc*laplacian_c - c*d*d + F*(1.0 - c);
delta_d = Dd*laplacian_d + c*d*d - (F + k)*d + (d/(1.0 + timestep*(1.0 - calm)*kw*max(u*u - uk*uk, 0.0)) - d)/timestep;
delta_e = ${M}*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + pace*step(0.97, clock/period - floor(clock/period))) - (1.0 - ${M})*e;
delta_r = ${M}*eps*(e - gr*r) - (1.0 - ${M})*r;
delta_clock = 1.0;
delta_b = Db*laplacian_b + kb*(${M} - b);
delta_z = (1.0 - calm)*zi*step(0.5, e)*step(th, b)*step(jon, j)*step(u*u, ui*ui)*(1.0 - z) - 0.05*z*step(j, joff);
delta_j = jr*(1.0 - j) - burn*z;
delta_v = ((v + timestep*(c2*laplacian_u + amp*z*sin(omega*clock)))/(1.0 + timestep*sponge) - v)/timestep;
delta_u = (v + timestep*(c2*laplacian_u + amp*z*sin(omega*clock)))/(1.0 + timestep*sponge) - sponge*u;`,
  view: { reagent: 'd', low: 0, high: 0.4 }, initial: [],
};

export default async function (cfg: { from?: number; calm?: number; pr?: number; steps?: number; grow?: number; period?: number; video?: number; every?: number; g?: Record<string, number> }) {
  const N = 512, steps = cfg.steps ?? 40000, period = cfg.period ?? 3000;
  const l = await makeLab(RULE, N, { period, ...cfg.g }, 'rest');
  const { state, params } = await l.sim.readRegion(0, 0, N, N);
  const S4 = l.layout.S * 4, P4 = l.layout.P * 4, pn = l.layout.paramNames, rg = l.layout.reagents;
  const P = (n: string) => pn.indexOf(n), Rg = (n: string) => rg.indexOf(n);
  const ic = Rg('c'), id = Rg('d'), ie = Rg('e'), ir = Rg('r'), ick = Rg('clock'), ib = Rg('b'), iz = Rg('z'), ij = Rg('j'), iu = Rg('u');
  const grow = cfg.grow ?? 6000;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, rr = Math.hypot(x - 256, y - 256), edge = Math.min(x, N - 1 - x, y, N - 1 - y);
    if (rr < 20) { state[i * S4 + ic] = 0.5; state[i * S4 + id] = 0.25 + 0.05 * Math.sin(x * 0.7 + y * 1.3); }
    if (rr < (cfg.calm ?? 40)) params[i * P4 + P('calm')] = 1;
    if (rr < (cfg.pr ?? 10)) params[i * P4 + P('pace')] = 0.3;
    params[i * P4 + P('sponge')] = (cfg.g?.sponge ?? 0.002) + (edge < 30 ? 0.3 * ((30 - edge) / 30) ** 2 : 0);
    // (the clock offset so the first kick comes at `grow`)
    state[i * S4 + ick] = -grow + period * 0.97;
  }
  l.sim.writeRegion(0, 0, N, N, params, state);
  const c = (r: number, g: number, b: number) => [r, g, b] as [number, number, number];
  const mix = [{ ri: id, lo: 0, hi: 0.4, color: c(110, 110, 120) }, { ri: ir, lo: 0, hi: 0.35, color: c(90, 30, 20) }, { ri: ie, lo: 0, hi: 1, color: c(255, 90, 40) },
    { ri: iu, lo: 0, hi: 0.3, abs: true, color: c(60, 150, 255) }, { ri: iz, lo: 0, hi: 1, color: c(255, 240, 60) }, { ri: ip(), lo: 0, hi: 0.3, color: c(255, 0, 255), param: true }];
  function ip() { return P('pace'); }
  const cap = 'grey: coral  red: pulse (dim: recovery)  blue: ripples  yellow: sparks  magenta: pacemaker';
  const every = cfg.every ?? 50;
  const reach = new Uint8Array(N * N), was = new Uint8Array(N * N);
  let pulse = -1, lit = 0;
  for (let n = 0, dn = every; n + dn <= steps; ) {
    // (in steps of every, or of video once it's recording)
    dn = cfg.video && n >= (cfg.from ?? 0) ? cfg.video : every;
    await l.run(dn);
    n += dn;
    const { state: st } = await l.read();
    // (a spark is lit when a cell's z goes over 0.5, counted once per connected-ish blob by only counting cells that had
    // no lit neighbour)
    for (let i = 0; i < N * N; i++) {
      const on = st[i * S4 + iz] > 0.5 ? 1 : 0;
      if (on && !was[i]) { const x = i % N, y = (i - x) / N; let nb = 0; for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const q = (y + dy) * N + x + dx; if (q >= 0 && q < N * N && was[q]) nb = 1; } if (!nb) lit++; }
    }
    for (let i = 0; i < N * N; i++) was[i] = st[i * S4 + iz] > 0.5 ? 1 : 0;
    const k = Math.floor((n - grow) / period);
    if (n >= grow && k !== pulse) {
      if (pulse >= 0) {
        let maze = 0, got = 0;
        for (let i = 0; i < N * N; i++) if (st[i * S4 + id] > 0.2) { maze++; if (reach[i]) got++; }
        log(`pulse ${pulse}: reached ${(got / Math.max(1, maze) * 100).toFixed(0)}% of the maze`);
      }
      pulse = k; reach.fill(0);
    }
    for (let i = 0; i < N * N; i++) if (st[i * S4 + ie] > 0.3) reach[i] = 1;
    { const bad = rg.filter((_, q) => { for (let i = 0; i < N * N; i++) if (!Number.isFinite(st[i * S4 + q])) return true; return false; }); if (bad.length) { let i0 = 0; while (Number.isFinite(st[i0 * S4 + id])) i0++; log(`NaN at ${n} in ${bad.join(' ')}, first at (${i0 % N}, ${Math.floor(i0 / N)})`); break; } }
    { let mx = 0, at = 0; for (let i = 0; i < N * N; i++) { const q = Math.abs(st[i * S4 + id]) + Math.abs(st[i * S4 + ic] - 1) * 0; if (q > mx) { mx = q; at = i; } } if (n < 0) log(`${n} dmax ${mx.toFixed(3)} at (${at % N}, ${Math.floor(at / N)}) c ${st[at * S4 + ic].toFixed(3)} u ${st[at * S4 + iu].toExponential(2)} z ${st[at * S4 + iz]} b ${st[at * S4 + ib].toFixed(3)}`); }
    if (n % 1000 === 0) {
      let coral = 0, zc = 0, bmax = 0, umax = 0, jlo = 0;
      const bh = new Array(10).fill(0);
      for (let i = 0; i < N * N; i++) {
        if (st[i * S4 + id] > 0.2) { coral++; bh[Math.min(9, Math.floor(st[i * S4 + ib] * 10))]++; }
        if (st[i * S4 + iz] > 0.5) zc++;
        if (st[i * S4 + ij] < 0.5) jlo++;
        bmax = Math.max(bmax, st[i * S4 + ib]); umax = Math.max(umax, Math.abs(st[i * S4 + iu]));
      }
      log(`${n}: coral ${coral}  lit ${zc} (sparks so far ${lit})  spent ${jlo}  bmax ${bmax.toFixed(2)}  |u|max ${umax.toFixed(3)}  b on coral ${bh.map((v) => (v / Math.max(1, coral) * 100).toFixed(0)).join(' ')}`);
    }
    if (cfg.video && n >= (cfg.from ?? 0) && n % cfg.video === 0) await saveFrame(`video/f${String(n / cfg.video).padStart(5, '0')}.png`, l, { ri: id, lo: 0, hi: 0.4, scale: 1, mix, caption: `step ${n}  ${cap}` });
    if (Math.floor(n / 5000) !== Math.floor((n - dn) / 5000)) await saveFrame(`at-${n}.png`, l, { ri: id, lo: 0, hi: 0.4, scale: 1, mix, caption: `step ${n}` });
  }
}
