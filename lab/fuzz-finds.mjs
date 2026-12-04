// npx tsx lab/fuzz-finds.mjs (on omni, where the fuzzer's db is): Dan's ❤️ loved fuzz rules into the app's "Fuzzer
// finds" family, src/fuzz-finds.ts (Dan, 2026-12-05: collect the good ones into the web app). Each is the rule the
// review page's download gives (compiled from the lab's rest), its words for a description, and a view like its clip's:
// each live reagent its own hue (the clip's, round the wheel) over the range it had there, at the clip's steps a frame.
// Once in, a find stays (saved scenes and links name it): later runs only add.
import fs from 'node:fs';
import path from 'node:path';
import { compile, blurb, kinOf } from './fuzz/genes.ts';
// (and rdui's own rules as elements, el:<id>)
import './fuzz/pool.mjs';

const here = path.dirname(new URL(import.meta.url).pathname), DB = path.join(here, 'out', 'fuzz-db');
const OUT = path.join(here, '..', 'src', 'fuzz-finds.ts');
const db = JSON.parse(fs.readFileSync(path.join(DB, 'db.json'), 'utf8')).entries;
const rt = JSON.parse(fs.readFileSync(path.join(DB, 'ratings.json'), 'utf8')).ratings;
// (those already in: kept as they are)
const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8').match(/\/\* data \*\/([\s\S]*)\/\* end \*\//)?.[1] ?? '[]') : [];
const have = new Set(old.map((f) => f.id));
// (lab/fuzz.ts's colours: a hue round the wheel, bright)
const hueRgb = (h) => [0, 2, 4].map((o) => +Math.max(0, Math.min(1, Math.abs(((h * 6 + o) % 6) - 3) - 1)).toFixed(3));
const added = [];
for (const [id, r] of Object.entries(rt)) {
  const e = db[id];
  if (r.score !== 2 || r.auto || !e || e.status !== 'kept' || have.has(id)) continue;
  const rule = compile(e.genome, e.id, e.rest);
  // (and the second species' dots the lab drops on (lab/fuzz.ts): the solitons in Smoke with dots, without which it
  // was a mush)
  const K = kinOf(e.genome);
  if (K.spot2) rule.initial.push({ chem: K.spot2[0], op: 'overwrite', fill: { type: 'constant', value: K.spot2[1] }, shape: { type: 'spots', count: 24, minSize: 3, maxSize: 6, seed: 2 } });
  const live = rule.reagents.filter((s) => { const g = e.ranges?.[s]; return g && g[1] - g[0] > 1e-6 * (1 + Math.abs(g[0])) && !s.startsWith('hz'); }); // (not those that died out, f12955's Smoke at 1e-11: a grey wash)
  const fam = e.summary.split(' · ')[0];
  rule.name = `${id} · ${fam}${e.genome.fl ? ' in a fluid' : ''}`;
  rule.description = `Found by the rule fuzzer (${id}). ${blurb(e.genome)}${r.note ? ` Dan: ${r.note}` : ''} Its genes: ${e.summary}.`;
  // (on the lab's grid, 256: the fuzz ran it there, and a fluid's big swirls run faster on a bigger one, till f12955 blew up)
  rule.size = { width: 256, height: 256 };
  rule.view = {
    reagent: live[0] ?? rule.reagents[0], low: e.ranges?.[live[0]]?.[0] ?? 0, high: e.ranges?.[live[0]]?.[1] ?? 1, stepsPerFrame: e.spf ?? 20,
    palette: 7, customContrast: 1, customSaturation: 1, customGamma: 1,
    custom: Array.from({ length: 12 }, (_, i) => {
      const s = rule.reagents[i], k = live.indexOf(s);
      return k < 0 ? { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] } : { on: true, low: e.ranges[s][0], high: e.ranges[s][1], power: 1, color: hueRgb(((e.hue ?? 0) + k / live.length) % 1) };
    }),
  };
  added.push({ id, rule });
}
const all = [...old, ...added];
fs.writeFileSync(OUT, `// Made by lab/fuzz-finds.mjs: Dan's ❤️ loved rules from the rule fuzzer, the Rules menu's "Fuzzer finds" (by id,
// find:<id>, so adding more never moves another rule). Don't edit by hand: rerun it.
import type { RuleDef } from './rule';

export const FUZZ_FINDS: { id: string; rule: RuleDef }[] = /* data */${JSON.stringify(all, null, 1)}/* end */;
`);
console.log(`${added.length} added (${added.map((f) => f.id).join(' ') || 'none'}), ${all.length} in all`);
