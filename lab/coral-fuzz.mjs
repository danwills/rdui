// Coral sparks near-neighbours (Dan, 2026-12-18: fuzz out some nearby experiments): each of Coral sparks 7, 11, 12 and
// 15 with its sliders jittered a little, run in lab/coral-sparks.ts (its own start, no pacemaker, as the app's) and
// made into a video. Rules aren't changed, only their numbers, so a liked one goes in as a new numbered variant.
//   node lab/coral-fuzz.mjs '{"per":6,"steps":40000,"video":100,"from":6000,"seed":1}'
// Out: lab/out/coral-fuzz/<id>/ (frames, log, run.mp4) and lab/out/coral-fuzz/runs.json ({ id, v, g, seed, ok }).
// Runs one at a time (one heavy GPU job); a run already in runs.json is skipped, so it can be stopped and restarted.
import fs from 'fs';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';

const cfg = { per: 6, steps: 40000, video: 100, from: 6000, every: 500, seed: 1, sigma: 0.3, share: 0.4, bases: [7, 11, 12, 15], ...JSON.parse(process.argv[2] ?? '{}') };
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'lab', 'out', 'coral-fuzz');
fs.mkdirSync(out, { recursive: true });
const pool = JSON.parse(fs.readFileSync(path.join(root, 'lab', 'fuzz', 'pool.json'), 'utf8'));
// (builtin index of Coral sparks v: 137 + v - 1)
const base = (v) => pool.find((e) => e.id === `b${136 + v}`).rule;
// (structure, not chemistry: left as the rule has them; and the coral's own Gray-Scott, which sits at the maze's edge:
// jittered, half the runs grew no coral at all)
const KEEP = new Set(['timestep', 'inv', 'pace', 'period', 'calm', 'sponge', 'cs', 'Dc', 'Dd', 'F', 'k', 'lo', 'hi']);
let rs = cfg.seed;
const rnd = () => ((rs = (rs * 1103515245 + 12345) % 2147483648) / 2147483648);
const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());

const runsFile = path.join(out, 'runs.json');
const runs = fs.existsSync(runsFile) ? JSON.parse(fs.readFileSync(runsFile, 'utf8')) : [];
const plan = [];
for (const v of cfg.bases) for (let k = 1; k <= cfg.per; k++) {
  // (each param nudged log-normally with chance `share`, in its slider's range; zeros stay off)
  const g = {};
  for (const p of base(v).params) {
    if (KEEP.has(p.name) || !p.value || rnd() > cfg.share) continue;
    const x = p.value * Math.exp(cfg.sigma * gauss());
    g[p.name] = +Math.min(p.max, Math.max(p.min, x)).toPrecision(3);
  }
  // (pairs that must keep their order: b1 over b0 by as much as before, hi over lo)
  const P = Object.fromEntries(base(v).params.map((p) => [p.name, p.value]));
  if ('b0' in g || 'b1' in g) g.b1 = +((g.b0 ?? P.b0) + (P.b1 - P.b0)).toPrecision(3);
  if ((g.hi ?? P.hi) <= (g.lo ?? P.lo)) delete g.hi, delete g.lo;
  plan.push({ id: `c${v}-${cfg.seed}-${k}`, v, g, seed: 1000 * cfg.seed + 10 * v + k });
}
for (const r of plan) {
  if (runs.some((x) => x.id === r.id)) continue;
  const dir = path.join(out, r.id);
  fs.mkdirSync(dir, { recursive: true });
  console.log(`${r.id}: ${JSON.stringify(r.g)}`);
  const res = spawnSync('node', [path.join(root, 'lab', 'run.mjs'), 'coral-sparks', JSON.stringify({ v: r.v, nopace: true, steps: cfg.steps, video: cfg.video, from: cfg.from, every: cfg.every, seed: r.seed, g: r.g })],
    { cwd: root, env: { ...process.env, LAB_OUT: dir, LAB_LIVE: '0' }, encoding: 'utf8', maxBuffer: 1 << 28 });
  fs.writeFileSync(path.join(dir, 'log.txt'), res.stdout + res.stderr);
  let ok = res.status === 0 && !/NaN at/.test(res.stdout);
  try {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '30', '-start_number', String(Math.ceil(cfg.from / cfg.video)), '-i', path.join(dir, 'video', 'f%05d.png'), '-vf', 'scale=512:-2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '26', path.join(dir, 'run.mp4')]);
    fs.rmSync(path.join(dir, 'video'), { recursive: true, force: true });
  } catch { ok = false; }
  runs.push({ ...r, ok });
  fs.writeFileSync(runsFile, JSON.stringify(runs, null, 1));
}
console.log('done');
