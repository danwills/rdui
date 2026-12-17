/**
 * Gallery mode (Dan: shows interesting patterns for a few minutes each, and where it suits paints or unwalls them): the
 * best, a curated list of rules (also the Tour's dice picks), or all (Dan: play all patterns), every rule and scene
 * shuffled, a minute each; either each run for its time with a card saying what it is and how long's left, ⏮ ⏳ ⏭ ✕ (and ⛶ to
 * fill the screen). Some do things live as they go: seed scribbled in, a walled box seeded and then opened. Ended,
 * everything comes back as it was, field and all.
 */
import { el } from './ui';
import type { TourHost } from './tour';

export interface GalleryHost extends TourHost {
  tool(): string;
  toggleUI(mode?: 'whole' | 'fill' | 'split'): void;
  onTrouble(f: ((kind: 'blown' | 'flat') => void) | null): void;
  useSize(size: number): Promise<void>;
  /** walls feed (hold the rest values, soaking the pattern up) or sealed: set if given; what it was, returned */
  feedWalls(on?: boolean): boolean;
  /** painted parameters along a line (its ends as shares of the field; pct, the brush's radius), whatever the tool */
  paramStroke(x0: number, y0: number, x1: number, y1: number, pct: number, v: Record<string, number>): void;
  /** painted parameters set over the whole field (walls left alone) */
  fillWith(v: Record<string, number>): void;
  /** the Window tool, as a hand would, on a window at random: one dragged out new, moved, reshaped, sent off */
  windowDemo(op: 'new' | 'move' | 'shape' | 'off'): Promise<void>;
  /** custom colours (clip style) on only these reagents, plus those in dim, turned down by their factor */
  customLook(on: string[], dim: Record<string, number>): Promise<void>;
  steps(n: number): void;
  /** 🎨: new custom colours fitted to the field */
  fitColours(): void;
}

type Later = (ms: number, f: () => void) => void;
/** f run every animation frame (given the time), till the show's left */
type Frames = (f: (now: number) => void) => void;

interface Show {
  id: string;
  title: string;
  text: string;
  /** how long it shows, seconds */
  secs: number;
  /** its grid (a rule without one of its own runs at whatever the last left), and steps a frame */
  size?: number;
  steps?: number;
  /** done once it's loaded */
  go?: (h: GalleryHost, later: Later, frames: Frames) => void;
}

// a line painted a segment at a time, as a hand would (ends as shares of the field)
const line = (h: GalleryHost, later: Later, at: number, pts: [number, number][], erase = false, gap = 35) => {
  for (let k = 0; k + 1 < pts.length; k++) later(at + k * gap, () => h.demoStroke(pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1], erase));
  return at + pts.length * gap;
};
const curve = (n: number, f: (t: number) => [number, number]) => Array.from({ length: n + 1 }, (_, k) => f(k / n));

// a smooth curve wandering over most of the field, erased along with a big brush for the whole show, the pattern
// growing back in behind it (Dan: smoother, wider, larger, on the whole time; and erasing: seeding it flickered); the
// two frequencies' ratio irrational, so it never quite repeats; from 3 s in (Dan: sooner; 15 s was a long wait)
// (one short stroke every animation frame, where the clock puts the curve: on a 40 ms timer some frames got a stroke and
// some none, and the brush's soft rim, partly erased and regrowing between, flickered (Dan))
const wander = (h: GalleryHost, later: Later, frames: Frames, at0: number, pct: number) => {
  const at = (t: number): [number, number] => [0.5 + 0.36 * Math.sin(0.7 * t + 0.4), 0.5 + 0.32 * Math.sin(Math.SQRT2 * 0.7 * t)];
  later(at0, () => {
    // (the seed tool's right-drag: the chemistry erased, walls and painted parameters left alone)
    h.setTool('seed');
    h.brush(pct);
    const t0 = performance.now();
    let last = 0;
    frames((now) => {
      // (0.5 a second along the curve: the speed it had)
      const t = ((now - t0) / 1000) * 0.5;
      const [a, b] = at(last), [c, d] = at(t);
      h.demoStroke(a, b, c, d, true);
      last = t;
    });
  });
};
// (Dan: 20%)
// (Dan: grey on grey: more colourful, so 🎨's fitted custom colours, once there's pattern to fit to, and again later)
const colourful = (h: GalleryHost, later: Later, ...at: number[]) => at.forEach((ms) => later(ms, () => h.fitColours()));
const scribble = (h: GalleryHost, later: Later, frames: Frames) => { wander(h, later, frames, 3000, 20); colourful(h, later, 2500, 20000); };

// a box of wall, seeded inside; later a door opened in its side, and the pattern spills out
// (Dan: the spots kept out of the walls: sealed walls they grow right up against, feeding ones they cling to (fresh
// substrate, a halo round them); so a thin sealed wall in a band of high kill rate, k 0.075, that no spot survives in)
const box = (h: GalleryHost, later: Later, frames: Frames) => {
  const a = 0.32, b = 0.68, KILL = 0.075, BAND = 2.5;
  const sides = [[a, a], [b, a], [b, b], [a, b], [a, a]].flatMap((p, k, all) => (k ? curve(12, (s) => [all[k - 1][0] + s * (p[0] - all[k - 1][0]), all[k - 1][1] + s * (p[1] - all[k - 1][1])]) : [p as [number, number]])) as [number, number][];
  let door = false;
  // the band (painted parameters, unseen but for the spots keeping out), at once; once the door's open, not over it
  const band = (F: number) => {
    for (let k = 0; k + 1 < sides.length; k++) {
      const [x0, y0] = sides[k], [x1, y1] = sides[k + 1];
      if (door && Math.abs(x0 - b) < 1e-6 && Math.abs(x1 - b) < 1e-6 && Math.max(y0, y1) > 0.41 && Math.min(y0, y1) < 0.59) continue;
      h.paramStroke(x0, y0, x1, y1, BAND, { F, k: KILL });
    }
  };
  h.setTool('erase'); h.brush(1000);
  later(300, () => h.demoStroke(0.5, 0.5, 0.5, 0.5, true));
  later(700, () => band(0.0367));
  // (thin: 4% made a wall as thick as a road)
  let was = false;
  later(900, () => { h.setTool('wall'); h.brush(0.8); was = h.feedWalls(false); });
  const t = line(h, later, 1100, sides, false, 30);
  // (a thin ring of seed: a brush as wide as the box filled it with one solid blob, which died away)
  later(t + 300, () => { h.feedWalls(was); h.setTool('seed'); h.brush(2.3); });
  line(h, later, t + 500, curve(30, (s) => [0.5 + 0.1 * Math.cos(2 * Math.PI * s), 0.5 + 0.1 * Math.sin(2 * Math.PI * s)]));
  // the door, on the right-hand side, once it's filled the box (Dan: full in about 10 s; a minute was too long): the wall
  // and the band there both cleared (Erase's right-drag takes painted parameters back to their global values)
  later(15000, () => { h.setTool('unwall'); h.brush(4); });
  line(h, later, 15300, [[b, 0.45], [b, 0.5], [b, 0.55]], false, 300);
  later(16300, () => { h.setTool('erase'); h.brush(4.5); door = true; });
  line(h, later, 16500, [[b, 0.44], [b, 0.5], [b, 0.56]], true, 200);
  // (Dan: erased as the first one is, to make it more interesting; the wall and its band left standing)
  wander(h, later, frames, 22000, 8);
  colourful(h, later, 9000, 30000);
  // (Dan: F and k changed after a while): every 25 s from 35 s, the next of a few of the map's regimes, over the whole
  // field (F and k are painted per cell in plain Gray-Scott), the band painted back over it
  const REGIMES: [number, number][] = [[0.0545, 0.062], [0.029, 0.057], [0.03, 0.062], [0.0367, 0.0649]];
  REGIMES.forEach(([F, k], n) => later(35000 + n * 25000, () => { h.fillWith({ F, k }); band(F); }));
};

// (Dan: a minute for the fast ones; the slow growers (coral sparks, lightning, cracks, sand) keep their time)
const SHOWS: Show[] = [
  { id: 'builtin:0', title: 'Gray-Scott', secs: 60, go: scribble,
    text: 'The classic: two chemicals, one feeding, one eating it. Its spots divide until they fill the field; a brush wanders through erasing a trail, and the pattern grows back in behind it.' },
  { id: 'builtin:0', title: 'Gray-Scott in a box', secs: 140, go: box,
    text: 'A box of wall, seeded inside, with a band along it where the kill rate is too high for any spot to live: the pattern fills the box but keeps clear of its walls. Once it\'s full a door opens in its side and the pattern spills out; then a brush wanders through erasing, and every 25 s the feed and kill rates glide to new values: coral, maze, solitons, mitosis. Once it\'s full a door opens in its side, and the pattern spills out.' },
  // (Dan: it needs the room, at 256² the sparks wipe the coral out, and the steps: and a while to get going)
  { id: 'builtin:143', title: 'Coral sparks', secs: 420, size: 384, steps: 16,
    text: 'Patience: the sparks take ages to come. First a Gray-Scott coral grows while charge slowly builds up in the middles of its forks; when one is full a spark fires, ringing out ripples that bend the coral, and the charge it burns off breaks the coral into dots. Keep an eye out: once in a while a curly glider turns up here, a rare species!' },
  // (Dan: heaps better in random custom colours, fitted well: so fitted again once a bolt's there to fit to; it starts
  // dark, a while before the first tip sets off; fitted to the dark start, the bolts came up black) (and very grey, Dan:
  // its reagents' soft colours summed to grey; the dice's clip style instead, a pure hue each, evenly round the wheel)
  // (and so bright, Dan: only the bolt (light) at full, the cloud, its charge and the potential dimmed behind it, the rest
  // not drawn)
  { id: 'builtin:80', title: 'Lightning', secs: 180, go: (h, later) => { for (const ms of [20000, 45000]) later(ms, () => void h.customLook(['light'], { cloud: 0.3, charge: 0.3, V: 0.2 })); },
    text: 'Give it a moment: it starts dark. Lightning whose tips are Gray-Scott spots. Once a bolt has struck it fades, the cloud recharges, and a new tip sets off from a different place, so each bolt takes a different path.' },
  { id: 'builtin:63', title: 'Mud cracks: canyons', secs: 150,
    text: 'Mud cracks with weather that comes and goes: mud dries and cracks here while it rains there, rain wears the crack walls into canyons, and moist mud fills them back in.' },
  { id: 'builtin:114', title: 'Schrödinger\'s Smoke', secs: 60,
    text: 'A fluid held as a wavefunction: four leapfrogging vortex pairs-of-pairs, each in a puff of dye, the pairs passing through each other as they go, until they meet another and swap partners.' },
  { id: 'scene:nls-ring', title: 'Schrödinger ring track', secs: 60,
    text: 'Light in a nonlinear medium, guided by a ring-shaped channel: two solitons chase each other round and round, half a lap apart, without leaving the track.' },
  { id: 'builtin:113', title: 'Sand dunes', secs: 150,
    text: 'Wind-blown sand piling into dunes that keep deepening, with long-crested ripples running over them in gentle, broad gusts.' },
  { id: 'builtin:153', title: 'Kuramoto–Sivashinsky spirals', secs: 60,
    text: 'Found by the rule fuzzer: Kuramoto–Sivashinsky cells stirred by a fluid, riding slow spiral waves. Bubbly cells sprout behind each wave front and fade after it, so fronts of them keep sweeping over calm ground.' },
  { id: 'builtin:96', title: 'Flame waves: cauliflower', secs: 60,
    text: 'Flame fronts that wrinkle at every scale as they spread and spiral, their lumps rounded into cauliflower.' },
  // (Dan: on a little long; but could stay longer if it used the Window tool: so it does, every 12 s from 25 s)
  { id: 'builtin:158', title: 'Windows', secs: 150, go: (h, later) => {
    h.setTool('window');
    (['new', 'move', 'shape', 'new', 'move', 'shape', 'off', 'move', 'new', 'shape'] as const).forEach((op, n) => later(25000 + n * 12000, () => void h.windowDemo(op)));
  },
    text: 'Bubbles with bubbles inside, each window remembering its own shape: an ellipse, a rounded box and a square grow into their outlines and fill with sub-windows. Then the Window tool goes to work: new windows dragged out on the empty sea, windows moved (they crawl there), reshaped, and one sent off.' },
];

// the best's rules, once each (the Tour's dice pick among them)
export const BEST = [...new Set(SHOWS.map((x) => x.id))];
// all: every rule and scene, shuffled, each its menu name and family
const everything = (h: GalleryHost): Show[] => {
  // (some run their own steps a frame so fast they flicker: slowed for the show (Dan: CGL phase turbulence, wayyy flickery))
  const STEPS: Record<string, number> = { 'builtin:117': 5, 'builtin:116': 5 };
  const xs = h.everything().map((c) => ({ id: c.id, title: c.label, text: c.description || c.group, secs: 60, ...(STEPS[c.id] ? { steps: STEPS[c.id] } : {}) }));
  for (let k = xs.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [xs[k], xs[j]] = [xs[j], xs[k]]; }
  return xs;
};

let ending: (() => void) | null = null;
const hidden = () => !!document.querySelector('.ui-hidden');

export function startGallery(host: GalleryHost) {
  ending?.();
  const title = el('h3', {}), text = el('p', {}), left = el('span', { class: 'gallery-left' });
  const mk = (label: string, tip: string) => el('button', { title: tip }, label);
  const prev = mk('⏮', 'the one before'), pause = mk('⏳', 'hang on to this one for now (the clock stops; the show goes on after)'), next = mk('⏭', 'the next one'),
    fill = mk('⛶', 'the panel back (or the field filling the screen again)'), fold = mk('▾', 'hide all of this, just the pattern (Esc or Back brings it back)'), blurb = mk('ℹ', 'hide the description (just the title and buttons)'), which = mk('best', 'playing the best; press for all: every rule and scene, shuffled, a minute each'), close = mk('✕', 'end the gallery, back to what was running before (Esc)'), stay = mk('📌', 'end the gallery here, keeping this pattern to explore'),
    colours = mk('🎨', 'new colours, fitted to what\'s on screen');
  const card = el('div', { class: 'gallery-card', role: 'region', 'aria-live': 'polite' }, title, text, el('div', { class: 'tour-nav' }, left, which, prev, pause, next, colours, blurb, fold, fill, stay, close));
  document.body.append(card);
  // everything as it was (rule, field, settings) kept to put back after
  const kept = host.keep().catch(() => null);
  let list = SHOWS, i = 0, remaining = 0, paused = false, loading: Promise<unknown> = kept;
  let timers: number[] = [];
  const later: Later = (ms, f) => { timers.push(window.setTimeout(() => { try { f(); } catch { /* the page moved on */ } }, ms)); };
  let raf = 0, framer: ((now: number) => void) | null = null;
  const frames: Frames = (f) => {
    framer = f;
    const loop = (now: number) => { if (framer !== f) return; try { f(now); } catch { /* the page moved on */ } raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
  };
  const stop = () => { timers.forEach(clearTimeout); timers = []; framer = null; cancelAnimationFrame(raf); };
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const show = (k: number) => {
    i = ((k % list.length) + list.length) % list.length;
    const sh = list[i];
    stop();
    title.textContent = `${sh.title}`; text.textContent = sh.text; remaining = sh.secs;
    left.textContent = `${i + 1} / ${list.length} · loading…`;
    // (the same rule again, as with the box after plain Gray-Scott: started over, so it's a fresh field)
    // (after any load still going: skipped on while one loaded, the card moved on but the slower load landed last)
    // (in all, the pattern already running is the first, left as it is rather than started over (Dan))
    const here = sh === runningFirst;
    runningFirst = null;
    loading = loading.then(async () => {
      if (list[i] !== sh || here) return;
      await host.useRule(sh.id);
      if (sh.size && list[i] === sh) await host.useSize(sh.size);
      if (sh.steps && list[i] === sh) host.steps(sh.steps);
    }).catch(() => undefined).then(() => {
      if (list[i] !== sh) return;
      host.setRunning(true);
      try { sh.go?.(host, later, frames); } catch { /* still worth watching */ }
    });
  };
  const tick = setInterval(() => {
    void loading.then(() => {
      if (paused) { left.textContent = `${i + 1} / ${list.length} · holding`; return; }
      remaining -= 1;
      left.textContent = `${i + 1} / ${list.length} · ${fmt(Math.max(0, remaining))}`;
      if (remaining <= 0) advance();
    });
  }, 1000);
  const key = (e: KeyboardEvent) => {
    // (in fill mode Esc brings the panel back first, as it always does)
    // (and with the card hidden away, Esc brings it back, rather than ending)
    if (e.key === 'Escape' && card.classList.contains('gone')) { e.stopPropagation(); unhide(); }
    else if (e.key === 'Escape' && !hidden()) { e.stopPropagation(); end(); }
  };
  // (keepHere: ended on the pattern showing, the field and all left as they are, to explore further (Dan))
  const end = (keepHere = false) => {
    clearInterval(tick); stop(); removeEventListener('keydown', key, true); removeEventListener('popstate', onPop); card.remove(); ending = null;
    host.onTrouble(null);
    // (the panel back, if it's hidden: by stepping Back out of the fill view, which takes the link back to the rule
    // before; kept on the one showing when staying here)
    const link = location.hash;
    if (keepHere) {
      const fix = () => history.replaceState(history.state, '', link);
      addEventListener('popstate', fix, { once: true });
      setTimeout(() => removeEventListener('popstate', fix), 1500);
    }
    if (hidden()) host.toggleUI();
    if (!keepHere) void loading.then(() => kept).then((back) => back?.()).catch(() => undefined);
  };
  ending = end;
  prev.onclick = () => show(i - 1);
  next.onclick = () => advance();
  // (⏳, not ⏸: it holds on to this one, it doesn't stop the show (Dan)); lit while holding
  pause.onclick = () => {
    paused = !paused;
    pause.classList.toggle('on', paused);
    pause.title = paused ? 'holding on to this one: press to let the show carry on' : 'hang on to this one for now (the clock stops; the show goes on after)';
  };
  fill.onclick = () => host.toggleUI('fill');
  // best or all, remembered in this browser for next time (Dan)
  const MODE_KEY = 'rdui.galleryAll';
  // the next one; at the end of the best, on into all (Dan: put it in gallery mode and be fascinated on and on)
  const advance = () => {
    if (list === SHOWS && i === SHOWS.length - 1) { setMode(true, false); show(0); }
    else show(i + 1);
  };
  const setMode = (all: boolean, remember = true) => {
    list = all ? everything(host) : SHOWS;
    // (the mode it's in, not the one it switches to: Dan read 'all' as all already playing, with 11 in the list)
    which.textContent = all ? 'all' : 'best';
    which.title = all ? 'playing all: every rule and scene, shuffled, a minute each; press for just the best' : 'playing the best; press for all: every rule and scene, shuffled, a minute each';
    if (remember) try { localStorage.setItem(MODE_KEY, all ? '1' : '0'); } catch { /* storage blocked: not remembered */ }
  };
  which.onclick = () => { setMode(list === SHOWS); show(0); };
  try { if (localStorage.getItem(MODE_KEY) === '1') setMode(true); } catch { /* storage blocked: the best */ }
  // (all: started from the pattern running now, when it's one of them (Dan))
  let runningFirst: Show | null = null;
  if (list !== SHOWS) {
    const id = decodeURIComponent(/rule=([^&]*)/.exec(location.hash)?.[1] ?? '');
    const at = list.findIndex((x) => x.id === id);
    if (at > 0) list.unshift(...list.splice(at, 1));
    if (at >= 0) runningFirst = list[0];
  }
  // (Dan: the colour randomising button here too)
  colours.onclick = () => host.fitColours();
  // ▾: the card away altogether, just the pattern (Dan); Esc, or Back (a history entry for it, so a phone's back
  // button works), brings it back
  const unhide = () => { if (!card.classList.contains('gone')) return; card.classList.remove('gone'); if (history.state?.galleryHidden) history.back(); };
  const onPop = () => { card.classList.remove('gone'); };
  addEventListener('popstate', onPop);
  fold.onclick = () => { card.classList.add('gone'); history.pushState({ ...(history.state ?? {}), galleryHidden: true }, ''); };
  // ℹ: the description shown or not, remembered (Dan)
  const BLURB_KEY = 'rdui.galleryBlurb';
  const setBlurb = (on: boolean) => {
    card.classList.toggle('folded', !on);
    blurb.title = on ? 'hide the description (just the title and buttons)' : 'show the description';
    try { localStorage.setItem(BLURB_KEY, on ? '1' : '0'); } catch { /* not remembered */ }
  };
  blurb.onclick = () => setBlurb(card.classList.contains('folded'));
  try { if (localStorage.getItem(BLURB_KEY) === '0') setBlurb(false); } catch { /* shown */ }
  close.onclick = () => end();
  stay.onclick = () => end(true);
  addEventListener('keydown', key, true);
  // (Dan: full screen, the panel back with ⛶)
  if (!hidden()) host.toggleUI('fill');
  // (Dan: the died-out / blown-up question answered, so the show doesn't sit stuck: on to the next)
  host.onTrouble((kind) => { left.textContent = `${i + 1} / ${list.length} · ${kind === 'flat' ? 'died out' : 'blew up'}: next…`; later(2500, () => advance()); });
  show(0);
}
