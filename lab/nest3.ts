// Nested bubbles 3, a window (Dan): Nested bubbles 2 from one big bubble whose size is set by content, as in Gray-Scott
// Bubbles (content): content c, seeded with the bubble, spreads inside it and is held in by its edge (div(g grad c), g
// ~ 1 inside, ~0 outside, written conservatively); diluted below target, the bubble's kill rises and it stops growing.
//   node lab/run.mjs nest3 '{"at":[5000,20000],"set":{"kc":0.01},"c0":100}'
import { NESTED_BUBBLES_2, type RuleDef } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

// the shape memory: carried as amounts in step with the content (each moved exactly as c is, so amount / c, the memory,
// stays as seeded however the bubble grows): mx, my the aspect (2-fold: how stretched, which way), sx, sy the squareness
// (4-fold); at its edge (its normal from grad b1) the bubble grows a little faster where the memory says it's longer
const MEM = ['mx', 'my', 'sx', 'sy'];
const conserved = (q: string) => `delta_${q} = D_c*0.5*(laplacian_g${q} + g*laplacian_${q} - ${q}*laplacian_g);\ndelta_g${q} = (g*${q} - g${q})/timestep;`;
const rule = (o: Record<string, number>, c0: number, r: number, mem: number[]): RuleDef => {
  const extra = { target: 1, kc: 0.01, D_c: 0.2, ka: 0, ks: 0, kq: 0.002, Du: 0.12, al: 0.6, ur: 0.0005, ...o };
  return {
    ...NESTED_BUBBLES_2,
    reagents: [...NESTED_BUBBLES_2.reagents, 'c', 'g', 'gc', ...MEM.flatMap((m) => [m, 'g' + m]), 'u', 'ux', 'uy', 'pmx', 'pmy'],
    params: [...NESTED_BUBBLES_2.params.map((q) => (q.name in o ? { ...q, value: o[q.name] } : q)),
      ...Object.entries(extra).map(([name, value]) => ({ name, value, min: 0, max: 1000 }))],
    formula: NESTED_BUBBLES_2.formula
      .replace('delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k)*b1;', `// diluted below target, the bubble's kill rises: it stops growing
float ci = 1.0/max(c, 0.001);
float gx = x_gradient_b1;
float gy = y_gradient_b1;
float gg = gx*gx + gy*gy + 1e-5;
float c2 = (gx*gx - gy*gy)/gg;
float s2 = 2.0*gx*gy/gg;
float c4 = c2*c2 - s2*s2;
float s4 = 2.0*c2*s2;
float shape = ka*(clamp(mx*ci, -1.0, 1.0)*c2 + clamp(my*ci, -1.0, 1.0)*s2) + ks*(clamp(sx*ci, -1.0, 1.0)*c4 + clamp(sy*ci, -1.0, 1.0)*s4);
// the shape as an attractor: u, the bubble blurred by a kernel stretched as the memory says (pm, the memory spread out
// past the edge); at the edge u reads ~0.5 on a flat side, less at a tip: grow where it's more, retreat where less
float uxx = x_gradient_ux;
float uyy = y_gradient_uy;
float uxy = 0.5*(x_gradient_uy + y_gradient_ux);
float k1 = k + kc*clamp(1.0 - c/target, 0.0, 1.0) - shape + kq*smoothstep(1.5*target, 1.1*target, c)*(0.5 - u);
delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k1)*b1;`)
      + `
// content: spreads inside the bubble, held in by its edge; div(g grad c) as (lap(g c) + g lap c - c lap g)/2 (none made or lost)
delta_c = D_c*0.5*(laplacian_gc + g*laplacian_c - c*laplacian_g);
delta_g = (max(in1, 0.001) - g)/timestep;
delta_gc = (g*c - gc)/timestep;
delta_u = Du*(laplacian_u + al*(pmx*(uxx - uyy) + 2.0*pmy*uxy)) + ur*(in1 - u);
delta_ux = (x_gradient_u - ux)/timestep;
delta_uy = (y_gradient_u - uy)/timestep;
delta_pmx = 0.2*laplacian_pmx + 0.05*in1*(clamp(mx*ci, -1.0, 1.0) - pmx);
delta_pmy = 0.2*laplacian_pmy + 0.05*in1*(clamp(my*ci, -1.0, 1.0) - pmy);
${MEM.map(conserved).join('\n')}`,
    rest: [...NESTED_BUBBLES_2.rest, 0, 0.001, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    seed: [...NESTED_BUBBLES_2.seed, ...Array(16).fill(null)],
    seedNoise: [...NESTED_BUBBLES_2.seedNoise, ...Array(16).fill(0)],
    initial: [
      { chem: 'a1', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
      { chem: 'a2', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
      { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
      { chem: 'a1', op: 'overwrite', fill: { type: 'constant', value: 0.4022 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r } },
      { chem: 'b1', op: 'overwrite', fill: { type: 'constant', value: 0.3816 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r } },
      { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r } },
      { chem: 'b3', op: 'overwrite', fill: { type: 'white_noise', low: 0, high: 0.5 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r } },
      { chem: 'c', op: 'overwrite', fill: { type: 'constant', value: c0 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r } },
      { chem: 'g', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r } },
      { chem: 'gc', op: 'overwrite', fill: { type: 'constant', value: c0 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r } },
      ...MEM.flatMap((m, i) => [m, 'g' + m].map((chem) => ({ chem, op: 'overwrite' as const, fill: { type: 'constant' as const, value: c0 * mem[i] }, shape: { type: 'circle' as const, cx: 0.5, cy: 0.5, r } }))),
    ],
  };
};

export default async function (cfg: { N?: number; at?: number[]; set?: Record<string, number>; tag?: string; c0?: number; r?: number; aspect?: number; aspectAngle?: number; square?: number; squareAngle?: number }) {
  const N = cfg.N ?? 384, tag = cfg.tag ?? 'n3';
  const lab = await makeLab(rule(cfg.set ?? {}, cfg.c0 ?? 100, cfg.r ?? 0.025, (() => {
    const e = cfg.aspect ?? 0, a = (cfg.aspectAngle ?? 0) * Math.PI / 180, q = cfg.square ?? 0, b = (cfg.squareAngle ?? 0) * Math.PI / 180;
    return [e * Math.cos(2 * a), e * Math.sin(2 * a), q * Math.cos(4 * b), q * Math.sin(4 * b)];
  })()), N, {}, 'initial');
  const S4 = lab.layout.S * 4, R = lab.layout.reagents, ix = (n: string) => R.indexOf(n);
  const [b1, b2, b3, c, n] = ['b1', 'b2', 'b3', 'c', 'n'].map(ix);
  let t = 0;
  for (const T of cfg.at ?? [5000, 20000]) {
    await lab.run(T - t); t = T;
    const st = (await lab.read()).state;
    let h1 = 0, h2 = 0, ct = 0, cin = 0, nmax = 0, bad = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < N * N; i++) { const v = st[i * S4 + b1]; if (!Number.isFinite(v + st[i * S4 + c])) bad++; ct += st[i * S4 + c]; nmax = Math.max(nmax, st[i * S4 + n]); if (v > 0.12) { h1++; const x = i % N, y = (i / N) | 0; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; cin += st[i * S4 + c]; if (st[i * S4 + b2] > 0.12) h2++; } }
    const mxx = sxx / h1 - (sx / h1) ** 2, myy = syy / h1 - (sy / h1) ** 2, mxy = sxy / h1 - (sx / h1) * (sy / h1), tr = (mxx + myy) / 2, dd = Math.sqrt(((mxx - myy) / 2) ** 2 + mxy * mxy);
    const asp = Math.sqrt((tr + dd) / Math.max(tr - dd, 1e-9)), ang = (0.5 * Math.atan2(2 * mxy, mxx - myy) * 180) / Math.PI;
    log(`${tag} t=${T}: aspect ${asp.toFixed(2)} at ${ang.toFixed(0)}°, big ${(100 * h1 / N / N).toFixed(1)}% (r ~${Math.sqrt(h1 / Math.PI).toFixed(0)}), sub in big ${(100 * h2 / Math.max(h1, 1)).toFixed(0)}%, content total ${ct.toFixed(0)}, mean inside ${(cin / Math.max(h1, 1)).toFixed(3)}, n max ${nmax.toFixed(2)}${bad ? ` NaN ${bad}` : ''}`);
    await saveFrame(`${tag}-${String(T).padStart(6, '0')}.png`, lab, {
      ri: b2, lo: 0, hi: 0.4, scale: 1, caption: `${tag} t=${T}`,
      mix: [{ ri: b1, lo: 0.1, hi: 0.4, color: [170, 110, 40] }, { ri: b2, lo: 0.1, hi: 0.4, color: [50, 90, 190] }, { ri: b3, lo: 0.1, hi: 0.4, color: [60, 200, 60] }],
    });
  }
  log(`${tag} done`);
}
