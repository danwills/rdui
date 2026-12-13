// Nested bubbles 2 (grown sites) checks: the rule as in the app, params overridden by set; counts the spot layer's
// spots inside and outside the big bubbles, and the sub-bubbles.
//   node lab/run.mjs nest2 '{"at":[500,2000,8000],"set":{"r3":0.3}}'
import { NESTED_BUBBLES_2, type RuleDef } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

export default async function (cfg: { N?: number; at?: number[]; set?: Record<string, number>; tag?: string; strip?: boolean }) {
  const N = cfg.N ?? 384, tag = cfg.tag ?? 'n2', o = cfg.set ?? {};
  const rule: RuleDef = { ...NESTED_BUBBLES_2, params: NESTED_BUBBLES_2.params.map((q) => (q.name in o ? { ...q, value: o[q.name] } : q)) };
  const lab = await makeLab(rule, N, {}, 'initial');
  const S4 = lab.layout.S * 4, R = lab.layout.reagents, b3 = R.indexOf('b3'), b2 = R.indexOf('b2');
  let t = 0;
  for (const T of cfg.at ?? [500, 2000, 8000]) {
    await lab.run(T - t); t = T;
    const st = (await lab.read()).state;
    let h1 = 0, h2 = 0, si = 0, so = 0, bad = 0;
    for (let i = 0; i < N * N; i++) { const v1 = st[i * S4 + 1], v3 = st[i * S4 + b3]; if (!Number.isFinite(v1 + v3)) bad++; if (v1 > 0.12) { h1++; if (st[i * S4 + b2] > 0.12) h2++; if (v3 > 0.15) si++; } else if (v3 > 0.15) so++; }
    log(`${tag} t=${T}: big ${(100 * h1 / N / N).toFixed(0)}%, sub in big ${(100 * h2 / Math.max(h1, 1)).toFixed(0)}%, spots inside ${(100 * si / Math.max(h1, 1)).toFixed(1)}% of big, outside ${so}${bad ? ` NaN ${bad}` : ''}`);
    await saveFrame(`${tag}-${String(T).padStart(6, '0')}.png`, lab, {
      ri: b2, lo: 0, hi: 0.4, scale: 1, caption: `${tag} t=${T}`,
      mix: [{ ri: 1, lo: 0.1, hi: 0.4, color: [170, 110, 40] }, { ri: b2, lo: 0.1, hi: 0.4, color: [50, 90, 190] }, { ri: b3, lo: 0.1, hi: 0.4, color: [60, 200, 60] }, ...(cfg.strip ? [{ ri: R.indexOf('w'), lo: 0.25, hi: 0.35, color: [200, 30, 30] as [number, number, number] }] : [])],
    });
  }
  log(`${tag} done`);
}
