// npx tsx lab/fuzz-review.mjs [port, default 5200]
// The fuzzer's review page (http://127.0.0.1:5200): the worker's clips (lab/fuzz-worker.mjs) in a grid, each to rate
// (❤️ 👍 👎 🙈), note, ask for more like, breed with another, read the formula of, or take away as an rdui rule (.json,
// for My rules → import). Ratings and requests go to lab/out/fuzz-db/ratings.json, which the worker breeds from.
import http from 'http';
import fs from 'fs';
import path from 'path';
import { compile } from './fuzz/genes.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const DB = path.join(here, 'out', 'fuzz-db'), CLIPS = path.join(DB, 'clips');
fs.mkdirSync(CLIPS, { recursive: true });
const port = Number(process.argv[2] ?? 5200);
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DB, f), 'utf8')); } catch { return d; } };
const write = (f, x) => { const p = path.join(DB, f); fs.writeFileSync(p + '.tmp', JSON.stringify(x, null, 1)); fs.renameSync(p + '.tmp', p); };
const ratings = () => read('ratings.json', { ratings: {}, requests: [] });

const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>rdui fuzz</title>
<style>
:root { --bg: #0d0f14; --card: #161a22; --line: #252b38; --fg: #d8dce6; --dim: #8a93a6; --hot: #ffcc66; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 13px ui-monospace, monospace; }
header { position: sticky; top: 0; z-index: 5; background: #0d0f14ee; border-bottom: 1px solid var(--line); padding: 8px 12px; display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; }
header b { color: var(--hot); } #stat { color: var(--dim); } select, button, input { font: inherit; color: var(--fg); background: var(--card); border: 1px solid var(--line); border-radius: 5px; padding: 3px 7px; }
button { cursor: pointer; } button:hover { border-color: #4a5468; } button.on { border-color: var(--hot); color: var(--hot); }
#grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 10px; padding: 12px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 7px; overflow: hidden; display: flex; flex-direction: column; }
.card.sel { border-color: var(--hot); } .card video { width: 100%; aspect-ratio: 1; display: block; background: #000; }
.meta { padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; }
.top { display: flex; justify-content: space-between; gap: 6px; } .id { color: var(--hot); } .kind { color: var(--dim); }
.sum { color: #b9c0cf; word-break: break-word; } .row { display: flex; gap: 4px; flex-wrap: wrap; }
.row button { padding: 2px 6px; } .note { width: 100%; } pre { margin: 0; padding: 6px 8px; white-space: pre-wrap; word-break: break-all; color: #9fb3d1; background: #0b0d12; max-height: 260px; overflow: auto; font-size: 11px; }
.reasons { color: var(--dim); font-size: 12px; }
</style>
<header><b>rdui fuzz</b><span id="stat">…</span>
<label>show <select id="filter"><option value="new">unrated</option><option value="liked">liked</option><option value="all">all kept</option><option value="hidden">hidden / 👎</option></select></label>
<label>sort <select id="sort"><option value="new">newest</option><option value="old">oldest</option><option value="score">best</option></select></label>
<button id="pause">pause</button><span class="reasons" id="reasons"></span></header>
<div id="grid"></div>
<script>
let data = { entries: [], ratings: {}, status: {} }, breedFrom = null;
const $ = (s) => document.querySelector(s);
const api = (p, body) => fetch('/api/' + p, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}).then((r) => r.json());
const seen = new IntersectionObserver((es) => es.forEach((e) => { const v = e.target; if (e.isIntersecting) { if (!v.src) v.src = v.dataset.src; v.play().catch(() => {}); } else v.pause(); }), { rootMargin: '200px' });
function score(id) { return data.ratings[id]?.score; }
function card(e) {
  const c = document.createElement('div'); c.className = 'card'; c.dataset.id = e.id;
  const v = document.createElement('video'); v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'none'; v.poster = '/clips/' + e.id + '.jpg'; v.dataset.src = '/clips/' + e.id + '.mp4';
  seen.observe(v); c.append(v);
  const m = document.createElement('div'); m.className = 'meta';
  const sc = score(e.id);
  m.innerHTML = '<div class="top"><span class="id">' + e.id + '</span><span class="kind">' + (e.kind ?? '') + ' · ' + (e.spf ?? '?') + ' steps/frame · ' + e.origin + (e.parents.length ? ' of ' + e.parents.join(' × ') : '') + '</span></div><div class="sum"></div>';
  m.querySelector('.sum').textContent = e.summary;
  const row = document.createElement('div'); row.className = 'row';
  const rate = (s, label, tip) => { const b = document.createElement('button'); b.textContent = label; b.title = tip; if (sc === s) b.className = 'on'; b.onclick = async () => { await api('rate', { id: e.id, score: sc === s ? 0 : s }); load(); }; return b; };
  row.append(rate(2, '❤️', 'love: bred from most'), rate(1, '👍', 'like: bred from'), rate(-1, '👎', 'no'), rate(-2, '🙈', 'hide'));
  const more = document.createElement('button'); more.textContent = '🧬 more'; more.title = 'three mutants of this, next batch'; more.onclick = async () => { await api('more', { id: e.id }); more.textContent = '🧬 asked'; };
  const breed = document.createElement('button'); breed.textContent = breedFrom === e.id ? '⚭ with…' : '⚭ breed'; breed.title = 'pick this, then another to breed them (two children, next batch)';
  breed.onclick = async () => { if (!breedFrom) { breedFrom = e.id; render(); } else if (breedFrom === e.id) { breedFrom = null; render(); } else { await api('breed', { a: breedFrom, b: e.id }); breedFrom = null; render(); } };
  const rule = document.createElement('a'); rule.href = '/api/rule/' + e.id; rule.download = 'fuzz-' + e.id + '.json'; rule.innerHTML = '<button title="this as an rdui rule: My rules → import">⤓ rule</button>';
  const fx = document.createElement('button'); fx.textContent = '{ }'; fx.title = 'the formula';
  fx.onclick = async () => { const p = c.querySelector('pre'); if (p) { p.remove(); return; } const r = await (await fetch('/api/rule/' + e.id)).json(); const pre = document.createElement('pre'); pre.textContent = r.formula + '\\n\\n' + r.params.map((q) => q.name + ' = ' + (+q.value.toPrecision(4))).join('  '); c.append(pre); };
  row.append(more, breed, rule, fx);
  const note = document.createElement('input'); note.className = 'note'; note.placeholder = 'note…'; note.value = data.ratings[e.id]?.note ?? '';
  note.onchange = () => api('rate', { id: e.id, score: score(e.id) ?? 0, note: note.value });
  m.append(row, note); c.append(m);
  if (breedFrom === e.id) c.classList.add('sel');
  return c;
}
function render() {
  const f = $('#filter').value, so = $('#sort').value;
  let es = data.entries.filter((e) => e.status === 'kept').filter((e) => { const s = score(e.id); return f === 'new' ? !s : f === 'liked' ? s > 0 : f === 'hidden' ? s < 0 : !(s < -1); });
  es.sort((a, b) => so === 'old' ? a.at - b.at : so === 'score' ? (score(b.id) ?? 0) - (score(a.id) ?? 0) || b.at - a.at : b.at - a.at);
  const g = $('#grid');
  g.replaceChildren(...es.slice(0, 200).map((e) => card(e)));
}
async function load() {
  data = await api('db');
  const st = data.status, kept = data.entries.filter((e) => e.status === 'kept').length;
  $('#stat').textContent = (st.state ?? 'no worker') + ' · ' + data.entries.length + ' tried, ' + kept + ' kept · batch ' + (st.batches ?? 0) + (st.at ? ' · ' + Math.round((Date.now() - st.at) / 1000) + ' s ago' : '');
  $('#reasons').textContent = Object.entries(data.counts ?? {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' ' + v).join(' · ');
  $('#pause').textContent = st.state === 'paused' ? 'resume' : 'pause';
  render();
}
$('#filter').onchange = render; $('#sort').onchange = render;
$('#pause').onclick = async () => { await api(data.status.state === 'paused' ? 'resume' : 'pause', {}); setTimeout(load, 300); };
load();
// new clips: the grid only redraws if there are any (so a playing clip isn't interrupted for nothing)
setInterval(async () => { const n = data.entries.length; const d = await api('db'); if (d.entries.length !== n || d.status.state !== data.status.state) { data = d; load(); } }, 20000);
</script>`;

const body = (req) => new Promise((ok) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => { try { ok(JSON.parse(s || '{}')); } catch { ok({}); } }); });
const json = (res, x) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); return; }
    if (url.pathname === '/api/db') {
      const db = read('db.json', { entries: {}, counts: {} });
      const entries = Object.values(db.entries).map(({ genome: _g, rest: _r, ...e }) => e);
      return json(res, { entries, counts: db.counts, ratings: ratings().ratings, status: read('status.json', {}) });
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
        write('ratings.json', rt);
      } else if (url.pathname === '/api/more' && b.id) { rt.requests.push({ type: 'more', id: b.id, at: Date.now() }); write('ratings.json', rt); }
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
