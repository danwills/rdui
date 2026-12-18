// node lab/run.mjs bio '{"r":"BIO_MEMORY","steps":20000,"g":{}}'
// The bioelectric rules (src/bioelectric.ts) from their own start: stills every `every` steps and V's spread.
import * as B from '../src/bioelectric';
import type { RuleDef } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

export default async function (cfg: { r: string; steps?: number; every?: number; g?: Record<string, number>; N?: number; show?: string; lo?: number; hi?: number; tag?: string; add?: import('../src/rule').Overlay[] }) {
  const rule0 = (B as Record<string, RuleDef>)[cfg.r];
  // (add: overlays painted after the rule's own start, to set up a test)
  const rule = { ...rule0, initial: [...rule0.initial, ...(cfg.add ?? [])] };
  const N = cfg.N ?? 256, steps = cfg.steps ?? 20000, every = cfg.every ?? 2000;
  const l = await makeLab(rule, N, cfg.g ?? {}, 'initial');
  const S4 = l.layout.S * 4, rg = l.layout.reagents, show = rg.indexOf(cfg.show ?? rule.view.reagent);
  const stat = (st: Float32Array) => rg.filter((n) => n !== 'X' && n !== 'Y').map((n) => {
    const q = rg.indexOf(n); let lo = Infinity, hi = -Infinity, s = 0, bad = 0;
    for (let i = 0; i < N * N; i++) { const x = st[i * S4 + q]; if (!Number.isFinite(x)) { bad++; continue; } lo = Math.min(lo, x); hi = Math.max(hi, x); s += x; }
    return `${n} ${lo.toFixed(2)}..${hi.toFixed(2)} mean ${(s / N / N).toFixed(2)}${bad ? ` NaN ${bad}` : ''}`;
  }).join('  ');
  for (let n = 0; n <= steps; n += every) {
    if (n) await l.run(every);
    const { state } = await l.read();
    log(`${n}: ${stat(state)}`);
    await saveFrame(`${cfg.tag ?? cfg.r}-${String(n).padStart(6, '0')}.png`, l, { ri: show, lo: cfg.lo ?? rule.view.low, hi: cfg.hi ?? rule.view.high, scale: 1, caption: `${cfg.r} ${n}` });
  }
}
