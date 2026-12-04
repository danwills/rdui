// (run by lab/fuzz-review.mjs every 90 s) the unrated pre-sorted by Dan's ratings (lab/fuzz/sorter.ts), into
// lab/out/fuzz-db/sorted.json: new clips' texture prints taken first (prints.json), and the picture model's chances
// used (ml.json, lab/fuzz-ml.py) when it's been run lately
import fs from 'node:fs';
import path from 'node:path';
import { print } from './fuzz/similar.ts';
import { grey } from './fuzz/grey.mjs';
import { sortOut } from './fuzz/sorter.ts';
import { interestOf } from './fuzz/interest.ts';

const DB = path.join(path.dirname(new URL(import.meta.url).pathname), 'out', 'fuzz-db'), CLIPS = path.join(DB, 'clips');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DB, f), 'utf8')); } catch { return d; } };
const ratings = () => read('ratings.json', { ratings: {}, requests: [] });
const db = read('db.json', { entries: {} }), extra = read('extra.json', {}), prints = read('prints.json', {});
let n = 0;
for (const e of Object.values(db.entries)) {
  if (e.status !== 'kept' || prints[e.id] || n >= 300) continue;
  const g = grey(path.join(CLIPS, e.id + '.jpg'));
  if (g) { prints[e.id] = print(g).map((x) => +x.toFixed(4)); n++; }
}
if (n) fs.writeFileSync(path.join(DB, 'prints.json'), JSON.stringify(prints));
// (with the picture model's chances, lab/fuzz-ml.py, when it's been run lately)
const ml = read('ml.json', null);
const sorted = sortOut(Object.values(db.entries), extra, ratings().ratings, prints, (e) => interestOf(e, extra[e.id]) ?? 0, ml && Date.now() / 1000 - ml.at < 3 * 3600 ? ml : undefined);
const p = path.join(DB, 'sorted.json');
fs.writeFileSync(p + '.tmp', JSON.stringify(sorted)); fs.renameSync(p + '.tmp', p);
