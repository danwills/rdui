// Nested bubbles, a window with a shape memory (Dan: a stored memory of the window's shape, how round and what aspect,
// that it grows into): the memory, carried in the window, is its centre (ox, oy: where it was seeded), its size ms
// (cells), its aspect and angle (ea, eb: ln aspect × (cos 2θ, sin 2θ)) and its roundness mn (a superellipse's power:
// 2 an ellipse, higher a rounder-cornered rectangle). Each is spread evenly through the window (Σ g_j (q_j − q_i), g ~ 1
// inside, ~0 outside: an even value stays even, and the cells the window grows into take it on). Each cell, knowing
// where it is (X, Y), measures itself against the template; outside it the window's kill rises, as though a neighbouring
// window pressed there, so the window fills the template and stops.
//   node lab/run.mjs nest4 '{"at":[10000,30000],"size":100,"aspect":1.6,"angle":20,"round":4}'
import { NESTED_BUBBLES_2, type RuleDef } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

// (with 'one', spread by the same steps: each memory read as amount / one, exact even where it's thinned, as at the
// window's growing edge, where it's only just arriving)
const MEM = ['one', 'ox', 'oy', 'ms', 'ea', 'eb', 'mn'];
const spread = (q: string) => `delta_${q} = Dm*0.5*(laplacian_g${q} + g*laplacian_${q} - ${q}*laplacian_g);\ndelta_g${q} = (in1*${q} - g${q})/timestep;`;

const rule = (o: Record<string, number>, N: number, mem: number[], r: number): RuleDef => {
  const extra = { kt: 0.01, Dm: 0.2, ...o };
  const seed = { type: 'circle' as const, cx: mem[1] / N, cy: mem[2] / N, r };
  return {
    ...NESTED_BUBBLES_2,
    reagents: [...NESTED_BUBBLES_2.reagents, 'X', 'Y', 'g', ...MEM.flatMap((m) => [m, 'g' + m])],
    params: [...NESTED_BUBBLES_2.params.map((q) => (q.name in o ? { ...q, value: o[q.name] } : q)),
      ...Object.entries(extra).map(([name, value]) => ({ name, value, min: 0, max: 1000 }))],
    formula: NESTED_BUBBLES_2.formula
      .replace('delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k)*b1;', `// the template: this cell's place relative to the window's centre, turned to its angle, as a superellipse radius
float known = step(1e-6, one);
float io = 1.0/max(one, 1e-6);
float dx = X - ox*io;
float dy = Y - oy*io;
float e1 = ea*io;
float e2 = eb*io;
float th = 0.5*atan2(e2, e1 + 1e-9);
float asp = exp(sqrt(e1*e1 + e2*e2));
float sz = max(ms*io, 1.0);
float u = (cos(th)*dx + sin(th)*dy)/(sz*sqrt(asp));
float v = (cos(th)*dy - sin(th)*dx)*sqrt(asp)/sz;
float pw = max(mn*io, 1.0);
float fr = pow(pow(abs(u), pw) + pow(abs(v), pw), 1.0/pw);
// outside it, kill raised: the window stops there (where the memory hasn't reached yet, no say)
float k1 = k + kt*known*smoothstep(1.0, 1.04, fr);
delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k1)*b1;`)
      + `
delta_X = 0.0;
delta_Y = 0.0;
delta_g = (in1 - g)/timestep;
${MEM.map(spread).join('\n')}`,
    rest: [...NESTED_BUBBLES_2.rest, 0, 0, 0, ...MEM.flatMap(() => [0, 0])],
    seed: [...NESTED_BUBBLES_2.seed, ...Array(3 + 2 * MEM.length).fill(null)],
    seedNoise: [...NESTED_BUBBLES_2.seedNoise, ...Array(3 + 2 * MEM.length).fill(0)],
    initial: [
      { chem: 'a1', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
      { chem: 'a2', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
      { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
      { chem: 'X', op: 'overwrite', fill: { type: 'ramp', from: 0, to: N, axis: 'x' }, shape: { type: 'everywhere' } },
      { chem: 'Y', op: 'overwrite', fill: { type: 'ramp', from: 0, to: N, axis: 'y' }, shape: { type: 'everywhere' } },
      { chem: 'a1', op: 'overwrite', fill: { type: 'constant', value: 0.4022 }, shape: seed },
      { chem: 'b1', op: 'overwrite', fill: { type: 'constant', value: 0.3816 }, shape: seed },
      { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: seed },
      { chem: 'b3', op: 'overwrite', fill: { type: 'white_noise', low: 0, high: 0.5 }, shape: seed },
      { chem: 'g', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: seed },
      ...MEM.flatMap((m, i) => [m, 'g' + m].map((chem) => ({ chem, op: 'overwrite' as const, fill: { type: 'constant' as const, value: mem[i] }, shape: seed }))),
    ],
  };
};

export default async function (cfg: { N?: number; at?: number[]; set?: Record<string, number>; tag?: string; cx?: number; cy?: number; size?: number; aspect?: number; angle?: number; round?: number; r?: number; probe?: boolean; cut?: { at: number; disks: [number, number, number][]; all?: boolean } }) {
  const N = cfg.N ?? 384, tag = cfg.tag ?? 'n4';
  const L = Math.log(cfg.aspect ?? 1), th = ((cfg.angle ?? 0) * Math.PI) / 180;
  const mem = [1, (cfg.cx ?? 0.5) * N, (cfg.cy ?? 0.5) * N, cfg.size ?? 100, L * Math.cos(2 * th), L * Math.sin(2 * th), cfg.round ?? 2];
  const def = rule(cfg.set ?? {}, N, mem, cfg.r ?? 0.025);
  const lab = await makeLab(def, N, {}, 'initial');
  const S4 = lab.layout.S * 4, R = lab.layout.reagents, ix = (n: string) => R.indexOf(n);
  const [b1, b2, b3, ms, one] = ['b1', 'b2', 'b3', 'ms', 'one'].map(ix);
  let t = 0;
  for (const T of cfg.at ?? [10000, 30000]) {
    // (a cut, as Erase makes one: every reagent but where the cell is back to rest, in disks)
    if (cfg.cut && t < cfg.cut.at && T >= cfg.cut.at) {
      await lab.run(cfg.cut.at - t); t = cfg.cut.at;
      const { state } = await lab.read(), keep = cfg.cut.all ? [] : [ix('X'), ix('Y')];
      for (const [cx, cy, r] of cfg.cut.disks) for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) {
        const i = (((cy + y + N) % N) * N + ((cx + x + N) % N)) * S4;
        def.rest.forEach((v, j) => { if (!keep.includes(j)) state[i + j] = v ?? 0; });
      }
      lab.sim.writeRegion(0, 0, N, N, undefined, state);
      log(`${tag} cut at ${t}`);
    }
    await lab.run(T - t); t = T;
    const st = (await lab.read()).state;
    if (cfg.probe) log('NaN by reagent ' + R.map((n, j) => { let k = 0; for (let i = 0; i < N * N; i++) if (!Number.isFinite(st[i * S4 + j])) k++; return k ? n + ':' + k : ''; }).filter(Boolean).join(' '));
    if (cfg.probe) { const c = ((N / 2) * N + N / 2) * S4; log('centre ' + R.map((n, j) => n + '=' + st[c + j].toPrecision(3)).join(' ')); }
    let h1 = 0, h2 = 0, bad = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, msum = 0;
    for (let i = 0; i < N * N; i++) {
      const v = st[i * S4 + b1]; if (!Number.isFinite(v + st[i * S4 + ms])) bad++;
      if (v > 0.12) { h1++; msum += st[i * S4 + ms] / Math.max(st[i * S4 + one], 1e-6); const x = i % N, y = (i / N) | 0; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; if (st[i * S4 + b2] > 0.12) h2++; }
    }
    const mxx = sxx / h1 - (sx / h1) ** 2, myy = syy / h1 - (sy / h1) ** 2, mxy = sxy / h1 - (sx / h1) * (sy / h1), tr = (mxx + myy) / 2, dd = Math.sqrt(((mxx - myy) / 2) ** 2 + mxy * mxy);
    const asp = Math.sqrt((tr + dd) / Math.max(tr - dd, 1e-9)), ang = (0.5 * Math.atan2(2 * mxy, mxx - myy) * 180) / Math.PI;
    log(`${tag} t=${T}: area ${h1} (r~${Math.sqrt(h1 / Math.PI).toFixed(0)}), aspect ${asp.toFixed(2)} at ${ang.toFixed(0)}°, size mem mean ${(msum / Math.max(h1, 1)).toFixed(1)}, sub in big ${(100 * h2 / Math.max(h1, 1)).toFixed(0)}%${bad ? ` NaN ${bad}` : ''}`);
    await saveFrame(`${tag}-${String(T).padStart(6, '0')}.png`, lab, {
      ri: b2, lo: 0, hi: 0.4, scale: 1, caption: `${tag} t=${T}`,
      mix: [{ ri: b1, lo: 0.1, hi: 0.4, color: [170, 110, 40] }, { ri: b2, lo: 0.1, hi: 0.4, color: [50, 90, 190] }, { ri: b3, lo: 0.1, hi: 0.4, color: [60, 200, 60] }],
    });
  }
  log(`${tag} done`);
}
