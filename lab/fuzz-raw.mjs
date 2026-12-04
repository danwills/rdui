// npx tsx lab/fuzz-raw.mjs [n, default 50]
// The raw-reagent measures (lab/fuzz.ts's res.raw) for kept clips from before them (Dan, 2026-12-04: the last 50
// unrated, so the stricter review cut can judge them too): each run again from its seed and hue, 8 at a time, its
// raw measures written to lab/out/fuzz-db/extra.json (the worker rewrites db.json). Pauses the worker while it runs
// (its own note in lab/out/fuzz-db/pause, removed after), so the GPU has one job.
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { compile, kinOf } from './fuzz/genes.ts';
import './fuzz/pool.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const DB = path.join(here, 'out', 'fuzz-db'), OUT = path.join(here, 'out', 'fuzz-raw');
const N = Number(process.argv[2] ?? 50);
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const write = (f, x) => { fs.writeFileSync(f + '.tmp', JSON.stringify(x)); fs.renameSync(f + '.tmp', f); };
const num = (id) => Number(id.slice(1));

const db = read(path.join(DB, 'db.json'), { entries: {} }), rt = read(path.join(DB, 'ratings.json'), { ratings: {} });
const ex0 = read(path.join(DB, 'extra.json'), {});
const todo = Object.values(db.entries).filter((e) => e.status === 'kept' && !e.raw && !rt.ratings[e.id] && !ex0[e.id]?.raw)
  .sort((a, b) => num(b.id) - num(a.id)).slice(0, N);
console.log(`${todo.length} to run: ${todo.map((e) => e.id).join(' ')}`);

const PAUSE = path.join(DB, 'pause'), NOTE = 'by Claude, for the raw-measures rerun (lab/fuzz-raw.mjs): it resumes by itself when done';
const mine = !fs.existsSync(PAUSE);
if (mine) fs.writeFileSync(PAUSE, NOTE);
try {
  // (the worker's batch in hand finishes first)
  while (spawnSync('pgrep', ['-f', '^node .*run.mjs fuzz ']).status === 0) await new Promise((r) => setTimeout(r, 5000));
  for (let k = 0; k < todo.length; k += 8) {
    const items = todo.slice(k, k + 8).map((e) => {
      const K = kinOf(e.genome);
      return { id: e.id, rule: compile(e.genome, e.id), init: e.genome.init, spot: [K.species.indexOf(K.spot[0]), K.spot[1]], spot2: K.spot2 && [K.species.indexOf(K.spot2[0]), K.spot2[1]], frames: e.frames, seed: e.seed, hue: e.hue, psi: K.wave ? [0, 1] : undefined, walls: e.genome.kin === 'smokesol' };
    });
    write(path.join(DB, 'raw-batch.json'), { items });
    fs.rmSync(OUT, { recursive: true, force: true });
    spawnSync('node', [path.join(here, 'run.mjs'), 'fuzz', JSON.stringify({ batch: '/lab/out/fuzz-db/raw-batch.json' })],
      { cwd: path.join(here, '..'), encoding: 'utf8', timeout: 40 * 60 * 1000, env: { ...process.env, LAB_LIVE: '0', LAB_OUT: OUT } });
    const res = read(path.join(OUT, 'result.json'), []), ex = read(path.join(DB, 'extra.json'), {});
    for (const r of res) if (r.raw) ex[r.id] = { ...ex[r.id], raw: r.raw };
    write(path.join(DB, 'extra.json'), ex);
    console.log(`${k + items.length}/${todo.length}: ${res.map((r) => `${r.id} ${r.raw ? r.raw.interest : r.status}`).join(', ')}`);
  }
} finally {
  if (mine && fs.readFileSync(PAUSE, 'utf8') === NOTE) fs.rmSync(PAUSE);
  fs.rmSync(OUT, { recursive: true, force: true });
}
