// npx tsx lab/fuzz-similar.mjs
// Prints a check of lab/fuzz/similar.ts against Dan's ratings: for each rated kept clip, its nearest rated ones (by
// print, motion and genes), and how often they agree, by distance. Caches the prints in lab/out/fuzz-db/prints.json.
import fs from 'node:fs';
import path from 'node:path';
import { print, vec, geneGap } from './fuzz/similar.ts';
import { grey } from './fuzz/grey.mjs';

const DB = path.join(path.dirname(new URL(import.meta.url).pathname), 'out', 'fuzz-db');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DB, f), 'utf8')); } catch { return d; } };
const db = read('db.json', { entries: {} }), extra = read('extra.json', {}), rt = read('ratings.json', { ratings: {} }).ratings, prints = read('prints.json', {});
const kept = Object.values(db.entries).filter((e) => e.status === 'kept' && fs.existsSync(path.join(DB, 'clips', e.id + '.jpg')));
let n = 0;
for (const e of kept) if (!prints[e.id]) { const g = grey(path.join(DB, 'clips', e.id + '.jpg')); if (g) prints[e.id] = print(g).map((x) => +x.toFixed(4)); if (++n % 500 === 0) { console.log('printed', n); fs.writeFileSync(path.join(DB, 'prints.json'), JSON.stringify(prints)); } }
fs.writeFileSync(path.join(DB, 'prints.json'), JSON.stringify(prints));
const items = kept.filter((e) => prints[e.id]).map((e) => ({ e, v: vec(e, extra[e.id], prints[e.id]) }));
// standardised per dimension
const D = items[0].v.length, mu = new Array(D).fill(0), sd = new Array(D).fill(0);
for (const it of items) it.v.forEach((x, i) => (mu[i] += x / items.length));
for (const it of items) it.v.forEach((x, i) => (sd[i] += (x - mu[i]) ** 2 / items.length));
for (const it of items) it.z = it.v.map((x, i) => (x - mu[i]) / (Math.sqrt(sd[i]) + 1e-9));
const dist = (a, b) => { let s = 0; for (let i = 0; i < D; i++) s += (a.z[i] - b.z[i]) ** 2; return Math.sqrt(s / D) + geneGap(a.e.genome, b.e.genome); };
const cls = (s) => (s > 0 ? 'yes' : s < 0 ? 'no' : null);
const rated = items.filter((it) => cls(rt[it.e.id]?.score));
console.log(items.length, 'kept with prints,', rated.length, 'rated (' + rated.filter((it) => cls(rt[it.e.id].score) === 'no').length + ' no)');
// leave-one-out: the k nearest other rated, unanimous "no" within a distance
const rows = rated.map((it) => {
  const nn = rated.filter((o) => o !== it).map((o) => ({ o, d: dist(it, o) })).sort((a, b) => a.d - b.d).slice(0, 3);
  return { truth: cls(rt[it.e.id].score), d: nn[nn.length - 1].d, allNo: nn.every((x) => cls(rt[x.o.e.id].score) === 'no'), d1: nn[0].d, n1: cls(rt[nn[0].o.e.id].score), id: it.e.id, nn: nn.map((x) => x.o.e.id) };
});
for (const th of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 1.0]) {
  const pred = rows.filter((r) => r.allNo && r.d < th), wrong = pred.filter((r) => r.truth !== 'no');
  console.log(`3 nearest all no, within ${th}: ${pred.length} predicted no, ${wrong.length} were liked (${(100 * wrong.length / Math.max(1, pred.length)).toFixed(1)}%)${wrong.length ? ': ' + wrong.slice(0, 6).map((r) => r.id + ' (like ' + r.nn.join(',') + ')').join(' ') : ''}`);
}
const unr = items.filter((it) => !cls(rt[it.e.id]?.score));
console.log('unrated kept:', unr.length);
fs.writeFileSync(path.join(DB, 'similar-check.json'), JSON.stringify(rows));
