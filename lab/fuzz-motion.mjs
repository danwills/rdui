// npx tsx lab/fuzz-motion.mjs [ids…]
// Works out endMove and recur (lab/fuzz/motion.ts) for kept clips from before lab/fuzz.ts measured them, from their
// mp4s' frames past the intro, into lab/out/fuzz-db/extra.json (with ids, only prints theirs).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { F } from './fuzz/flicker.ts';
import { endMove, recur } from './fuzz/motion.ts';

const DB = path.join(path.dirname(new URL(import.meta.url).pathname), 'out', 'fuzz-db');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DB, f), 'utf8')); } catch { return d; } };
const db = read('db.json', { entries: {} }), extra = read('extra.json', {});
const only = process.argv.slice(2);
let n = 0;
for (const e of Object.values(db.entries)) {
  if (only.length ? !only.includes(e.id) : e.status !== 'kept' || e.recur !== undefined || extra[e.id]?.recur !== undefined) continue;
  const mp4 = path.join(DB, 'clips', e.id + '.mp4');
  if (!fs.existsSync(mp4)) continue;
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', mp4, '-vf', `select='gte(n\\,${e.intro ?? 0})',scale=${F}:${F}:flags=area,format=gray`, '-vsync', '0', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 });
  const k = Math.floor(r.stdout.length / (F * F));
  const frames = Array.from({ length: k }, (_, i) => Float32Array.from(r.stdout.subarray(i * F * F, (i + 1) * F * F), (x) => x / 255));
  const m = { endMove: +endMove(frames).toFixed(4), recur: +recur(frames).toFixed(4) };
  if (only.length) { console.log(e.id, JSON.stringify(m), 'sharp', e.sharp?.toFixed(2), e.summary); continue; }
  Object.assign((extra[e.id] ??= {}), m);
  if (++n % 250 === 0) { fs.writeFileSync(path.join(DB, 'extra.json'), JSON.stringify(extra)); console.log(n, e.id, JSON.stringify(m)); }
}
if (!only.length) { fs.writeFileSync(path.join(DB, 'extra.json'), JSON.stringify(extra)); console.log('done:', n, 'clips'); }
