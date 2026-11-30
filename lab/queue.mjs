// node lab/queue.mjs lab/queues/<name>.json: runs a list of lab jobs one after another (one GPU job at a time), each
// into its own folder lab/out/<queue>/<job>/ (frames, log.txt), turning any video/ frames into <job>.mp4 (24 fps), and
// keeps a one-line summary per job in lab/out/<queue>/summary.txt. Resumable: a job with a done marker is skipped.
// Queue file: { "jobs": [{ "name": "v7-seed1", "exp": "coral-sparks", "cfg": {...} }, ...] }
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';

const file = process.argv[2];
const qname = path.basename(file, '.json');
const { jobs } = JSON.parse(fs.readFileSync(file, 'utf8'));
const root = path.join(path.dirname(new URL(import.meta.url).pathname), 'out', qname);
fs.mkdirSync(root, { recursive: true });
const summary = path.join(root, 'summary.txt');
jobs.forEach((j, n) => {
  const dir = path.join(root, j.name);
  if (fs.existsSync(path.join(dir, 'done'))) return;
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  console.log(`[${n + 1}/${jobs.length}] ${j.name} ${new Date().toTimeString().slice(0, 5)}`);
  const r = spawnSync('node', [path.join(path.dirname(root), '..', 'run.mjs'), j.exp, JSON.stringify(j.cfg)],
    { env: { ...process.env, LAB_OUT: dir }, encoding: 'utf8', maxBuffer: 1 << 28 });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  fs.writeFileSync(path.join(dir, 'log.txt'), out);
  const vid = path.join(dir, 'video');
  if (fs.existsSync(vid) && fs.readdirSync(vid).length) {
    spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-framerate', '24', '-pattern_type', 'glob', '-i', path.join(vid, 'f*.png'),
      '-vf', 'scale=1024:-2:flags=neighbor', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', path.join(root, `${j.name}.mp4`)]);
    fs.rmSync(vid, { recursive: true });
  }
  // the summary: coral (min, last), sparks, pulse reach, any NaN or error
  const coral = [...out.matchAll(/^(\d+): coral (\d+).*?sparks so far (\d+)/gm)].map((m) => [+m[1], +m[2], +m[3]]);
  const reach = [...out.matchAll(/reached (\d+)%/g)].map((m) => +m[1]);
  const bad = out.match(/NaN at .*|Error.*|pageerror.*/)?.[0];
  const last = coral.at(-1);
  const line = `${j.name}: ${last ? `coral last ${last[1]} (at ${last[0]}), min ${Math.min(...coral.filter((c) => c[0] > 10000).map((c) => c[1]))} after 10k, max ${Math.max(...coral.map((c) => c[1]))}, sparks ${last[2]}` : 'no coral lines'}` +
    `${reach.length ? `, reach mean ${(reach.reduce((a, b) => a + b, 0) / reach.length).toFixed(0)}% last ${reach.at(-1)}%` : ''}${bad ? `  !! ${bad.slice(0, 120)}` : ''}  [${((Date.now() - t0) / 60000).toFixed(1)} min]`;
  fs.appendFileSync(summary, line + '\n');
  console.log('  ' + line);
  fs.writeFileSync(path.join(dir, 'done'), '');
});
console.log('queue done');
