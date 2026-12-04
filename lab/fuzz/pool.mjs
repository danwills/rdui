// rdui's own rules for the fuzzer (lab/fuzz-pool.ts exports them to pool.json): each cut into an element
// (elements.ts) and added to the kinetics (genes.ts), its kinetics named el:<id>. Imported for that by the worker
// and lab/fuzz-finds.mjs. (Not type-checked: node's fs, as grey.mjs.)
import fs from 'fs';
import path from 'path';
import { toElement } from './elements.ts';
import { addElements } from './genes.ts';
import { compileRule } from '../../src/rule.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
export const skipped = {};
const els = {};
for (const e of JSON.parse(fs.readFileSync(path.join(here, 'pool.json'), 'utf8'))) {
  // (not the Ready patterns rdui can't run either: OpenCL's get_global_id, hypot, powr and so on)
  try { compileRule({ ...e.rule, description: '', seed: [], seedNoise: [] }); } catch (x) { (skipped[`rdui can't run it`] ??= []).push(`${e.id} ${e.name}: ${x.message.slice(0, 60)}`); continue; }
  const K = toElement(e);
  if (typeof K === 'string') (skipped[K] ??= []).push(`${e.id} ${e.name}`);
  else els[`el:${e.id}`] = K;
}
addElements(els);
