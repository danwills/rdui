// npx tsx lab/fuzz-review.mjs [port, default 5200]
// The fuzzer's review page (http://127.0.0.1:5200): the worker's clips (lab/fuzz-worker.mjs) in a grid, each to rate
// (❤️ 👍 👎 🙈), note, ask for more like, breed with another, read the formula of, or take away as an rdui rule (.json,
// for My rules → import). Ratings and requests go to lab/out/fuzz-db/ratings.json, which the worker breeds from.
import http from 'http';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { compile, blurb, RETIRED } from './fuzz/genes.ts';
// (and rdui's own rules as elements, el:<id>)
import './fuzz/pool.mjs';
import { aliased, interestOf, FLICKER } from './fuzz/interest.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const DB = path.join(here, 'out', 'fuzz-db'), CLIPS = path.join(DB, 'clips');
fs.mkdirSync(CLIPS, { recursive: true });
const port = Number(process.argv[2] ?? 5200);
// the unrated pre-sorted by Dan's ratings (lab/fuzz/sorter.ts), every 90 s by lab/fuzz-sort.mjs in a process of its
// own (in this one, its minute of work froze the page's ratings: Dan, 2026-12-04, clicks patchy), into sorted.json
let sorting = null;
function resort() {
  if (sorting) return;
  sorting = spawn(process.execPath, [...process.execArgv, path.join(here, 'fuzz-sort.mjs')], { stdio: ['ignore', 'ignore', 'inherit'] });
  sorting.on('exit', () => (sorting = null));
}
setTimeout(resort, 1000); setInterval(resort, 90000);
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DB, f), 'utf8')); } catch { return d; } };
const write = (f, x) => { const p = path.join(DB, f); fs.writeFileSync(p + '.tmp', JSON.stringify(x, null, 1)); fs.renameSync(p + '.tmp', p); };
const ratings = () => read('ratings.json', { ratings: {}, requests: [] });

const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>rdui fuzz</title>
<style>
:root { --bg: #0d0f14; --card: #161a22; --line: #252b38; --fg: #d8dce6; --dim: #8a93a6; --hot: #ffcc66; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 13px ui-monospace, monospace; }
header { position: sticky; top: 0; z-index: 5; background: #0d0f14ee; border-bottom: 1px solid var(--line); padding: 8px 12px; display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; }
header b { color: var(--hot); } #stat { color: var(--dim); min-width: 46ch; } #fresh { min-width: 11ch; } select, button, input { font: inherit; color: var(--fg); background: var(--card); border: 1px solid var(--line); border-radius: 5px; padding: 3px 7px; }
button { cursor: pointer; } button:hover { border-color: #4a5468; } button.on { border-color: var(--hot); color: var(--hot); }
#grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 10px; padding: 12px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 7px; overflow: hidden; display: flex; flex-direction: column; }
.card.sel { border-color: var(--hot); } .card.done { opacity: 0.4; } .card .gone { color: var(--dim); } .card video { width: 100%; aspect-ratio: 1; display: block; background: #000; }
.meta { padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; }
.top { display: flex; justify-content: space-between; gap: 6px; } .id { color: var(--hot); } .kind { color: var(--dim); }
.sum { color: #b9c0cf; word-break: break-word; } .blurb { color: #8f98aa; font-size: 12px; margin-top: 2px; } .badge { color: #e0c27a; font-size: 12px; } .row { display: flex; gap: 4px; flex-wrap: wrap; }
.row button { padding: 2px 6px; } .note { width: 100%; } pre { margin: 0; padding: 6px 8px; white-space: pre-wrap; word-break: break-all; color: #9fb3d1; background: #0b0d12; max-height: 260px; overflow: auto; font-size: 11px; }
.reasons { color: var(--dim); font-size: 12px; }
#player { position: fixed; inset: 0; z-index: 20; background: #000; display: none; flex-direction: column; }
#player.open { display: flex; } #pstage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; }
#pstage video, #pstage canvas { max-width: 100%; max-height: 100%; aspect-ratio: 1; height: 100%; object-fit: contain; }
#pbar { background: #0d0f14ee; border-top: 1px solid var(--line); padding: 8px 12px; display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
#pbar .big { font-size: 18px; padding: 4px 12px; } #pinfo { flex: 1 1 300px; min-width: 0; } #pinfo .sum { font-size: 12px; } #pbar .note { width: 220px; }
#pfx { position: absolute; left: 12px; top: 12px; max-width: min(640px, 90vw); max-height: 70vh; opacity: 0.92; display: none; } #pfx.show { display: block; }
#pkeys { color: var(--dim); font-size: 11px; }
#ptile { position: absolute; inset: 0; width: 100%; height: 100%; display: none; } #player.tile #ptile { display: block; } #player.tile #pstage { visibility: hidden; }
#player.tile #pbar, #player.tile #pfx { display: none; } #player.tile { cursor: none; }
#ptilehint { position: absolute; left: 50%; top: 24px; transform: translateX(-50%); background: #0d0f14d0; color: #cfd6e4; padding: 8px 16px; border-radius: 8px; font-size: 14px; opacity: 0; transition: opacity 0.6s; pointer-events: none; } #ptilehint.on { opacity: 1; }
#pconfirm { position: absolute; left: 50%; top: 40%; transform: translate(-50%, -50%); background: #0d0f14e8; border: 1px solid var(--line); border-radius: 12px; padding: 16px 20px; display: none; gap: 14px; align-items: center; font-size: 26px; z-index: 2; } #pconfirm.on { display: flex; } #pconfirm .big { font-size: 28px; padding: 8px 22px; }
#pnote.ask { outline: 2px solid #e0c27a; background: #2a2414; } #ptileb.on { background: #2a3550; }
#paused { position: fixed; left: 0; right: 0; bottom: 0; z-index: 10; display: none; align-items: center; justify-content: center; gap: 16px; padding: 14px; background: #ffcc66; color: #1a1300; font-size: 18px; font-weight: bold; box-shadow: 0 -4px 24px #000a; }
#paused.on { display: flex; }
#doing { position: fixed; left: 0; right: 0; bottom: 0; z-index: 9; padding: 6px 12px; background: #0d0f14f2; border-top: 1px solid var(--line); color: var(--dim); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#doing b { color: var(--fg); font-weight: normal; } #doing .warn { color: var(--hot); } #grid { padding-bottom: 44px; } #paused button { font-size: 16px; padding: 6px 16px; background: #1a1300; color: #ffcc66; border-color: #1a1300; }
</style>
<header><b>rdui fuzz</b><span id="stat">…</span>
<label>show <select id="filter"><option value="prime" selected title="unrated, and in the picture model's top tenth for likely liked, unless its raw-reagent interest is near nothing">⭐ prime</option><option value="new">unrated</option><option value="liked">liked</option><option value="loved">❤️ loved</option><option value="mixed">🌗 some good, some bad</option><option value="aside">🤖 set aside: probably no</option><option value="seen" title="unrated, but near one you gave a 🔁 (or once you've given a few, near any you liked or 🔁'd)">🔁 near ones seen</option><option value="all">all kept</option><option value="hidden">hidden / 👎 / 🔁</option></select></label>
<label>sort <select id="sort"><option value="prime" selected title="the picture model's chance of a like times how unlike your likes it is">likely and unlike your likes ⭐</option><option value="new">newest</option><option value="old">oldest</option><option value="score">best</option><option value="interest">most interesting</option><option value="likely">likely liked first 🤖</option><option value="hp">pattern entropy ↓</option><option value="hpm" title="nearest 3 bits first: rich spiral and labyrinth fields (under 1.5: a few big shapes; over 4: fine grain; ~7: noise)">pattern entropy, ~3 first</option><option value="hv">value entropy ↓</option><option value="morph" title="how much the shapes change, past sliding and pulsing (~0: still, scrolling or pulsing)">morph ↓</option></select></label>
<button id="playall" title="each clip in turn, full screen, looping: ← → to move, keys to rate">▶ play all fullscreen</button>
<label title="only the clip under the mouse plays (lighter on the GPU)"><input type="checkbox" id="hoverplay"> play on hover</label>
<button id="fresh" style="visibility: hidden" title="add the new clips (the grid only changes when asked, so nothing moves under the mouse)">⟳ new</button><button id="pause">pause</button><span class="reasons" id="reasons"></span></header>
<div id="grid"></div>
<div id="doing">…</div>
<div id="paused"><span id="pausedby">⏸ the worker is paused: no new clips</span><button id="unpause">▶ resume</button></div>
<div id="player"><div id="pstage"><video id="pv" muted loop playsinline></video></div><canvas id="ptile"></canvas><div id="ptilehint">back, Esc or t for the controls</div><div id="pconfirm"><span id="pconfq"></span><button class="big" id="pconfy">✓</button><button class="big" id="pconfn">✕</button></div><pre id="pfx"></pre>
<div id="pbar"><button class="big" id="pprev" title="previous (←)">⏮</button><button class="big" id="pnext" title="next (→)">⏭</button>
<span id="prate"></span><button id="pmore" title="three mutants of this, next batch (m)">🧬 more</button><button id="pbreed" title="pick this, then another to breed them (b)">⚭ breed</button><button id="plonger" title="this again from the same start, 4× as long, next batch (l)">⏩ longer</button>
<a id="prule"><button title="this as an rdui rule: My rules → import">⤓ rule</button></a><button id="pfxb" title="the formula (f)">{ }</button><button id="ptileb" title="tiled over the whole screen, at its shorter side, nothing else shown (t; back, Esc or t again for the controls): the sims wrap round, so the tiles join">⊞ tile</button>
<input class="note" id="pnote" placeholder="note…"><label title="move on by itself after 3 loops"><input type="checkbox" id="pauto"> auto-next</label>
<span id="pinfo"><span class="id" id="pid"></span> <span class="kind" id="pkind"></span><div class="sum" id="psum"></div><div class="blurb" id="pblurb"></div></span>
<span id="pkeys">← → · ↑ 👍 ctrl+↑ ❤️ ↓ 👎 ctrl+↓ 🙈 shift+↓ 🔁 space 🌗 · (1 ❤️ 2 👍 5 🌗 6 🔁 3 👎 4 🙈) · m b f t · p pause · esc · swipe ↑ ↓ rate, ← → move</span><button class="big" id="pclose" title="close (esc)">✕</button></div></div>
<script>
let data = { entries: [], ratings: {}, status: {}, retired: {}, waiting: [] }, breedFrom = null;
const $ = (s) => document.querySelector(s);
const api = (p, body) => fetch('/api/' + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}).then((r) => r.json());
const hover = () => $('#hoverplay').checked;
const seen = new IntersectionObserver((es) => es.forEach((e) => { const v = e.target; if (e.isIntersecting) { if (!v.src) v.src = v.dataset.src; if (!hover() && !playerOpen()) v.play().catch(() => {}); } else v.pause(); }), { rootMargin: '200px' });
const playerOpen = () => $('#player').classList.contains('open');
function score(id) { return data.ratings[id]?.score; }
// a rating's save, undone on the page (and said) if the server didn't take it
function saved(p, undo) {
  p.then((r) => { if (!r || r.error) throw new Error(r?.error ?? 'no answer'); }).catch((err) => { undo(); alert('⚠ That rating did not save (' + err.message + '): press it again?'); });
}
// (the server's pre-sorting: set aside, and alike under a group's top clip)
const srt = () => data.sorted ?? { aside: {}, groups: {}, alike: {}, seen: {} };
const seenNear = (id) => srt().seen?.[id];
// prime (Dan, 2026-12-04: more stringent, mainly the really prime candidates; then the most interesting that are also
// the most unlike his likes): the top tenth by the picture model's chance of a like times how far it is from the
// nearest he's liked or 🔁'd (lab/fuzz/sorter.ts's novel), each as a rank among the unrated, less any whose
// raw-reagent interest (lab/fuzz.ts) is near nothing
const RAW_FLOOR = 0.05;
let primeAt = null, primeBy = {};
const pct = (o) => { const ks = Object.keys(o).sort((a, b) => o[a] - o[b]), out = {}; ks.forEach((k, i) => (out[k] = (i + 1) / ks.length)); return out; };
const primeScore = (id) => primeBy[id] ?? -1;
function primeCut() {
  if (primeAt === null) {
    const lk = pct(srt().like ?? {}), nv = pct(srt().novel ?? {});
    primeBy = {};
    for (const id in lk) primeBy[id] = lk[id] * (Object.keys(nv).length ? nv[id] ?? 0 : 1);
    const v = Object.values(primeBy).sort((a, b) => a - b); primeAt = v.length ? v[Math.floor(v.length * 0.9)] : Infinity;
  }
  return primeAt;
}
const prime = (e) => primeScore(e.id) >= primeCut() && !((e.raw?.interest ?? 1) < RAW_FLOOR);
const group = (id) => srt().groups[id]?.filter((g) => !data.ratings[g]?.score || data.ratings[g]?.auto === id);
function card(e) {
  const c = document.createElement('div'); c.className = 'card'; c.dataset.id = e.id;
  const v = document.createElement('video'); v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'none'; v.poster = '/clips/' + e.id + '.jpg'; v.dataset.src = '/clips/' + e.id + '.mp4';
  seen.observe(v); c.append(v);
  v.onmouseenter = () => { if (hover()) { if (!v.src) v.src = v.dataset.src; v.play().catch(() => {}); } };
  v.onmouseleave = () => { if (hover()) v.pause(); };
  v.ondblclick = () => openPlayer(e.id);
  const m = document.createElement('div'); m.className = 'meta';
  m.innerHTML = '<div class="top"><span class="id">' + e.id + '</span><span class="kind">' + (e.kind ?? '') + (e.interest ? ' · interest ' + e.interest.toFixed(2) : '') + (e.hp !== undefined ? ' · H ' + e.hp.toFixed(1) + '/' + e.hv.toFixed(1) : '') + (e.morph !== undefined ? ' · morph ' + e.morph.toFixed(2) : '') + ' · ' + (e.spf ?? '?') + ' steps/frame · ' + e.origin + (e.parents.length ? ' of ' + e.parents.join(' × ') : '') + '</span></div><div class="sum"></div>';
  m.querySelector('.sum').textContent = e.summary;
  const gr = group(e.id), as = srt().aside[e.id];
  if (!score(e.id) && seenNear(e.id) && !gr?.length && !as) { const bd = document.createElement('div'); bd.className = 'badge'; bd.textContent = '🔁 seen before: near ' + seenNear(e.id); m.querySelector('.sum').before(bd); }
  if (gr?.length || as) { const bd = document.createElement('div'); bd.className = 'badge'; bd.textContent = gr?.length ? '👯 +' + gr.length + ' alike: rating this rates them too' : '🤖 probably no: ' + (srt().by ? as[0] : 'like ' + as.join(', ')); bd.title = gr?.length ? gr.join(' ') : 'set aside: its nearest rated clips were all a no'; m.querySelector('.sum').before(bd); }
  if (srt().like?.[e.id] !== undefined && !score(e.id)) { const lk = document.createElement('span'); lk.className = 'badge'; lk.textContent = ' · 🤖 ' + Math.round(100 * srt().like[e.id]) + '% likely liked'; m.querySelector('.kind').append(lk); }
  if (e.blurb) { const bl = document.createElement('div'); bl.className = 'blurb'; bl.textContent = e.blurb; m.querySelector('.sum').after(bl); }
  const row = document.createElement('div'); row.className = 'row';
  // (rated, asked about, bred: the card changes where it is, dimmed if it no longer belongs, and the grid stays still)
  // (🌗 some good, some bad: Dan, 2026-12-03; it wants a note saying which, and asks for one if there isn't)
  const rate = (s, label, tip) => { const b = document.createElement('button'); b.textContent = label; b.title = tip; b.dataset.s = s; if (score(e.id) === s) b.className = 'on'; b.onclick = async () => {
    const ns = score(e.id) === s ? 0 : s;
    if (ns === 0.5 && !note.value.trim()) { const t = prompt('🌗 What is good about it, and what is the problem?'); if (!t || !t.trim()) return; note.value = t.trim(); }
    const gr = group(e.id);
    // (shown at once, then saved: Dan, 2026-12-04, it waiting on the server made the clicks look patchy)
    const was = score(e.id);
    data.ratings[e.id] = { ...data.ratings[e.id], score: ns, note: note.value };
    for (const g of gr ?? []) data.ratings[g] = ns ? { score: ns, auto: e.id } : {};
    const show = (v) => row.querySelectorAll('[data-s]').forEach((x) => x.classList.toggle('on', +x.dataset.s === v));
    show(ns); c.classList.toggle('done', !fits(e));
    saved(api('rate', { id: e.id, score: ns, note: note.value, ...(gr?.length ? { group: gr } : {}) }), () => { data.ratings[e.id] = { ...data.ratings[e.id], score: was }; show(was); c.classList.toggle('done', !fits(e)); }); }; return b; };
  row.append(rate(2, '❤️', 'love: bred from most'), rate(1, '👍', 'like: bred from'), rate(0.5, '🌗', 'some good, some bad: say which in the note (bred from a little)'), rate(-0.5, '🔁', 'seen it: too like ones before (not a no: liked the first time maybe, just not again); unrated ones near it are moved out of the way'), rate(-1, '👎', 'no'), rate(-2, '🙈', 'hide'));
  const more = document.createElement('button'); more.textContent = '🧬 more'; more.title = 'three mutants of this, next batch'; more.onclick = async () => { await api('more', { id: e.id }); data.waiting.push(e.id); c.classList.add('done'); more.textContent = '🧬 asked'; more.disabled = true; };
  const longer = document.createElement('button'); longer.textContent = '⏩ longer'; longer.title = 'this again from the same start, 4× as long, next batch'; longer.onclick = async () => { await api('longer', { id: e.id }); longer.textContent = '⏩ asked'; longer.disabled = true; };
  const breed = document.createElement('button'); breed.className = 'brd'; breed.textContent = breedFrom === e.id ? '⚭ with…' : '⚭ breed'; breed.title = 'pick this, then another to breed them (two children, next batch)';
  breed.onclick = async () => { if (!breedFrom) breedFrom = e.id; else if (breedFrom === e.id) breedFrom = null; else { await api('breed', { a: breedFrom, b: e.id }); breedFrom = null; } marks(); };
  const rule = document.createElement('a'); rule.href = '/api/rule/' + e.id; rule.download = 'fuzz-' + e.id + '.json'; rule.innerHTML = '<button title="this as an rdui rule: My rules → import">⤓ rule</button>';
  const fx = document.createElement('button'); fx.textContent = '{ }'; fx.title = 'the formula';
  fx.onclick = async () => { const p = c.querySelector('pre'); if (p) { p.remove(); return; } const r = await (await fetch('/api/rule/' + e.id)).json(); const pre = document.createElement('pre'); pre.textContent = r.formula + '\\n\\n' + r.params.map((q) => q.name + ' = ' + (+q.value.toPrecision(4))).join('  '); c.append(pre); };
  row.append(more, longer, breed, rule, fx);
  const note = document.createElement('input'); note.className = 'note'; note.placeholder = 'note…'; note.value = data.ratings[e.id]?.note ?? '';
  note.onchange = () => api('rate', { id: e.id, score: score(e.id) ?? 0, note: note.value });
  m.append(row, note); c.append(m);
  if (breedFrom === e.id) c.classList.add('sel');
  return c;
}
// the breeding pick's outline and buttons, in place
function marks() { document.querySelectorAll('#grid .card').forEach((c) => { c.classList.toggle('sel', c.dataset.id === breedFrom); c.querySelector('.brd').textContent = c.dataset.id === breedFrom ? '⚭ with…' : '⚭ breed'; }); }
// retired: unrated ones from before a screen or an operator was dropped
// (and ones waiting on their 🧬 more, till the mutants are in)
function fits(e) {
  const f = $('#filter').value, s = score(e.id);
  return e.status === 'kept' && !(data.retired[e.id] && !s) && !data.waiting.includes(e.id) && (f === 'new' || f === 'prime' ? !s && !srt().aside[e.id] && !srt().alike[e.id] && !seenNear(e.id) && (f === 'new' || prime(e)) : f === 'aside' ? !s && !!srt().aside[e.id] : f === 'seen' ? !s && !!seenNear(e.id) : f === 'liked' ? s > 0 : f === 'loved' ? s === 2 : f === 'mixed' ? s === 0.5 : f === 'hidden' ? s < 0 : !(s < -1));
}
function shown() {
  const so = $('#sort').value;
  const es = data.entries.filter(fits);
  primeCut();
  return es.sort((a, b) => so === 'prime' ? primeScore(b.id) - primeScore(a.id) || b.at - a.at : so === 'old' ? a.at - b.at : so === 'score' ? (score(b.id) ?? 0) - (score(a.id) ?? 0) || b.at - a.at : so === 'interest' ? (b.interest ?? -1) - (a.interest ?? -1) : so === 'likely' ? (srt().like?.[b.id] ?? -1) - (srt().like?.[a.id] ?? -1) || (b.interest ?? -1) - (a.interest ?? -1) : so === 'hp' || so === 'hv' || so === 'morph' ? (b[so] ?? -1) - (a[so] ?? -1)
    : so === 'hpm' ? Math.abs((a.hp ?? 99) - 3) - Math.abs((b.hp ?? 99) - 3) : b.at - a.at);
}
function render() {
  if (playerOpen()) { stale = true; return; }
  $('#grid').replaceChildren(...shown().slice(0, 200).map((e) => card(e)));
  $('#fresh').style.visibility = 'hidden'; known = new Set(data.entries.map((e) => e.id));
}
let stale = false, known = new Set();

// --- the player: the list as it was when opened (so rating doesn't pull clips out from under it), one at a time
let plist = [], pi = 0, loops = 0;
const pv = $('#pv');
function openPlayer(startId) {
  plist = shown(); if (!plist.length) return;
  pi = Math.max(0, plist.findIndex((e) => e.id === startId));
  document.querySelectorAll('#grid video').forEach((v) => v.pause());
  $('#player').classList.add('open');
  document.documentElement.requestFullscreen?.().catch(() => {});
  show();
}
function closePlayer() {
  setTiled(false);
  $('#player').classList.remove('open'); pv.pause(); pv.removeAttribute('src'); pv.load();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (stale) { stale = false; render(); } else document.querySelectorAll('#grid video').forEach((v) => { if (!hover() && v.src) v.play().catch(() => {}); });
}
function show() {
  const e = plist[pi]; loops = 0; poke();
  pv.poster = '/clips/' + e.id + '.jpg'; pv.src = '/clips/' + e.id + '.mp4'; pv.play().catch(() => {});
  // the next one, fetched ahead
  const n = plist[pi + 1]; if (n) fetch('/clips/' + n.id + '.mp4').catch(() => {});
  $('#pid').textContent = e.id + '  ' + (pi + 1) + '/' + plist.length;
  $('#pkind').textContent = (e.kind ?? '') + (e.interest ? ' · interest ' + e.interest.toFixed(2) : '') + (e.hp !== undefined ? ' · H ' + e.hp.toFixed(1) + '/' + e.hv.toFixed(1) : '') + (e.morph !== undefined ? ' · morph ' + e.morph.toFixed(2) : '') + ' · ' + (e.spf ?? '?') + ' steps/frame · ' + e.origin + (e.parents.length ? ' of ' + e.parents.join(' × ') : '');
  const pg = group(e.id), pa = srt().aside[e.id], pn = !score(e.id) && seenNear(e.id);
  $('#psum').textContent = (pg?.length ? '👯 +' + pg.length + ' alike (rated with it) · ' : pa ? '🤖 probably no (like ' + pa.join(', ') + ') · ' : pn ? '🔁 seen before (near ' + pn + ') · ' : '') + e.summary; $('#pblurb').textContent = e.blurb ?? '';
  $('#prule').href = '/api/rule/' + e.id; $('#prule').download = 'fuzz-' + e.id + '.json';
  $('#pnote').value = data.ratings[e.id]?.note ?? ''; $('#pnote').classList.remove('ask'); $('#pnote').placeholder = 'note…';
  $('#pmore').textContent = '🧬 more'; $('#plonger').textContent = '⏩ longer';
  $('#pbreed').textContent = breedFrom === e.id ? '⚭ with…' : breedFrom ? '⚭ with ' + breedFrom : '⚭ breed';
  $('#pfx').classList.remove('show');
  const sc = score(e.id);
  $('#prate').replaceChildren(...[[2, '❤️', 'love (ctrl+↑, 1): moves on'], [1, '👍', 'like (↑, 2; swipe up): moves on'], [0.5, '🌗', 'some good, some bad (space, 5): say which in the note; moves on'], [-0.5, '🔁', 'seen it (shift+↓, 6): too like ones before, not a no; moves on'], [-1, '👎', 'no (↓, 3; swipe down): moves on'], [-2, '🙈', 'hide (ctrl+↓, 4): moves on']].map(([s, l, t]) => {
    const b = document.createElement('button'); b.className = 'big' + (sc === s ? ' on' : ''); b.textContent = l; b.title = t; b.onclick = () => prate(s); return b;
  }));
}
async function prate(s) {
  const e = plist[pi], sc = score(e.id), v = sc === s ? 0 : s;
  // (🌗 wants a note: asked for in the bar's note box, Enter rating it; a prompt() dropped Dan out of fullscreen)
  if (v === 0.5 && !$('#pnote').value.trim()) { askNote(); return; }
  $('#pnote').classList.remove('ask');
  const nt = $('#pnote').value, gr = group(e.id);
  data.ratings[e.id] = { ...data.ratings[e.id], score: v, note: nt };
  for (const g of gr ?? []) data.ratings[g] = v ? { score: v, auto: e.id } : {};
  saved(api('rate', { id: e.id, score: v, note: nt, ...(gr?.length ? { group: gr } : {}) }), () => { data.ratings[e.id] = { ...data.ratings[e.id], score: sc }; if (plist[pi] === e) show(); }); stale = true;
  // (any rating moves on, Dan 2026-12-02: likes too; taking one back stays)
  if (v !== 0 && pi + 1 < plist.length) step(1); else show();
}
function step(d) { $('#pconfirm').classList.remove('on'); const n = pi + d; if (n < 0 || n >= plist.length) return; pi = n; show(); }
// a minute with no input (keys, mouse, touch) moves on, unless paused
let idle = 0;
function poke() { clearTimeout(idle); if (playerOpen()) idle = setTimeout(() => { if (playerOpen() && !pv.paused) step(1); poke(); }, 60000); }
for (const ev of ['keydown', 'mousemove', 'mousedown', 'wheel', 'touchstart']) document.addEventListener(ev, poke, { passive: true });
pv.addEventListener('timeupdate', () => { if (pv.currentTime < 0.2 && pv.dataset.t > pv.duration - 0.5) { loops++; if ($('#pauto').checked && loops >= 3) step(1); } pv.dataset.t = pv.currentTime; });
$('#pprev').onclick = () => step(-1); $('#pnext').onclick = () => step(1); $('#pclose').onclick = closePlayer;
$('#pmore').onclick = async () => { await api('more', { id: plist[pi].id }); data.waiting.push(plist[pi].id); stale = true; $('#pmore').textContent = '🧬 asked'; };
$('#plonger').onclick = async () => { await api('longer', { id: plist[pi].id }); $('#plonger').textContent = '⏩ asked'; };
$('#pbreed').onclick = async () => { const id = plist[pi].id; if (!breedFrom) breedFrom = id; else if (breedFrom === id) breedFrom = null; else { await api('breed', { a: breedFrom, b: id }); breedFrom = null; $('#pbreed').textContent = '⚭ asked'; return; } show(); };
$('#pfxb').onclick = async () => { const p = $('#pfx'); if (p.classList.toggle('show')) { const r = await (await fetch('/api/rule/' + plist[pi].id)).json(); p.textContent = r.formula + '\\n\\n' + r.params.map((q) => q.name + ' = ' + (+q.value.toPrecision(4))).join('  '); } };
$('#pnote').onchange = () => { const e = plist[pi]; data.ratings[e.id] = { ...data.ratings[e.id], score: score(e.id) ?? 0, note: $('#pnote').value }; api('rate', { id: e.id, score: score(e.id) ?? 0, note: $('#pnote').value }); stale = true; };
$('#playall').onclick = () => openPlayer();
function askNote() {
  const n = $('#pnote'); n.classList.add('ask'); n.placeholder = '🌗 what is good, and what is the problem? (Enter rates it)';
  setTiled(false); n.focus();
}
$('#pnote').addEventListener('keydown', (k) => {
  if (k.key === 'Enter' && $('#pnote').classList.contains('ask')) { k.preventDefault(); if ($('#pnote').value.trim()) { $('#pnote').blur(); prate(0.5); } }
});
// tiled: the clip drawn over the whole screen at its shorter side, a tile in the middle, and nothing else (Dan,
// 2026-12-05: full-fullscreen, the rest of the UI back on a back action): a history step, so back (the phone's too)
// pops it, as do Esc and t
let tiled = false, tileHist = false, hintT = 0;
function setTiled(on) {
  if (on && !playerOpen()) return;
  tiled = on; $('#player').classList.toggle('tile', on); $('#ptileb').classList.toggle('on', on);
  if (on) {
    if (!tileHist) { history.pushState({ tile: 1 }, ''); tileHist = true; }
    $('#ptilehint').classList.add('on'); clearTimeout(hintT); hintT = setTimeout(() => $('#ptilehint').classList.remove('on'), 2000);
    requestAnimationFrame(drawTiles);
  } else if (tileHist) { tileHist = false; history.back(); }
}
window.addEventListener('popstate', () => { if (tileHist) { tileHist = false; setTiled(false); } });
function drawTiles() {
  if (!tiled || !playerOpen()) return;
  const c = $('#ptile'), d = devicePixelRatio || 1, W = Math.round(innerWidth * d), H = Math.round(innerHeight * d);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  if (pv.readyState >= 2) {
    const x = c.getContext('2d'), S = Math.min(W, H), x0 = ((W - S) / 2) % S - S, y0 = ((H - S) / 2) % S - S;
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    for (let y = y0; y < H; y += S) for (let X = x0; X < W; X += S) x.drawImage(pv, X, y, S, S);
  }
  requestAnimationFrame(drawTiles);
}
$('#ptileb').onclick = () => setTiled(!tiled);
// swipes (Dan, 2026-12-05): left and right to the next and previous clips, up and down a like or a no, asked first
// (✓ / ✕, gone by itself after 5 s); not from the bar, so its buttons and note still work
let sw = null, confT = 0, confS = 0;
function confirmRate(s) {
  confS = s; $('#pconfq').textContent = s > 0 ? '👍 like?' : '👎 no?'; $('#pconfirm').classList.add('on');
  clearTimeout(confT); confT = setTimeout(() => $('#pconfirm').classList.remove('on'), 5000);
}
$('#pconfy').onclick = () => { $('#pconfirm').classList.remove('on'); prate(confS); };
$('#pconfn').onclick = () => $('#pconfirm').classList.remove('on');
$('#player').addEventListener('touchstart', (t) => { sw = t.touches.length === 1 && !t.target.closest('#pbar, #pconfirm') ? { x: t.touches[0].clientX, y: t.touches[0].clientY } : null; }, { passive: true });
$('#player').addEventListener('touchend', (t) => {
  if (!sw) return;
  const dx = t.changedTouches[0].clientX - sw.x, dy = t.changedTouches[0].clientY - sw.y; sw = null;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < 60) return;
  if (Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1); else confirmRate(dy < 0 ? 1 : -1);
});

document.addEventListener('keydown', (k) => {
  if (!playerOpen() || k.target.tagName === 'INPUT') return;
  // (the arrows too, Dan 2026-12-05: ↑ like, Ctrl+↑ love, ↓ no, Ctrl+↓ hide, Shift+↓ seen it; space 🌗, so pause on p)
  const key = (k.ctrlKey || k.metaKey ? 'C-' : '') + (k.shiftKey && k.key.startsWith('Arrow') ? 'S-' : '') + k.key;
  const a = { ArrowRight: () => step(1), ArrowLeft: () => step(-1), Escape: () => (tiled ? setTiled(false) : closePlayer()), '1': () => prate(2), '2': () => prate(1), '3': () => prate(-1), '4': () => prate(-2), '5': () => prate(0.5), '6': () => prate(-0.5),
    ArrowUp: () => prate(1), 'C-ArrowUp': () => prate(2), ArrowDown: () => prate(-1), 'C-ArrowDown': () => prate(-2), 'S-ArrowDown': () => prate(-0.5), ' ': () => prate(0.5),
    m: () => $('#pmore').click(), t: () => setTiled(!tiled), l: () => $('#plonger').click(), b: () => $('#pbreed').click(), f: () => $('#pfxb').click(), p: () => (pv.paused ? pv.play() : pv.pause()) }[key];
  if (a) { k.preventDefault(); a(); }
});
// leaving fullscreen (esc in the browser) closes the player too
// (tiled, it just brings the controls back: Esc and the phone's back leave fullscreen first)
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && playerOpen()) { if (tiled) setTiled(false); else closePlayer(); } });
$('#hoverplay').onchange = () => document.querySelectorAll('#grid video').forEach((v) => (hover() ? v.pause() : v.src && v.play().catch(() => {})));
async function load(redraw = true) {
  data = await api('db'); primeAt = null;
  const st = data.status, kept = data.entries.filter((e) => e.status === 'kept').length;
  $('#stat').textContent = (st.state ?? 'no worker') + ' · ' + data.entries.length + ' tried, ' + kept + ' kept · batch ' + (st.batches ?? 0) + (st.at ? ' · ' + Math.round((Date.now() - st.at) / 1000) + ' s ago' : '')
    + (data.sorted?.at ? ' · 🤖 ' + Object.keys(data.sorted.aside).filter((id) => !score(id)).length + ' set aside, 👯 ' + Object.keys(data.sorted.alike).filter((id) => !score(id)).length + ' alike under ' + Object.keys(data.sorted.groups).filter((id) => !score(id)).length + ' clips' + (data.sorted.by ? ', by the ' + data.sorted.by : '') + ' · ⭐ ' + data.entries.filter((e) => e.status === 'kept' && !score(e.id) && !srt().aside[e.id] && !srt().alike[e.id] && !seenNear(e.id) && !data.retired[e.id] && prime(e)).length + ' prime, 🔁 ' + Object.keys(srt().seen ?? {}).filter((id) => !score(id)).length + ' near ones seen' : '');
  $('#reasons').textContent = Object.entries(data.counts ?? {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' ' + v).join(' · ');
  $('#pause').textContent = data.paused ? '▶ resume' : '⏸ pause';
  // (a banner at the bottom while paused, over the grid rather than moving it)
  $('#paused').classList.toggle('on', !!data.paused);
  $('#pausedby').textContent = '⏸ the worker is paused (' + (data.paused === 'you' ? 'by you' : data.paused) + '): no new clips';
  if (redraw) return render();
  // (otherwise only a count of what's new, for ⟳)
  const n = shown().filter((e) => !known.has(e.id)).length;
  $('#fresh').textContent = '⟳ ' + n + ' new'; $('#fresh').style.visibility = n ? 'visible' : 'hidden';
}
$('#fresh').onclick = () => { render(); window.scrollTo(0, 0); };
$('#filter').onchange = render; $('#sort').onchange = render;
$('#pause').onclick = async () => { if (!data.paused && !confirm('Pause the worker? (no new clips till it is resumed)')) return; await api(data.paused ? 'resume' : 'pause', {}); setTimeout(() => load(false), 300); };
$('#unpause').onclick = async () => { await api('resume', {}); setTimeout(() => load(false), 300); };
load();
// the status line: what the worker's doing, and how its last batch went
const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 90 ? s + ' s' : Math.round(s / 60) + ' min'; };
async function doing() {
  let d;
  try { d = await (await fetch('/api/status')).json(); } catch { $('#doing').innerHTML = '<span class="warn">⚠ no answer from the review server</span>'; return; }
  const st = d.status, l = st.last, el = $('#doing');
  $('#paused').classList.toggle('on', !!d.paused);
  if (d.paused) $('#pausedby').textContent = '⏸ the worker is paused (' + (d.paused === 'you' ? 'by you' : d.paused) + '): no new clips';
  const tally = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => v + ' ' + k).join(' · ');
  const n = (st.batches ?? 0) + 1, quiet = st.at && Date.now() - st.at > 15 * 60e3;
  let now = d.paused ? '⏸ paused' : st.state === 'running' ? '⚙ <b>batch ' + n + ' running</b> for ' + ago(st.at) + ': ' + (st.batch?.length ?? '?') + ' rules' + (st.origins ? ' (' + tally(st.origins.reduce((o, k) => ((o[k] = (o[k] ?? 0) + 1), o), {})) + ')' : '')
    : st.state === 'saving' ? '⚙ <b>batch ' + n + '</b>: saving its keepers’ clips' : st.state === 'stopped' ? '<span class="warn">⏹ the worker is stopped</span>' : '<span class="warn">⏹ no worker</span>';
  if (quiet && st.state === 'running') now += ' <span class="warn">(⚠ nothing heard for ' + ago(st.at) + ')</span>';
  el.innerHTML = now + (l ? ' · last, batch ' + l.batch + ', ' + ago(l.at) + ' ago: <b>' + l.kept + ' of ' + l.n + ' kept</b>' + (l.kept < l.n ? ' (' + tally(l.why) + ')' : '') : '');
}
doing(); setInterval(doing, 5000);
// new clips: counted on ⟳, the grid left as it is till that's pressed (Dan: it moving as they came in was asking
// for a click on the wrong clip)
setInterval(() => load(false), 20000);
</script>`;

const body = (req) => new Promise((ok) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => { try { ok(JSON.parse(s || '{}')); } catch { ok({}); } }); });
const json = (res, x) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); return; }
    // (the status line's, every few seconds)
    if (url.pathname === '/api/status') {
      const pf = path.join(DB, 'pause');
      return json(res, { status: read('status.json', {}), paused: fs.existsSync(pf) ? fs.readFileSync(pf, 'utf8').trim() || 'you' : null });
    }
    if (url.pathname === '/api/db') {
      const db = read('db.json', { entries: {}, counts: {} });
      // (extra.json: measures worked out afterwards for older clips, from their stills)
      const extra = read('extra.json', {});
      // (and its morph, with the interest that gives, over the lab's interest without it)
      const entries = Object.values(db.entries).map(({ genome: _g, rest: _r, ...e }) => {
        const x = extra[e.id];
        const o = { ...x, ...Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)), ...(x?.morph !== undefined && e.morph === undefined ? { morph: x.morph } : {}) };
        // (interest with its flicker too, measured since for most)
        // (and in plain words, for the kept: lab/fuzz/genes.ts's blurb)
        if (e.status !== 'kept') return o;
        let words = ''; try { words = blurb(_g); } catch {}
        return { ...o, interest: interestOf(e, x), blurb: words };
      });
      // retired: dropped by a later screen (retired.json), or using an operator since dropped
      const retired = read('retired.json', {});
      // (orbit, and the anisotropic ones: Dan's an instant no)
      for (const e of entries) if (RETIRED.test(e.summary)) retired[e.id] = 'operator';
      // (aliased: its detail at the grid's scale, from the lab or, for older ones, extra.json)
      for (const e of entries) if (e.status === 'kept' && aliased(db.entries[e.id], extra[e.id]?.alias)) retired[e.id] = 'aliased';
      // (and flickering over most of the frame: Dan gave 63 of the 65 he'd rated a no)
      for (const e of entries) if (e.status === 'kept' && (e.flicker ?? 0) > FLICKER) retired[e.id] = 'flickery';
      // (Dan: dynamic patterns only, for this trial)
      for (const e of entries) if (e.kind === 'static' || (e.status === 'kept' && e.change < 0.02)) retired[e.id] = 'steady';
      // waiting on more: asked for (🧬), and its three mutants not all run yet (Dan: out of the list till then)
      const rt = ratings(), waiting = [];
      for (const q of rt.requests) if (q.type === 'more' && db.entries[q.id]) {
        const done = entries.filter((e) => e.origin === 'more' && e.parents[0] === q.id && e.at >= q.at && e.status).length;
        if (done < 3) waiting.push(q.id);
      }
      // (paused: the pause file, which says who by: empty for this page's button)
      const pf = path.join(DB, 'pause'), paused = fs.existsSync(pf) ? fs.readFileSync(pf, 'utf8').trim() || 'you' : null;
      return json(res, { entries, counts: db.counts, ratings: rt.ratings, status: read('status.json', {}), retired, waiting, paused, sorted: read('sorted.json', { aside: {}, groups: {}, alike: {}, seen: {}, like: {}, th: { aside: 0, alike: 0 }, at: 0 }) });
    }
    const m = url.pathname.match(/^\/api\/rule\/(f\d+)$/);
    if (m) {
      const e = read('db.json', { entries: {} }).entries[m[1]];
      if (!e) { res.writeHead(404); res.end(); return; }
      const rule = compile(e.genome, e.id, e.rest);
      const note = ratings().ratings[e.id]?.note;
      if (note) rule.description += ` Note: ${note}`;
      res.writeHead(200, { 'content-type': 'application/json', 'content-disposition': `attachment; filename="fuzz-${e.id}.json"` });
      res.end(JSON.stringify(rule, null, 1));
      return;
    }
    if (req.method === 'POST') {
      const b = await body(req), rt = ratings();
      if (url.pathname === '/api/rate' && b.id) {
        rt.ratings[b.id] = { ...rt.ratings[b.id], score: b.score ?? 0, at: Date.now(), ...(b.note !== undefined ? { note: b.note } : {}) };
        // (a group's top clip: the ones alike take its rating, marked as taken, so breeding goes by Dan's own; taking
        // it back takes theirs back)
        if (b.group) {
          for (const [id, r] of Object.entries(rt.ratings)) if (r.auto === b.id) delete rt.ratings[id];
          if (b.score) for (const id of b.group) if (!rt.ratings[id]?.score) rt.ratings[id] = { score: b.score, auto: b.id, at: Date.now() };
        }
        write('ratings.json', rt);
      } else if (url.pathname === '/api/more' && b.id) { rt.requests.push({ type: 'more', id: b.id, at: Date.now() }); write('ratings.json', rt); }
      else if (url.pathname === '/api/longer' && b.id) { rt.requests.push({ type: 'longer', id: b.id, at: Date.now() }); write('ratings.json', rt); }
      else if (url.pathname === '/api/breed' && b.a && b.b) { rt.requests.push({ type: 'breed', a: b.a, b: b.b, at: Date.now() }); write('ratings.json', rt); }
      else if (url.pathname === '/api/pause') fs.writeFileSync(path.join(DB, 'pause'), '');
      else if (url.pathname === '/api/resume') fs.rmSync(path.join(DB, 'pause'), { force: true });
      return json(res, { ok: true });
    }
    // clips and stills, with ranges (video seeking wants them)
    const c = url.pathname.match(/^\/clips\/(f\d+\.(mp4|jpg))$/);
    if (c) {
      const f = path.join(CLIPS, c[1]);
      if (!fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
      const size = fs.statSync(f).size, type = c[2] === 'mp4' ? 'video/mp4' : 'image/jpeg';
      const r = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
      if (r) {
        const start = r[1] ? +r[1] : 0, end = r[2] ? +r[2] : size - 1;
        res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1 });
        fs.createReadStream(f, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes' });
        fs.createReadStream(f).pipe(res);
      }
      return;
    }
    res.writeHead(404); res.end();
  } catch (e) { res.writeHead(500); res.end(String(e)); }
}).listen(port, '127.0.0.1', () => console.log(`fuzz review on http://127.0.0.1:${port}`));
