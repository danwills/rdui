// Pre-sorting the review page's unrated clips by Dan's ratings (2026-12-03: "a great many very similar clips"):
// - set aside: an unrated clip whose 5 nearest rated ones are all a no, and near enough: the distance tuned on his
//   own ratings (each rated one predicted from the others) so at most 3% of what it would set aside he'd liked
// - alike: unrated clips within the distance at which two of his rated ones nearly always (90%: his closest rated
//   pairs agree no better, near twins sometimes rated apart) got the same rating, grouped under the most
//   interesting, whose rating the rest then take
// - like: each unrated one's chance of a like, its 5 nearest rated ones' (nearer counting more), for sorting by
// - seen: an unrated clip too near one Dan has already seen (2026-12-04: "extremely repeaty", liked the first time
//   but not the tenth): near a 🔁 he gave (score -0.5, not a no: left out of the yes/no above), or, once he's given
//   5, near any he's rated a yes or 🔁, within the distance his 🔁s were from the nearest one rated before them
// - novel: each unrated one's distance to the nearest he's liked or 🔁'd (Dan: prime the most interesting and the
//   most unlike his likes)
// Distance: the texture prints (lab/fuzz/similar.ts) and the genes; the motion measures made it worse.
import { vec, geneGap } from './similar';

type Entry = { id: string; status?: string; interest?: number; genome: Parameters<typeof geneGap>[0] } & Record<string, unknown>;
type Rating = { score?: number; auto?: string; at?: number };
export interface Sorted { aside: Record<string, string[]>; groups: Record<string, string[]>; alike: Record<string, string>; like: Record<string, number>; th: { aside: number; alike: number; seen?: number }; at: number; by?: string; seen?: Record<string, string>; novel?: Record<string, number> }
/** lab/fuzz-ml.py's picture model: each unrated clip's chance of a like, its cut (losing 3% of likes) and its check. */
export interface Ml { like: Record<string, number>; cut: number; auc: number; caught: number; quarters: number[]; n: number }

const K = 5, WRONG = 0.03, AGREE = 0.9;
export const SEEN = -0.5;
const cls = (r?: Rating) => (!r?.score || r.auto || r.score === SEEN ? null : r.score > 0 ? 'yes' : 'no');

export function sortOut(entries: Entry[], extra: Record<string, Record<string, number>>, ratings: Record<string, Rating>, prints: Record<string, number[]>, interest: (e: Entry) => number, ml?: Ml): Sorted {
  // (each one's genes as words once: geneGap made them afresh for every pair, which took the most of a minute)
  const fam = (g: Entry['genome']) => (g.kin === 'hybrid' ? `${g.x?.a}+${g.x?.b}` : g.kin);
  const bag = (g: Entry['genome']) => new Set([...Object.values(g.tr).map((t) => t.op), ...g.mods.map((m) => m.op), ...(g.fl ? ['fluid'] : [])]);
  const items = entries.filter((e) => e.status === 'kept' && prints[e.id]).map((e) => ({ e, v: vec(e as never, extra[e.id], prints[e.id]).slice(0, prints[e.id].length), z: [] as number[], f: fam(e.genome), b: bag(e.genome) }));
  const out: Sorted = { aside: {}, groups: {}, alike: {}, like: {}, th: { aside: 0, alike: 0 }, at: Date.now() };
  if (items.length < 50) return out;
  const D = items[0].v.length, mu = new Array(D).fill(0), sd = new Array(D).fill(0);
  for (const it of items) it.v.forEach((x, i) => (mu[i] += x / items.length));
  for (const it of items) it.v.forEach((x, i) => (sd[i] += (x - mu[i]) ** 2 / items.length));
  for (const it of items) it.z = it.v.map((x, i) => (x - mu[i]) / (Math.sqrt(sd[i]) + 1e-9));
  const dist = (a: (typeof items)[number], b: (typeof items)[number]) => { let p = 0; for (let i = 0; i < D; i++) p += (a.z[i] - b.z[i]) ** 2; let c = 0; for (const w of a.b) if (b.b.has(w)) c++; return Math.sqrt(p / D) + 3 * (0.6 * (a.f === b.f ? 0 : 1) + 0.4 * (1 - c / Math.max(1, a.b.size + b.b.size - c))); };
  const rated = items.filter((it) => cls(ratings[it.e.id])), unrated = items.filter((it) => !ratings[it.e.id]?.score);
  if (rated.length < 30) return out;
  // (with the picture model, its chances and cut take the place of the neighbours', so they aren't worked out)
  const useMl = !!ml && ml.auc >= 0.75;
  const near = (it: (typeof items)[number]) => rated.filter((o) => o !== it).map((o) => ({ o, d: dist(it, o) })).sort((x, y) => x.d - y.d).slice(0, K);
  // set aside: the distance, from the rated predicted from each other
  const loo = useMl ? [] : rated.map((it) => { const nn = near(it); return { no: cls(ratings[it.e.id]) === 'no', d: nn[K - 1].d, allNo: nn.every((x) => cls(ratings[x.o.e.id]) === 'no') }; }).filter((r) => r.allNo).sort((a, b) => a.d - b.d);
  let bad = 0;
  for (const [i, r] of loo.entries()) { if (!r.no) bad++; if (i >= 19 && bad / (i + 1) <= WRONG) out.th.aside = r.d; }
  for (const it of useMl ? [] : unrated) {
    const nn = near(it);
    let w = 0, y = 0;
    for (const x of nn) { const k = 1 / (x.d + 0.05); w += k; if (cls(ratings[x.o.e.id]) === 'yes') y += k; }
    out.like[it.e.id] = +(y / w).toFixed(3);
    if (out.th.aside && nn[K - 1].d <= out.th.aside && nn.every((x) => cls(ratings[x.o.e.id]) === 'no')) out.aside[it.e.id] = nn.slice(0, 3).map((x) => x.o.e.id);
  }
  // (the picture model, where its cross-validated check is good: its chances, and its cut for setting aside)
  if (ml && useMl) {
    out.by = `picture model (AUC ${ml.auc}, ${ml.n} ratings)`;
    out.like = {};
    out.aside = {};
    for (const it of unrated) {
      const p = ml.like[it.e.id];
      if (p === undefined) continue;
      out.like[it.e.id] = p;
      if (p < ml.cut) out.aside[it.e.id] = [`${Math.round(100 * p)}% by the picture model`];
    }
  }
  // alike: the distance within which rated pairs agree
  const pairs: { d: number; same: boolean }[] = [];
  for (let i = 0; i < rated.length; i++) for (let j = i + 1; j < rated.length; j++) pairs.push({ d: dist(rated[i], rated[j]), same: cls(ratings[rated[i].e.id]) === cls(ratings[rated[j].e.id]) });
  pairs.sort((a, b) => a.d - b.d);
  let same = 0;
  for (const [i, p] of pairs.entries()) { if (p.same) same++; if (i >= 9 && same / (i + 1) >= AGREE) out.th.alike = p.d; else if (i >= 9) break; }
  // seen: near a 🔁, or once there are 5 of his own, near any yes or 🔁 within the distance they were seen at
  out.seen = {};
  const seenOf = (r?: Rating) => r?.score === SEEN, own = items.filter((it) => seenOf(ratings[it.e.id]) && !ratings[it.e.id].auto);
  const gaps = own.map((it) => { const t = ratings[it.e.id].at ?? Infinity; let d = Infinity; for (const o of items) { const r = ratings[o.e.id]; if (o !== it && r?.score && (r.score > 0 || seenOf(r)) && (r.at ?? 0) < t) d = Math.min(d, dist(it, o)); } return d; }).filter(Number.isFinite).sort((a, b) => a - b);
  const learnt = gaps.length >= 5;
  out.novel = {};
  const known = items.filter((it) => { const r = ratings[it.e.id]; return !r?.auto && (seenOf(r) || (r?.score ?? 0) > 0); });
  if (known.length) for (const it of unrated) out.novel[it.e.id] = +Math.min(...known.map((o) => dist(it, o))).toFixed(3);
  // (before 5 of his own: the alike distance, else the nearest twentieth of the unrated's)
  const nv = Object.values(out.novel).sort((a, b) => a - b);
  out.th.seen = learnt ? gaps[Math.floor(gaps.length / 2)] : out.th.alike || (nv[Math.floor(nv.length / 20)] ?? 0);
  const anchors = items.filter((it) => { const r = ratings[it.e.id]; return seenOf(r) || (learnt && r?.score && r.score > 0); });
  if (out.th.seen) for (const it of unrated) {
    if (out.aside[it.e.id]) continue;
    let best: string | null = null, bd = out.th.seen;
    for (const o of anchors) { const d = dist(it, o); if (d <= bd) { bd = d; best = o.e.id; } }
    if (best) out.seen[it.e.id] = best;
  }
  // grouped under the most interesting
  const left = unrated.filter((it) => !out.aside[it.e.id] && !out.seen?.[it.e.id]).sort((a, b) => interest(b.e) - interest(a.e));
  const taken = new Set<string>();
  if (out.th.alike) for (const rep of left) {
    if (taken.has(rep.e.id)) continue;
    const g = left.filter((o) => o !== rep && !taken.has(o.e.id) && dist(rep, o) <= out.th.alike).map((o) => o.e.id);
    if (!g.length) continue;
    taken.add(rep.e.id);
    for (const id of g) { taken.add(id); out.alike[id] = rep.e.id; }
    out.groups[rep.e.id] = g;
  }
  return out;
}
