// node lab/run.mjs coral-sparks '{}'
// Coral sparks (builtin 137, its rule): Coral runner (136) with sparks the sim places itself: b, a blur of the coral (its track m relaxing with
// diffusion, ~10 cells), is high where the coral branches; where a pulse (e) passes a fork (b over th) with fuel (j)
// to spare, a spark (z) lights. While it's lit it rings, driving a wave (u, v) and burning its fuel; out of fuel it goes
// out, and the fuel comes back slowly. The ripples eat the coral (d) near the spark, kw*u², so the pulses' track is cut
// and the coral regrows round the hole, a different shape. Does it keep rewiring itself, and not eat the whole maze?
// Logged every 1000: coral cells, cells lit (z), sparks lit since the last line, and the share of the maze each pulse
// reached.
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const RULES = [R.CORAL_SPARKS, R.CORAL_SPARKS_2, R.CORAL_SPARKS_3, R.CORAL_SPARKS_4, R.CORAL_SPARKS_5, R.CORAL_SPARKS_6, R.CORAL_SPARKS_7, R.CORAL_SPARKS_8, R.CORAL_SPARKS_9, R.CORAL_SPARKS_10, R.CORAL_SPARKS_11, R.CORAL_SPARKS_12, R.CORAL_SPARKS_13, R.CORAL_SPARKS_14, R.CORAL_SPARKS_15];

export default async function (cfg: { seed?: number; grid?: boolean; dbg?: number; nopace?: boolean; v?: number; border?: boolean; from?: number; calm?: number; pr?: number; steps?: number; grow?: number; period?: number; video?: number; every?: number; g?: Record<string, number> }) {
  const N = 512, steps = cfg.steps ?? 40000, period = cfg.period ?? 3000;
  const RULE: R.RuleDef = { ...RULES[(cfg.v ?? 1) - 1], name: 'coral sparks (lab)', initial: [] };
  const l = await makeLab(RULE, N, { period, ...cfg.g }, 'rest');
  const { state, params } = await l.sim.readRegion(0, 0, N, N);
  const S4 = l.layout.S * 4, P4 = l.layout.P * 4, pn = l.layout.paramNames, rg = l.layout.reagents;
  const P = (n: string) => pn.indexOf(n), Rg = (n: string) => rg.indexOf(n);
  const ic = Rg('c'), id = Rg('d'), ie = Rg('e'), ir = Rg('r'), ick = Rg('clock'), ib = Rg('b'), iz = Rg('z'), ij = Math.max(Rg('j'), Rg('q')), v2 = Rg('q') >= 0, iu = Rg('u');
  const grow = cfg.grow ?? 6000;
  // (seed: a different, random start, so runs differ)
  let rs = cfg.seed ?? 0; const rnd = () => ((rs = (rs * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, rr = Math.hypot(x - 256, y - 256), edge = Math.min(x, N - 1 - x, y, N - 1 - y);
    if (rr < 20) { state[i * S4 + ic] = 0.5; state[i * S4 + id] = 0.25 + (cfg.seed ? 0.1 * (rnd() - 0.5) : 0.05 * Math.sin(x * 0.7 + y * 1.3)); }
    if (!cfg.nopace && rr < (cfg.calm ?? 40)) params[i * P4 + P('calm')] = 1;
    if (!cfg.nopace && rr < (cfg.pr ?? 10)) params[i * P4 + P('pace')] = 0.3;
    params[i * P4 + P('sponge')] = (cfg.g?.sponge ?? 0.002) + (cfg.border && edge < 30 ? 0.3 * ((30 - edge) / 30) ** 2 : 0);
    // (the clock offset so the first kick comes at `grow`)
    state[i * S4 + ick] = -grow + period * 0.97;
  }
  l.sim.writeRegion(0, 0, N, N, params, state);
  const c = (r: number, g: number, b: number) => [r, g, b] as [number, number, number];
  const mix = [{ ri: id, lo: 0, hi: 0.4, color: c(110, 110, 120) }, { ri: ir, lo: 0, hi: 0.35, color: c(90, 30, 20) }, { ri: ie, lo: 0, hi: 1, color: c(255, 90, 40) },
    ...(v2 ? [{ ri: ij, lo: 0, hi: 1, color: c(150, 80, 15) }] : []), { ri: iu, lo: 0, hi: 0.3, abs: true, color: c(60, 150, 255) }, { ri: iz, lo: 0, hi: 1, color: c(255, 240, 60) }, ...(Rg('e2') >= 0 ? [{ ri: Rg('e2'), lo: 0, hi: 1, color: c(80, 255, 100) }] : []), ...(Rg('e3') >= 0 ? [{ ri: Rg('e3'), lo: 0, hi: 1, color: c(190, 90, 255) }] : []), ...(Rg('h') >= 0 ? [{ ri: Rg('h'), lo: 0, hi: 1, color: c(90, 165, 205) }] : []), { ri: ip(), lo: 0, hi: 0.3, color: c(255, 0, 255), param: true }];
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
    { const bad = rg.filter((_, q) => { for (let i = 0; i < N * N; i++) if (!Number.isFinite(st[i * S4 + q])) return true; return false; }); if (bad.length) { const qb = rg.indexOf(bad[0]); let i0 = 0; while (Number.isFinite(st[i0 * S4 + qb])) i0++; log(rg.map((n, q) => `${n} ${st[i0 * S4 + q]}`).join(', ')); log(`NaN at ${n} in ${bad.join(' ')}, first at (${i0 % N}, ${Math.floor(i0 / N)})`); break; } }
    { let mx = 0, at = 0; for (let i = 0; i < N * N; i++) { const q = Math.abs(st[i * S4 + id]) + Math.abs(st[i * S4 + ic] - 1) * 0; if (q > mx) { mx = q; at = i; } } if (n < 0) log(`${n} dmax ${mx.toFixed(3)} at (${at % N}, ${Math.floor(at / N)}) c ${st[at * S4 + ic].toFixed(3)} u ${st[at * S4 + iu].toExponential(2)} z ${st[at * S4 + iz]} b ${st[at * S4 + ib].toFixed(3)}`); }
    if (cfg.dbg && n >= cfg.dbg) { const q2 = Rg('e2'); let mx = 0, at = 0; for (let i = 0; i < N * N; i++) { const x = Math.abs(st[i * S4 + q2]); if (x > mx) { mx = x; at = i; } } if (cfg.grid) { const ax = at % N, ay = Math.floor(at / N); for (const [nm, q] of [['e2', q2], ['d', id], ['w', Math.max(Rg('w'), Rg('fl'))], ['r2', Rg('r2')]] as [string, number][]) log(nm + ': ' + [-2, -1, 0, 1, 2].map((dy) => [-2, -1, 0, 1, 2].map((dx) => st[((ay + dy) * N + ax + dx) * S4 + q].toPrecision(2)).join(' ')).join(' | ')); }
      let nf = 0; for (let i = 0; i < N * N; i++) if (st[i * S4 + q2] > 0.3) nf++;
      log(`${n} fuse cells ${nf} |e2|max ${mx.toPrecision(3)} at (${at % N}, ${Math.floor(at / N)}) d ${st[at * S4 + id].toFixed(3)} u ${st[at * S4 + iu].toFixed(3)} w ${st[at * S4 + Math.max(Rg('w'), Rg('fl'))].toExponential(2)}`); }
    if (n % 1000 === 0) {
      let qmax = 0, coral = 0, zc = 0, bmax = 0, umax = 0, jlo = 0;
      const bh = new Array(10).fill(0);
      for (let i = 0; i < N * N; i++) {
        if (st[i * S4 + id] > 0.2) { coral++; bh[Math.min(9, Math.floor(st[i * S4 + ib] * 10))]++; }
        if (st[i * S4 + iz] > 0.5) zc++;
        if (v2 ? st[i * S4 + ij] > 0.5 : st[i * S4 + ij] < 0.5) jlo++; qmax = Math.max(qmax, st[i * S4 + ij]);
        bmax = Math.max(bmax, st[i * S4 + ib]); umax = Math.max(umax, Math.abs(st[i * S4 + iu]));
      }
      log(`${n}: coral ${coral}  lit ${zc} (sparks so far ${lit})  ${v2 ? 'charged' : 'spent'} ${jlo}  qmax ${qmax.toFixed(2)}  bmax ${bmax.toFixed(2)}  |u|max ${umax.toFixed(3)}  b on coral ${bh.map((v) => (v / Math.max(1, coral) * 100).toFixed(0)).join(' ')}`);
    }
    if (cfg.video && n >= (cfg.from ?? 0) && n % cfg.video === 0) await saveFrame(`video/f${String(n / cfg.video).padStart(5, '0')}.png`, l, { ri: id, lo: 0, hi: 0.4, scale: 1, mix, caption: `step ${n}  ${cap}` });
    if (Math.floor(n / 5000) !== Math.floor((n - dn) / 5000)) await saveFrame(`at-${n}.png`, l, { ri: id, lo: 0, hi: 0.4, scale: 1, mix, caption: `step ${n}` });
  }
}
