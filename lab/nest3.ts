// Nested bubbles 3, a window (Dan): Nested bubbles 2 from one big bubble whose size is set by content, as in Gray-Scott
// Bubbles (content): content c, seeded with the bubble, spreads inside it and is held in by its edge (div(g grad c), g
// ~ 1 inside, ~0 outside, written conservatively); diluted below target, the bubble's kill rises and it stops growing.
//   node lab/run.mjs nest3 '{"at":[5000,20000],"set":{"kc":0.01},"c0":100}'
import { NESTED_BUBBLES_2, type RuleDef } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const rule = (o: Record<string, number>, c0: number, r: number): RuleDef => {
  const extra = { target: 1, kc: 0.01, D_c: 0.2, ...o };
  return {
    ...NESTED_BUBBLES_2,
    reagents: [...NESTED_BUBBLES_2.reagents, 'c', 'g', 'gc'],
    params: [...NESTED_BUBBLES_2.params.map((q) => (q.name in o ? { ...q, value: o[q.name] } : q)),
      ...Object.entries(extra).map(([name, value]) => ({ name, value, min: 0, max: 1000 }))],
    formula: NESTED_BUBBLES_2.formula
      .replace('delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k)*b1;', `// diluted below target, the bubble's kill rises: it stops growing
float k1 = k + kc*clamp(1.0 - c/target, 0.0, 1.0);
delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k1)*b1;`)
      + `
// content: spreads inside the bubble, held in by its edge; div(g grad c) as (lap(g c) + g lap c - c lap g)/2 (none made or lost)
delta_c = D_c*0.5*(laplacian_gc + g*laplacian_c - c*laplacian_g);
delta_g = (max(in1, 0.001) - g)/timestep;
delta_gc = (g*c - gc)/timestep;`,
    rest: [...NESTED_BUBBLES_2.rest, 0, 0.001, 0],
    seed: [...NESTED_BUBBLES_2.seed, null, null, null],
    seedNoise: [...NESTED_BUBBLES_2.seedNoise, 0, 0, 0],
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
    ],
  };
};

export default async function (cfg: { N?: number; at?: number[]; set?: Record<string, number>; tag?: string; c0?: number; r?: number }) {
  const N = cfg.N ?? 384, tag = cfg.tag ?? 'n3';
  const lab = await makeLab(rule(cfg.set ?? {}, cfg.c0 ?? 100, cfg.r ?? 0.025), N, {}, 'initial');
  const S4 = lab.layout.S * 4, R = lab.layout.reagents, ix = (n: string) => R.indexOf(n);
  const [b1, b2, b3, c, n] = ['b1', 'b2', 'b3', 'c', 'n'].map(ix);
  let t = 0;
  for (const T of cfg.at ?? [5000, 20000]) {
    await lab.run(T - t); t = T;
    const st = (await lab.read()).state;
    let h1 = 0, h2 = 0, ct = 0, cin = 0, nmax = 0, bad = 0;
    for (let i = 0; i < N * N; i++) { const v = st[i * S4 + b1]; if (!Number.isFinite(v + st[i * S4 + c])) bad++; ct += st[i * S4 + c]; nmax = Math.max(nmax, st[i * S4 + n]); if (v > 0.12) { h1++; cin += st[i * S4 + c]; if (st[i * S4 + b2] > 0.12) h2++; } }
    log(`${tag} t=${T}: big ${(100 * h1 / N / N).toFixed(1)}% (r ~${Math.sqrt(h1 / Math.PI).toFixed(0)}), sub in big ${(100 * h2 / Math.max(h1, 1)).toFixed(0)}%, content total ${ct.toFixed(0)}, mean inside ${(cin / Math.max(h1, 1)).toFixed(3)}, n max ${nmax.toFixed(2)}${bad ? ` NaN ${bad}` : ''}`);
    await saveFrame(`${tag}-${String(T).padStart(6, '0')}.png`, lab, {
      ri: b2, lo: 0, hi: 0.4, scale: 1, caption: `${tag} t=${T}`,
      mix: [{ ri: b1, lo: 0.1, hi: 0.4, color: [170, 110, 40] }, { ri: b2, lo: 0.1, hi: 0.4, color: [50, 90, 190] }, { ri: b3, lo: 0.1, hi: 0.4, color: [60, 200, 60] }],
    });
  }
  log(`${tag} done`);
}
