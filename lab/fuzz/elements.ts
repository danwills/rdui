// rdui's own rules as fuzzer elements (Dan, 2026-12-04: sand, mud and the Ready patterns in the mix, split into
// elements so they can be coupled with others): a builtin or a Ready family's rule cut into the fuzzer's kinetics
// terms. Its reagents become u, v (the one it shows, then the next) and ea, eb…, its params keep their names (but for
// ones the fuzzer's own genes use, which get an _e), and its formula is kept whole and in order as the shared lines:
// each delta_x it sets a float el_d_x, each reagent it reassigns a float el_n_x, so a reaction reads
// (el_n_x - x)/timestep + el_d_x. Its spreading is in there too, so it brings its own transport.
import type { RuleDef, Overlay } from '../../src/rule';
import type { Kinetics, Range } from './genes';

export interface PoolEntry { id: string; name: string; group: string; rule: RuleDef; presets?: { name: string; params: Record<string, number> }[] }

// the operators reading the FFT's second channel: an element using one runs alone (two can't share it)
const FFT_OPS = /\b(kernel|wave_cos|wave_sin|heat1|heat2|kse|poisson|flow_x|flow_y)_\w+/;
// names the fuzzer's own genes use (couplings, the fluid, transports' D_u…, modifiers' em1…, species)
const RESERVED = /^(h\d+|f(nu|fr|bo|jc|sp|tw|ang)|gam|[A-Za-z]{1,3}\d+|[A-Za-z]+_(u|v|w|z|e[a-h])2?|u|v|w|z|e[a-h]|vor|vel_x|vel_y|timestep|time|x|y)$/;
const EXTRA = ['ea', 'eb', 'ec', 'ed', 'ee', 'ef', 'eg', 'eh', 'ei', 'ej', 'ek', 'el', 'em', 'en'];

/** A pooled rule as an element, or why it can't be one. */
export function toElement(e: PoolEntry): Kinetics | string {
  const r = e.rule;
  if (r.membrane) return 'membranes';
  if (r.params.some((p) => p.distance)) return 'drawn walls';
  if (r.laplacian === 'spectral-exact') return 'the exact spectral Laplacian';
  if (r.stepCycle) return 'a step cycle';
  // (16: Coral sparks 4-15 have 13-16, Dan 2026-12-18 wanting them crossed with the rest)
  if (r.reagents.length > 16) return 'over 16 reagents';
  const src = r.formula.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  if (/\b(if|for|while|else|return)\b/.test(src)) return 'control flow';
  const view = r.reagents.includes(r.view.reagent) ? r.view.reagent : r.reagents[0];
  const order = [view, ...r.reagents.filter((x) => x !== view)];
  const sp = order.map((_x, i) => (i < 2 ? ['u', 'v'][i] : EXTRA[i - 2]));
  const m: Record<string, string> = Object.fromEntries(order.map((x, i) => [x, sp[i]]));
  const pm: Record<string, string> = {};
  for (const p of r.params) if (p.name !== 'timestep' && p.name !== 'time') pm[p.name] = RESERVED.test(p.name) || m[p.name] ? `${p.name}_e` : p.name;
  // (and its locals named as the fuzzer's species or genes, e.g. Mud cracks' w: an _l)
  const lm: Record<string, string> = {};
  for (const [, x] of src.matchAll(/\b(?:float\d?|int)\s+(\w+)\s*[=;,]/g)) if (RESERVED.test(x) && !m[x]) lm[x] = `${x}_l`;
  // (longest reagent names first, so a's operators aren't taken for ab's)
  const byLen = [...order].sort((a, b) => b.length - a.length);
  const ren = (t: string) => t.replace(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, (w) => {
    if (m[w]) return m[w];
    if (pm[w] !== undefined) return pm[w];
    if (lm[w]) return lm[w];
    for (const x of byLen) if (w.endsWith(`_${x}`) && w.length > x.length + 1) return w.slice(0, -x.length) + m[x];
    return w;
  });
  // the statements, in order
  const nSet = new Set<string>(), dSet = new Set<string>(), lines: string[] = [];
  const subst = (t: string) => t.replace(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, (w) => {
    if (nSet.has(w)) return `el_n_${w}`;
    const d = /^delta_(\w+)$/.exec(w);
    if (d && sp.includes(d[1])) return dSet.has(d[1]) ? `el_d_${d[1]}` : '0.0';
    return w;
  });
  for (const raw of ren(src).split(';')) {
    const s = raw.trim();
    if (!s) continue;
    const a = /^(delta_)?([A-Za-z_]\w*)\s*([-+*/]?)=(?!=)\s*([\s\S]+)$/.exec(s);
    if (a && sp.includes(a[2])) {
      const isD = !!a[1], x = a[2], v = isD ? `el_d_${x}` : `el_n_${x}`, set = isD ? dSet : nSet;
      const rhs = subst(a[4]), cur = set.has(x) ? v : isD ? '0.0' : x;
      lines.push(`${set.has(x) ? '' : 'float '}${v} = ${a[3] ? `${cur} ${a[3]} (${rhs})` : rhs};`);
      set.add(x);
    } else if (/^delta_/.test(s)) return 'sets an unknown delta';
    else lines.push(`${subst(s)};`);
  }
  const f = Object.fromEntries(sp.map((x) => [x, [nSet.has(x) && `(el_n_${x} - ${x})/timestep`, dSet.has(x) && `el_d_${x}`].filter(Boolean).join(' + ') || '0.0']));
  // params: their values (the rule's and its presets') widened a little, a fixed value given room either side
  const vals = (e.presets ?? []).map((q) => q.params);
  const p: Record<string, Range> = {}, def: Record<string, number> = {};
  for (const q of r.params) {
    if (pm[q.name] === undefined) continue;
    const xs = [q.value, ...vals.map((v) => v[q.name]).filter((x) => typeof x === 'number')];
    let lo = Math.min(...xs), hi = Math.max(...xs);
    if (lo === hi) {
      const w = 0.05 * Math.max(q.max - q.min, 1e-6);
      if (lo === 0) [lo, hi] = [-w, w];
      else [lo, hi] = [Math.min(lo * 0.6, lo * 1.6), Math.max(lo * 0.6, lo * 1.6)];
    } else {
      const pad = 0.15 * (hi - lo), allPos = xs.every((x) => x >= 0), allNeg = xs.every((x) => x <= 0);
      lo -= pad; hi += pad;
      if (allPos) lo = Math.max(lo, 0);
      if (allNeg) hi = Math.min(hi, 0);
    }
    p[pm[q.name]] = [lo, hi];
    def[pm[q.name]] = q.value;
  }
  const rest = order.map((x) => r.rest[r.reagents.indexOf(x)] ?? 0);
  // each reagent's span: its custom palette channel's, else the view's for the one shown, else its rest to 1
  const span = Object.fromEntries(order.map((x, i) => {
    const c = r.view.custom?.[r.reagents.indexOf(x)];
    let [lo, hi] = c && c.high > c.low ? [c.low, c.high] : x === view && r.view.high > r.view.low ? [r.view.low, r.view.high] : [Math.min(0, rest[i]), Math.max(1, rest[i])];
    if (hi - lo < 1e-3) hi = lo + 1;
    return [sp[i], [lo, hi] as Range];
  }));
  const chem = (c: string) => m[c] ?? pm[c] ?? c;
  const timestep = r.params.find((q) => q.name === 'timestep')?.value ?? 1;
  return {
    name: e.name, from: e.group === 'ready' ? `Ready family ${e.id}` : `builtin ${e.id}`,
    species: sp, p, def, f, pre: lines.join('\n'), rest: () => rest,
    D: Object.fromEntries(sp.map((x) => [x, [0, 0.05] as Range])), dt: timestep,
    spot: ['u', span.u[1]], range: () => span, rate: '0.05',
    own: sp, alone: FFT_OPS.test(src) || sp.length < 2, ...(FFT_OPS.test(src) ? { fft: true } : {}),
    ...(r.laplacian === 'spectral' ? { spectral: true } : {}),
    ...(r.discrete ? { discrete: true } : {}),
    initial: r.initial.filter((o) => m[o.chem] || r.paintable.includes(o.chem) || o.chem === 'wall').map((o): Overlay => ({ ...o, chem: chem(o.chem) })),
    paint: r.paintable.map((q) => pm[q] ?? q),
    presets: vals.map((v) => Object.fromEntries(Object.entries(v).filter(([k]) => pm[k] !== undefined || k === 'timestep').map(([k, x]) => [pm[k] ?? k, x]))),
  };
}
