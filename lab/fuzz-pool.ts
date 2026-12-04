// node lab/run.mjs fuzz-pool
// The fuzzer's pool of rdui's own rules (Dan, 2026-12-04: sand, mud and the Ready patterns in the mix, split into
// elements to couple with others): every builtin and every Ready family (its rule, and its presets' values), as plain
// RuleDefs, written to lab/out/fuzz-pool/pool.json for lab/fuzz/elements.ts to cut into elements. (Ready's .vti
// headers need the browser's DOMParser, hence a lab run.)
import { BUILTIN_RULES, type RuleDef } from '../src/rule';
import { importReady } from '../src/ready';
import { log } from './lab';

interface Fam { id: string; name: string; header: string; representative: string; presets: { name: string; md5: string; params: Record<string, number> }[] }

export default async function () {
  const out: { id: string; name: string; group: string; rule: RuleDef; presets?: { name: string; params: Record<string, number> }[] }[] = [];
  BUILTIN_RULES.forEach((r: RuleDef, i: number) => out.push({ id: `b${i}`, name: r.name, group: 'builtin', rule: r }));
  const index = await (await fetch('/vti/families/index.json')).json();
  for (const f of index.families as { id: string }[]) {
    const fam: Fam = await (await fetch(`/vti/families/${f.id}.json`)).json();
    try {
      const imp = await importReady(fam.header, `${fam.name}.vti`);
      out.push({ id: fam.id, name: fam.name, group: 'ready', rule: imp.rule, presets: fam.presets.map((p) => ({ name: p.name, params: p.params })) });
    } catch (e) { log(`${fam.id} ${fam.name}: ${(e as Error).message}`); }
  }
  log(`${out.length} rules`);
  // (only what elements.ts reads; copy it to lab/fuzz/pool.json)
  const keep = ({ name, reagents, params, paintable, formula, rest, initial, laplacian, discrete, stepCycle, membrane, view }: RuleDef) =>
    ({ name, reagents, params, paintable, formula, rest, initial, laplacian, discrete, stepCycle, membrane, view: { reagent: view.reagent, low: view.low, high: view.high, custom: view.custom } });
  await window.__saveText('pool.json', JSON.stringify(out.map((e) => ({ ...e, rule: keep(e.rule) }))));
}
