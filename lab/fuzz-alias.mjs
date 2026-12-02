// node lab/fuzz-alias.mjs
// Works out alias (how much of a clip's detail is at the grid's own scale: lab/fuzz.ts measures it on the state, for
// clips since 2026-12-02) for the kept clips from before, from frames 30, 60 and 90 of their mp4s (grey, 256 square:
// the clips' 512 brought back to the grid's cells), the worst of the three, into lab/out/fuzz-db/extra.json. On the
// mp4s it reads lower than on the state (0.28-0.37 for f8632's aliased family, against 0.42-0.47), clean ones ~0.02.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const DB = path.join(path.dirname(new URL(import.meta.url).pathname), 'out', 'fuzz-db'), M = 256;
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DB, f), 'utf8')); } catch { return d; } };
function alias(px) {
  let h = 0, g = 0;
  for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
    const at = (dx, dy) => px[((y + dy + M) % M) * M + ((x + dx + M) % M)];
    const c = at(0, 0), e = at(1, 0), n = at(0, 1), m = (e + at(-1, 0) + n + at(0, -1)) / 4;
    h += (c - m) ** 2; g += (e - c) ** 2 + (n - c) ** 2;
  }
  return g > 0 ? h / g : 0;
}
const db = read('db.json', { entries: {} }), extra = read('extra.json', {});
let n = 0;
for (const e of Object.values(db.entries)) {
  if (e.status !== 'kept' || e.alias !== undefined || extra[e.id]?.alias !== undefined) continue;
  const mp4 = path.join(DB, 'clips', e.id + '.mp4');
  if (!fs.existsSync(mp4)) continue;
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', mp4, '-vf', `select='eq(n\\,30)+eq(n\\,60)+eq(n\\,90)',scale=${M}:${M}:flags=area,format=gray`, '-vsync', '0', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 });
  const k = Math.floor(r.stdout.length / (M * M));
  if (!k) continue;
  const as = Array.from({ length: k }, (_, i) => alias(r.stdout.subarray(i * M * M, (i + 1) * M * M)));
  (extra[e.id] ??= {}).alias = +Math.max(...as).toFixed(4);
  if (++n % 200 === 0) { fs.writeFileSync(path.join(DB, 'extra.json'), JSON.stringify(extra)); console.log(n, e.id, extra[e.id].alias); }
}
fs.writeFileSync(path.join(DB, 'extra.json'), JSON.stringify(extra));
console.log('done:', n, 'clips');
