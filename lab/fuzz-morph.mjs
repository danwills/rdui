// npx tsx lab/fuzz-morph.mjs
// Works out morph (lab/fuzz/morph.ts: how much a clip's shapes change, apart from sliding and pulsing) for the kept
// clips that were made before lab/fuzz.ts measured it, from frames 29, 59, 89 and 119 of their mp4s, and puts it in
// lab/out/fuzz-db/extra.json with the interest it gives (which the review page and the worker then go by).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { grey, morph, M } from './fuzz/morph.ts';
import { interest } from './fuzz/interest.ts';

const DB = path.join(path.dirname(new URL(import.meta.url).pathname), 'out', 'fuzz-db');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DB, f), 'utf8')); } catch { return d; } };
const db = read('db.json', { entries: {} }), extra = read('extra.json', {});
let n = 0;
for (const e of Object.values(db.entries)) {
  if (e.status !== 'kept' || e.morph !== undefined) continue;
  const x = (extra[e.id] ??= {});
  // (the interest again for ones done already: its formula may have changed)
  if (x.morph !== undefined) { x.interest = +interest({ het: e.het ?? x.het, sharp: e.sharp ?? x.sharp, morph: x.morph }).toFixed(4); continue; }
  const mp4 = path.join(DB, 'clips', e.id + '.mp4');
  if (!fs.existsSync(mp4)) continue;
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', mp4, '-vf', `select='eq(n\\,29)+eq(n\\,59)+eq(n\\,89)+eq(n\\,119)',scale=${M}:${M}:flags=area,format=gray`, '-vsync', '0', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 });
  const buf = r.stdout, k = Math.floor(buf.length / (M * M));
  if (k < 2) { console.log(e.id, 'no frames', String(r.stderr).slice(0, 200)); continue; }
  const gs = Array.from({ length: k }, (_, i) => grey(buf.subarray(i * M * M, (i + 1) * M * M), M, 1));
  const ms = gs.slice(1).map((g, i) => morph(gs[i], g)), mo = ms.reduce((a, b) => a + b, 0) / ms.length;
  x.morph = +mo.toFixed(4);
  x.interest = +interest({ het: e.het ?? x.het, sharp: e.sharp ?? x.sharp, morph: mo }).toFixed(4);
  if (++n % 25 === 0) { fs.writeFileSync(path.join(DB, 'extra.json'), JSON.stringify(extra)); console.log(n, e.id, x.morph); }
}
fs.writeFileSync(path.join(DB, 'extra.json'), JSON.stringify(extra));
console.log('done:', n, 'clips');
