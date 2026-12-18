// npx tsx lab/fuzz-worker.mjs [batch size] [batches, default forever]
// The fuzzer's worker: makes batches of rules (fresh ones, and mutants and crosses of the ones rated well in the review
// page, lab/fuzz-review.mjs, and what it's asked for there: more like this, or two bred), runs them (lab/fuzz.ts, by
// lab/run.mjs), encodes the keepers' clips (ffmpeg) and records everything in lab/out/fuzz-db/db.json, for good. Stops
// when lab/out/fuzz-db/stop exists, waits while lab/out/fuzz-db/pause does.
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import * as R from '../src/rule.ts';
import { randomGenome, mutate, cross, compile, summary, kinOf, withFluid, fluidOK, RETIRED, RETIRED_KIN, coralGenome, isCoral } from './fuzz/genes.ts';
// (and rdui's own rules as elements, el:<id>)
import './fuzz/pool.mjs';
import { interest, interestOf, aliased } from './fuzz/interest.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const DB = path.join(here, 'out', 'fuzz-db'), CLIPS = path.join(DB, 'clips'), FRAMES = path.join(here, 'out', 'fuzz');
fs.mkdirSync(CLIPS, { recursive: true });
const BATCH = Number(process.argv[2] ?? 8), MAX = Number(process.argv[3] ?? Infinity);


const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const write = (f, x) => { fs.writeFileSync(f + '.tmp', JSON.stringify(x)); fs.renameSync(f + '.tmp', f); };
const logf = (s) => { const line = `${new Date().toISOString().slice(11, 19)} ${s}`; console.log(line); fs.appendFileSync(path.join(DB, 'worker.log'), line + '\n'); };
// (with how the last batch went, for the review page's status line)
let last = null;
const status = (x) => write(path.join(DB, 'status.json'), { ...x, last, at: Date.now(), pid: process.pid });

const db = read(path.join(DB, 'db.json'), { next: 1, entries: {}, reqDone: 0, batches: 0, counts: {} });

/** The next batch: what was asked for first, then breeding from the liked (weighted by score), the rest fresh. */
function nextBatch() {
  const rt = read(path.join(DB, 'ratings.json'), { ratings: {}, requests: [] });
  const out = [];
  const add = (genome, origin, parents = [], extra = {}) => {
    const id = `f${db.next++}`;
    out.push({ id, genome, origin, parents, at: Date.now(), summary: summary(genome), ...extra });
  };
  const has = (id) => !!id && !!db.entries[id];
  for (; db.reqDone < rt.requests.length && out.length < BATCH; db.reqDone++) {
    const q = rt.requests[db.reqDone];
    if (q.type === 'more' && has(q.id)) for (let i = 0; i < 3; i++) add(mutate(db.entries[q.id].genome, i === 0 ? 0.5 : 1), 'more', [q.id]);
    // (⏩ longer: the same rule from the same start, in its colours, 4× as long)
    if (q.type === 'longer' && has(q.id)) { const p = db.entries[q.id]; add(p.genome, 'longer', [q.id], { frames: 480, seed: p.seed ?? Number(q.id.slice(1)), hue: p.hue }); }
    // (a genome handed in whole: k5, a lab test Dan loved, rebuilt 2026-12-05)
    if (q.type === 'genome' && q.genome) add(q.genome, 'asked');
    if (q.type === 'breed' && has(q.a) && has(q.b)) for (let i = 0; i < 2; i++) add(cross(db.entries[q.a].genome, db.entries[q.b].genome), 'breed', [q.a, q.b]);
  }
  // (older ones' measures worked out since: their morph, the interest that gives, alias)
  const ex = read(path.join(DB, 'extra.json'), {}), al = (e) => aliased(e, ex[e.id]?.alias);
  // (not a retired kinetics: no operator to swap out there. Aliased ones Dan liked still count: his say over the
  // measure's; the automatic picks below leave them out)
  // (each weighted down by how many keepers its family has had lately: Dan, 2026-12-02, it was half Gray-Scott, and
  // lambda-omega's and the orbits' spinning spirals over and over)
  const famOf = (e) => (e.genome.kin === 'hybrid' ? 'hybrid' : e.genome.kin), lately = {};
  for (const e of Object.values(db.entries).slice(-800)) if (e.status === 'kept') lately[famOf(e)] = (lately[famOf(e)] ?? 0) + 1;
  const spread = (e) => 1 / (1 + (lately[famOf(e)] ?? 0) / 15);
  // (Dan's own ratings only: not those a group's top clip passed on, lab/fuzz-review.mjs)
  const liked = Object.entries(rt.ratings).filter(([id, r]) => r.score > 0 && !r.auto && has(id) && !RETIRED_KIN.test(db.entries[id].summary)).map(([id, r]) => ({ id, w: r.score * r.score * spread(db.entries[id]) }));
  const pickLiked = () => { let x = Math.random() * liked.reduce((s, l) => s + l.w, 0); for (const l of liked) if ((x -= l.w) < 0) return l.id; return liked[0].id; };
  // the hunts: slots a batch climbing toward rules of a family that live and move, from the fittest tried so far
  // (even the rejected: how far each got), now and then a fresh one. One each for Smoke with solitons (Cornus Ammonis's Smoke meeting dots, worms
  // and walls; plain Smoke lives well enough by itself), Schrödinger and his
  // complex orbits, julia and nova 2 (2026-12-02: without a slot the orbits hardly lived, 6 kept of 54; interest
  // now marks down the spinning spirals they'd made before, as only oscillating). SmoothLife's ended the same day
  // (Dan not taken with it), Lenia's 2026-12-01 (Dan's no). And one for any rule in a fluid (2026-12-03, Dan: RDs
  // made self-advecting), three of them since 2026-12-05 (Dan: more weight, the fluid couplings looking interesting)
  const freshFluid = () => { for (;;) { const g = randomGenome(); if (g.fl) return g; if (fluidOK(g)) return withFluid(g); } };
  // And one for rdui's own rules, as elements alone or coupled (2026-12-04, Dan: sand, mud and the Ready patterns, mix
  // things up a bit more). And KSE on spiral waves (2026-12-05, from f13775: Dan, keep its start's look going), one of the
  // fluid's three for it
  const isEl = (k) => k?.startsWith('el:');
  // (a focus, lab/out/fuzz-db/focus holding "coral": all but one slot hunting Coral sparks crossed with the rest, Dan
  // 2026-12-18; the last breeds from his likes, which the coral ones he likes will soon be)
  const focus = fs.existsSync(path.join(DB, 'focus')) ? fs.readFileSync(path.join(DB, 'focus'), 'utf8').trim() : '';
  const HUNTS = focus === 'coral' ? [[['coral'], BATCH - 1]] : [[['smokedots', 'smokesol'], 1], [['schrod'], 1], [['julia', 'nova2'], 1], [['fluid'], 2], [['el'], 1], [['kses'], 1]];
  for (const [kins, slots] of HUNTS) {
    const inFam = (e) => (kins[0] === 'coral' ? isCoral(e.genome) : kins[0] === 'fluid' ? !!e.genome.fl : kins[0] === 'el' ? isEl(e.genome.kin) || isEl(e.genome.x?.a) || isEl(e.genome.x?.b) : kins.includes(e.genome.kin));
    const fam = Object.values(db.entries).filter((e) => inFam(e) && e.status).map((e) => ({ e, f: al(e) ? 0 : huntFit(e, ex[e.id]) })).sort((a, b) => b.f - a.f).slice(0, 12);
    for (let i = 0; i < slots && out.length < BATCH; i++) {
      // (the elements' fresh more often: 244 of them to range over)
      if (fam.length < 4 || Math.random() < (kins[0] === 'el' ? 0.6 : kins[0] === 'coral' ? 0.5 : 0.25)) add(kins[0] === 'fluid' ? freshFluid() : kins[0] === 'coral' ? coralGenome() : randomGenome(kins[0]), 'hunt');
      else { const p = pick(fam.slice(0, Math.random() < 0.6 ? 4 : 12)).e; add(mutate(p.genome, fam[0].f > 1 ? 0.6 : 1), 'hunt', [p.id]); }
    }
  }
  // the most interesting keepers (by the lab's look at them), bred from a little whether rated or not
  // (older ones' interest with their morph, from extra.json)
  const iof = (e) => interestOf(e, ex[e.id]);
  const top = Object.values(db.entries).filter((e) => e.status === 'kept' && iof(e) && !RETIRED.test(e.summary) && !al(e) && !(rt.ratings[e.id]?.score < 0)).sort((a, b) => iof(b) - iof(a)).slice(0, 20);
  while (out.length < BATCH) {
    const r = Math.random();
    if (top.length >= 5 && Math.random() < 0.2) { const p = pickBy(top, spread).id; add(mutate(db.entries[p].genome), 'auto', [p]); }
    else if (liked.length && r < 0.45) { const p = pickLiked(); add(mutate(db.entries[p].genome), 'mutant', [p]); }
    else if (liked.length >= 2 && r < 0.6) { const a = pickLiked(), b = pickLiked(); if (a !== b) add(cross(db.entries[a].genome, db.entries[b].genome), 'cross', [a, b]); }
    else add(randomGenome(), 'random');
  }
  return out;
}

/** The clip to run again for its raw measures: unrated, not set aside or under another as alike, none yet (nor a try
 *  that didn't keep: f1921 came back rejected batch after batch). */
function rawAgain() {
  const rt = read(path.join(DB, 'ratings.json'), { ratings: {} }), ex = read(path.join(DB, 'extra.json'), {}), so = read(path.join(DB, 'sorted.json'), {});
  let best = null, bl = -1;
  for (const [id, l] of Object.entries(so.like ?? {})) {
    const e = db.entries[id];
    if (l > bl && e?.status === 'kept' && !e.frames && !e.raw && !e.rawTried && !ex[id]?.raw && !rt.ratings[id] && !so.aside?.[id] && !so.alike?.[id]) { best = e; bl = l; }
  }
  return best;
}
// how near a hunted rule came: kept (moving) best, then settled, then the later it died the better
const huntFit = (e, x) => {
  if (e.status === 'kept') return 1 + interestOf(e, x);
  const r = e.reason ?? '', n = Number(r.match(/by (\d+)/)?.[1] ?? 0);
  if (/^(steady|settled)/.test(r)) return 0.6 + Math.min(0.3, (e.change ?? 0) * 10);
  if (/^died/.test(r)) return 0.4 * Math.min(1, n / 2500);
  if (/^uniform/.test(r)) return 0.35;
  return 0;
};
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const pickBy = (a, w) => { let x = Math.random() * a.reduce((s, e) => s + w(e), 0); for (const e of a) if ((x -= w(e)) < 0) return e; return a[0]; };
const count = (k) => (db.counts[k] = (db.counts[k] ?? 0) + 1);
for (let done = 0; done < MAX; done++) {
  if (fs.existsSync(path.join(DB, 'stop'))) { status({ state: 'stopped' }); logf('stopped'); break; }
  if (fs.existsSync(path.join(DB, 'pause'))) { status({ state: 'paused' }); await new Promise((r) => setTimeout(r, 5000)); continue; }
  const batch = nextBatch(), items = [];
  const itemOf = (e, rule) => { const K = kinOf(e.genome); return { id: e.id, rule, init: e.genome.init, spot: [K.species.indexOf(K.spot[0]), K.spot[1]], spot2: K.spot2 && [K.species.indexOf(K.spot2[0]), K.spot2[1]], frames: e.frames, seed: e.seed, warm: isCoral(e.genome) ? 16000 : undefined, alias: isCoral(e.genome) ? 0.45 : undefined, hue: e.hue, psi: K.wave ? [0, 1] : undefined, walls: e.genome.kin === 'smokesol' }; };
  for (const e of batch) {
    db.entries[e.id] = e;
    const rule = compile(e.genome, e.id);
    try { R.compileRule(rule); } catch (err) { e.status = 'error'; e.reason = 'compile: ' + err.message.slice(0, 200); count('error'); continue; }
    items.push(itemOf(e, rule));
  }
  // and one older clip again, for its raw-reagent measures (Dan, 2026-12-04: gradually, one a batch): the unrated one
  // the picture model likes best of those without them, from its seed and hue; only its raw kept
  const again = rawAgain();
  if (again) items.push(itemOf(again, compile(again.genome, again.id)));
  write(path.join(DB, 'batch.json'), { items });
  status({ state: 'running', batch: batch.map((e) => e.id), origins: batch.map((e) => e.origin), batches: db.batches });
  logf(`batch ${db.batches + 1}: ${batch.map((e) => `${e.id} (${e.origin}) ${e.summary}`).join(' | ')}`);
  fs.rmSync(FRAMES, { recursive: true, force: true });
  const run = spawnSync('node', [path.join(here, 'run.mjs'), 'fuzz', JSON.stringify({ batch: '/lab/out/fuzz-db/batch.json' })],
    { cwd: path.join(here, '..'), encoding: 'utf8', timeout: 40 * 60 * 1000, env: { ...process.env, LAB_LIVE: '0' } });
  const res = read(path.join(FRAMES, 'result.json'), []);
  status({ state: 'saving', batch: batch.map((e) => e.id), batches: db.batches });
  if (!res.length) logf(`batch failed: ${(run.stderr || run.stdout || '').slice(-400)}`);
  for (const r of res) {
    const e = db.entries[r.id];
    if (!e) continue;
    if (e === again) { if (r.raw) e.raw = r.raw; else e.rawTried = r.status; logf(`${e.id} again: raw ${r.raw ? r.raw.interest : r.status}`); continue; }
    Object.assign(e, { status: r.status, reason: r.reason, kind: r.kind, spf: r.spf, change: r.change, rough: r.rough, rest: r.rest, sharp: r.sharp, zc: r.zc, het: r.het, hv: r.hv, hp: r.hp, morph: r.morph, ranges: r.ranges, intro: r.intro, alias: r.alias, flicker: r.flicker, endMove: r.endMove, recur: r.recur, hue: r.hue, raw: r.raw });
    if (r.status === 'kept') e.interest = interest(r);
    count(e.status === 'kept' ? `kept ${e.kind}` : e.status === 'rejected' ? String(e.reason).replace(/ by \d+| \(.*\)/g, '') : 'error');
    if (e.status !== 'kept') continue;
    // the clip, at 24 fps, and a still from its middle
    const src = path.join(FRAMES, e.id);
    const enc = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '24', '-i', path.join(src, 'f%04d.jpg'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '24', '-movflags', '+faststart', path.join(CLIPS, `${e.id}.mp4`)], { encoding: 'utf8' });
    if (enc.status !== 0) { e.status = 'error'; e.reason = 'ffmpeg: ' + enc.stderr.slice(0, 200); continue; }
    // (past the intro of its start, if it has one)
    fs.copyFileSync(path.join(src, `f${String((r.intro ?? 0) + 60).padStart(4, '0')}.jpg`), path.join(CLIPS, `${e.id}.jpg`));
  }
  db.batches++;
  write(path.join(DB, 'db.json'), db);
  const kept = batch.filter((e) => e.status === 'kept').length, why = {};
  for (const e of batch) if (e.status !== 'kept') { const k = String(e.reason ?? e.status ?? 'no result').replace(/ by \d+| \(.*\)|:.*/g, ''); why[k] = (why[k] ?? 0) + 1; }
  last = { batch: db.batches, n: batch.length, kept, why, at: Date.now() };
  logf(`batch ${db.batches} done: ${kept}/${batch.length} kept`);
}
