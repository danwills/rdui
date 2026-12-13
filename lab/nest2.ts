// Nested bubbles with grown sites (Dan, 2026-12-13): rdui's Nested bubbles, its placed sites (q) swapped for a third
// Gray-Scott layer (a3, b3) at mitosis (F 0.0367, k 0.0649): from a few seeds, spots divide till they fill the field,
// evenly spread (each holds its neighbours off). Its reactions slowed by r3 (its diffusion as is) spreads them out:
// a site wants a disk ~8 across, where at full speed a spot is ~4. Where a spot sits inside a bubble when its clock
// fires, it starts a sub-bubble; sub-bubbles wipe the spots under them.
//   node lab/run.mjs nest2 '{"N":384,"at":[5000,15000,30000]}'
import { NESTED_BUBBLES, type RuleDef } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const rule = (o: Record<string, number>): RuleDef => {
  const p = { r3: 0.25, F3: 0.0367, k3: 0.0649, s_lo: 0.04, s_hi: 0.07, wipe: 0.2, D_s: 0.2, s_rate: 0.01, ...o };
  return {
    ...NESTED_BUBBLES,
    name: 'Nested bubbles, grown sites (lab)',
    reagents: ['a1', 'b1', 'a2', 'b2', 'n', 'a3', 'b3', 's'],
    params: [...NESTED_BUBBLES.params.map((q) => (q.name in o ? { ...q, value: o[q.name] } : q)),
      ...Object.entries(p).map(([name, value]) => ({ name, value, min: 0, max: 1 }))],
    formula: NESTED_BUBBLES.formula
      .replace('*q*in1;', '*site*in1;')
      .replace('float fire =', `// the sites: the spot layer's spots
// (a spot, ~4 across, is less than a sub-bubble needs to take, ~8: its halo s, b3 spread out, marks a disk round it)
float site = smoothstep(s_lo, s_hi, s);
float fire =`)
      .replace('delta_q = 0.0;', `// the spot layer: mitosis, slowed (bigger, further apart), wiped under sub-bubbles
delta_a3 = D_a*laplacian_a3 + r3*(-a3*b3*b3 + F3*(1.0 - a3));
// (the wipe only once the firing's done: during it, it took the very spot being fired, and the kick with it)
delta_b3 = D_b*laplacian_b3 + r3*(a3*b3*b3 - (F3 + k3)*b3) - wipe*b2*b3*step(n_thr + win, n);
delta_s = D_s*laplacian_s + s_rate*(b3 - s);`),
    rest: [1, 0, 1, 0, 0, 1, 0, 0],
    seed: [0.4022, 0.3816, null, null, null, null, null, null],
    seedNoise: [0, 0, 0, 0, 0, 0, 0, 0],
    initial: [
      ...NESTED_BUBBLES.initial.filter((x) => x.chem !== 'q'),
      { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
      { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 30, minSize: 5, maxSize: 5, seed: 5 } },
      { chem: 'b3', op: 'overwrite', fill: { type: 'constant', value: 0.25 }, shape: { type: 'spots', count: 30, minSize: 5, maxSize: 5, seed: 5 } },
    ],
  };
};

export default async function (cfg: { N?: number; at?: number[]; set?: Record<string, number>; tag?: string }) {
  const N = cfg.N ?? 384, tag = cfg.tag ?? 'n2';
  const lab = await makeLab(rule(cfg.set ?? {}), N, {}, 'initial');
  const S4 = lab.layout.S * 4;
  let t = 0;
  for (const T of cfg.at ?? [5000, 15000, 30000]) {
    await lab.run(T - t); t = T;
    const st = (await lab.read()).state;
    let h1 = 0, h2 = 0, sp = 0, bad = 0, halo = 0; const sOn = cfg.set?.s_lo ?? 0.04;
    for (let i = 0; i < N * N; i++) { const b1 = st[i * S4 + 1], b2 = st[i * S4 + 3]; if (!Number.isFinite(b1 + b2 + st[i * S4 + 6])) bad++; if (st[i * S4 + 6] > 0.15) sp++; if (st[i * S4 + 7] > sOn) halo++; if (b1 > 0.12) { h1++; if (b2 > 0.12) h2++; } }
    log(`${tag} t=${T}: big ${(100 * h1 / N / N).toFixed(0)}%, sub in big ${(100 * h2 / Math.max(h1, 1)).toFixed(0)}%, spots ${(100 * sp / N / N).toFixed(1)}%, halos ${(100 * halo / N / N).toFixed(1)}%${bad ? ` NaN ${bad}` : ''}`);
    await saveFrame(`${tag}-${String(T).padStart(6, '0')}.png`, lab, {
      ri: 3, lo: 0, hi: 0.4, scale: 1, caption: `${tag} t=${T}`,
      mix: [{ ri: 1, lo: 0.1, hi: 0.4, color: [170, 110, 40] }, { ri: 3, lo: 0.1, hi: 0.4, color: [50, 90, 190] }, { ri: 6, lo: 0.1, hi: 0.4, color: [60, 200, 60] }],
    });
  }
  log(`${tag} done`);
}
