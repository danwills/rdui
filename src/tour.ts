/**
 * The Tour (Dan: a tutorial/demo mode to help explain how to use it): a spotlight on one part of the app at a time with
 * a card saying what it's for, Back / Next / Done. Steps do things live as they open (Dan: actually do what it talks
 * about): it swaps to plain Gray-Scott (fast, and it grows from a stroke) for the tour, scribbles seed across the middle
 * of the field and erases through it, rolls the dice, shows each tab; at the end the rule that was running comes back.
 * Esc or ✕ ends it.
 */
import { el } from './ui';
import { BEST } from './gallery';

export interface TourHost {
  showTab(name: string): void;
  /** pick a tool, as its button would */
  setTool(id: string): void;
  /** paint the rule's seed along a line, its ends as shares of the field (0–1 across, 0–1 down); erase: right-drag's */
  demoStroke(x0: number, y0: number, x1: number, y1: number, erase?: boolean): void;
  setRunning(on: boolean): void;
  currentRule(): string;
  everything(): { id: string; label: string; group: string; description?: string }[];
  useRule(id: string): Promise<void>;
  /** the 🎲 button's roll */
  dice(): void;
  /** the dice rolled with these ticks (the rest as its menu has them) */
  diceWith(o: { rule?: boolean; colours?: boolean; palette?: boolean; params?: boolean; style?: 'keep' | 'soft' | 'clip' | 'either' }): void;
  /** everything as it is now (the field too), and the way back to it */
  keep(): Promise<() => Promise<void>>;
  /** the brush radius (a percent of the field's width): set if given, and returned */
  brush(pct?: number): number;
}

/** what a step does as it opens: later(ms, f) runs f after a while, unless the step's left first */
type Later = (ms: number, f: () => void) => void;

interface Step {
  /** what to light up: a function finding it (null: the card alone, in the middle) */
  at: () => Element | null | undefined;
  title: string;
  text: string;
  /** done as the step opens */
  go?: (h: TourHost, later: Later) => void;
  /** leave whatever rule's running (the dice's); other steps go back to plain Gray-Scott first */
  keepRule?: boolean;
}

const q = (sel: string) => document.querySelector(sel);
// a button by its text (the header's emoji buttons, the tabs)
const btn = (scope: string, text: string) => [...document.querySelectorAll<HTMLElement>(`${scope} button`)].find((b) => b.textContent?.trim() === text);
const tab = (name: string) => btn('nav.tabs', name);
const section = (name: string) => [...document.querySelectorAll<HTMLElement>('section')].find((s) => s.querySelector('h2')?.textContent === name);

// a scribble round the middle of the field, painted a segment at a time (as a hand would), then a right-drag erasing a
// band through it
const scribble = (h: TourHost, later: Later) => {
  // (Dan: smoother curves, wider, a larger brush)
  const n = 90, pt = (k: number) => {
    const t = (2 * Math.PI * k) / n;
    return [0.5 + 0.34 * Math.sin(2 * t), 0.5 + 0.28 * Math.sin(3 * t + 0.6)];
  };
  h.setTool('seed');
  h.setRunning(true);
  // (Dan: a nice big brush: 8% of the field's width (at 80% it covered most of it, each segment re-seeding it all, and it flickered))
  h.brush(8);
  for (let k = 0; k < n; k++) later(400 + k * 35, () => { const [a, b] = pt(k), [c, d] = pt(k + 1); h.demoStroke(a, b, c, d); });
  const t0 = 400 + n * 35 + 2500, m = 30;
  for (let k = 0; k < m; k++) later(t0 + k * 40, () => h.demoStroke(0.2 + (0.6 * k) / m, 0.62 - (0.34 * k) / m, 0.2 + (0.6 * (k + 1)) / m, 0.62 - (0.34 * (k + 1)) / m, true));
};

const STEPS: Step[] = [
  { at: () => null, title: 'Welcome to rdui',
    text: 'This is a reaction-diffusion field: every cell holds a few chemicals that react and spread to their neighbours, and patterns grow by themselves. For the tour I\'ve switched to plain Gray-Scott, a quick classic; what you had comes back at the end, just as it was. It takes about a minute, and Esc ends it at any time.' },
  { at: () => q('canvas'), title: 'Painting',
    text: 'With the Seed tool you paint the rule\'s chemistry straight in, and the pattern grows from your stroke. Watch: I\'ll scribble some in, then right-drag across it to erase a band. Then try it yourself on the field.',
    go: scribble },
  { at: () => btn('.header-btns', '🎲'), title: 'Roll the dice', keepRule: true,
    text: '🎲 jumps to a random rule with new colours (I\'m showing a couple of the best now), then I\'ll roll just the colours a few times. Double-click or long-press 🎲 to choose what it randomises: the rule, its parameters, the palette, colours. 🎨, beside it, fits custom colours to what\'s on screen. Next goes back to Gray-Scott.',
    go: (h, later) => {
      // (Dan: the tour's picks from the most interesting: the gallery's best, each in new colours)
      // (its colours rolled a few seconds after it's loaded: fitted to a field that's barely started, they left what
      // grew after black)
      const pick = () => { const ids = BEST.filter((id) => id !== h.currentRule()); void h.useRule(ids[Math.floor(Math.random() * ids.length)]).then(() => later(3000, () => h.diceWith({ rule: false, params: false, palette: false, colours: true }))); };
      later(300, pick);
      later(6000, pick);
      for (let k = 0; k < 4; k++) later(13000 + k * 1800, () => h.diceWith({ rule: false, params: false, palette: false, colours: true }));
    } },
  { at: () => q('.header-btns'), title: 'Always-there buttons',
    text: '🔍 finds any rule or scene by thumbnail (or press /). ▶/⏸ runs and pauses (Space). AFAP finds the most steps per frame your GPU keeps up with. ⟲ starts the rule over. ⛶ gives the field the whole screen. At the end, 🖼️ a gallery of patterns, 🧭 runs this tour, 📖 opens the guide.' },
  { at: () => tab('Rule'), title: 'Rule tab',
    text: 'Pick what runs: a family, a rule in it, and any of its scenes (set-ups with their own starting layout). Hundreds to choose from: spots, stripes, bubbles, cracks, lightning, fluids, sand…',
    go: (h) => h.showTab('Rule') },
  { at: () => section('Rule'), title: 'Live parameters',
    text: 'Under the menus are the rule\'s parameters. Drag one while it runs and the pattern changes as you watch; hover one for what it does. Long-press (or hold the middle button on) a slider for fine steps.' },
  { at: () => tab('View'), title: 'View tab',
    text: 'Which chemical is shown and how it\'s coloured: palettes, a second chemical as a tint, or the custom palette, which gives each its own colour so you can see several at once. V cycles the shown one.',
    go: (h) => h.showTab('View') },
  { at: () => tab('Sim'), title: 'Sim tab',
    text: 'Steps per frame (how fast it runs), the grid size (finer or coarser), reset and clear.',
    go: (h) => h.showTab('Simulation') },
  { at: () => tab('Tool'), title: 'Tool tab',
    text: 'The painting tools, each with a key: Seed 1, Erase 2, paint parameters 3, Wall 4, Capture and Stamp 5 and 6 to copy pieces around, Probe 7 to measure, Smooth 9, Push 0 to shove moving things. Brush size: [ ] or the mouse wheel over the field. ↶ ↷ here undo and redo (Ctrl+Z, Ctrl+Shift+Z) any change: a roll, a rule picked, a slider, a stroke.',
    go: (h) => h.showTab('Tool') },
  { at: () => tab('Rec'), title: 'Rec tab',
    text: 'Save the whole field to open later, save it as a scene, or record a video of the view, save an image of it (📷) or an image sequence (▤), with every reagent as its own image too (PNG greys, or EXR for compositing).',
    go: (h) => h.showTab('Record') },
  { at: () => q('.guide-link'), title: 'That\'s the tour',
    text: 'The guide (📖) has the rest: every tool, the keys, phones, and the window rules. 🧭 runs this again any time, and 🖼️ shows a gallery of patterns. When you press Done, what you had comes back, just as it was. Have fun growing things!',
    go: (h) => h.showTab('Rule') },
];

let ending: (() => void) | null = null;

export function startTour(host: TourHost) {
  ending?.();
  const spot = el('div', { class: 'tour-spot' });
  const title = el('h3', {}), text = el('p', {}), count = el('span', { class: 'tour-count' });
  const back = el('button', {}, 'Back'), next = el('button', { class: 'active' }, 'Next'), close = el('button', { class: 'tour-x', title: 'end the tour (Esc)' }, '✕');
  const card = el('div', { class: 'tour-card', role: 'dialog', 'aria-live': 'polite' }, close, title, text, el('div', { class: 'tour-nav' }, count, back, next));
  document.body.append(spot, card);
  let i = 0;
  // (each step's timed actions, cancelled as it's left)
  let timers: number[] = [];
  const later: Later = (ms, f) => { timers.push(window.setTimeout(() => { try { f(); } catch { /* the page moved on */ } }, ms)); };
  const stop = () => { timers.forEach(clearTimeout); timers = []; };
  // plain Gray-Scott for the tour; everything as it was (rule, field, settings) put back after (Dan: the pattern I
  // was on, not the rule started over)
  const GS = 'builtin:0';
  let restore: (() => Promise<void>) | null = null;
  const swap = host.keep().then((r) => { restore = r; return host.useRule(GS); }).catch(() => undefined);
  // (placed afresh every few frames: a tab shown or the window resized moves what's lit)
  const place = () => {
    const t = STEPS[i].at(), r = t?.getBoundingClientRect(), W = innerWidth, H = innerHeight, cw = Math.min(360, W - 24);
    card.style.width = `${cw}px`;
    if (!r || r.width === 0) {
      spot.style.display = 'none';
      card.style.left = `${(W - cw) / 2}px`; card.style.top = `${Math.max(12, (H - card.offsetHeight) / 2)}px`;
      return;
    }
    const pad = 6;
    spot.style.display = '';
    Object.assign(spot.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + 2 * pad}px`, height: `${r.height + 2 * pad}px` });
    // the card below what's lit if there's room, else above, else over its middle; kept on screen
    const ch = card.offsetHeight, below = r.bottom + pad + 10, above = r.top - pad - 10 - ch;
    // (over something filling most of the screen, the field: low down inside it, out of the way of what's shown)
    const top = r.height > 0.6 * H ? Math.min(H, r.bottom) - ch - 24 : below + ch < H ? below : above > 0 ? above : Math.max(12, Math.min(H - ch - 12, r.top + r.height / 2 - ch / 2));
    card.style.left = `${Math.max(12, Math.min(W - cw - 12, r.left + r.width / 2 - cw / 2))}px`;
    card.style.top = `${top}px`;
  };
  const show = (k: number) => {
    i = k;
    const st = STEPS[i];
    title.textContent = st.title; text.textContent = st.text; count.textContent = `${i + 1} / ${STEPS.length}`;
    back.disabled = i === 0; next.textContent = i === STEPS.length - 1 ? 'Done' : 'Next';
    stop();
    // (once the swap's loaded: painting before it lands would go into the old rule)
    // (and, but on the dice's step, back on plain Gray-Scott if the dice took it elsewhere)
    void swap.then(async () => {
      if (i !== k) return;
      if (!st.keepRule && host.currentRule() !== GS) await host.useRule(GS).catch(() => undefined);
      if (i !== k) return;
      try { st.go?.(host, later); } catch { /* a step that can't act here still explains */ }
    });
    requestAnimationFrame(place);
    next.focus();
  };
  const timer = setInterval(place, 250);
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); end(); }
    else if (e.key === 'ArrowRight') { e.stopPropagation(); next.click(); }
    else if (e.key === 'ArrowLeft' && i > 0) { e.stopPropagation(); show(i - 1); }
  };
  const end = () => {
    clearInterval(timer); removeEventListener('keydown', key, true); removeEventListener('resize', place);
    stop(); spot.remove(); card.remove(); ending = null;
    void swap.then(() => restore?.()).catch(() => undefined);
  };
  ending = end;
  back.onclick = () => i > 0 && show(i - 1);
  next.onclick = () => (i < STEPS.length - 1 ? show(i + 1) : end());
  close.onclick = end;
  addEventListener('keydown', key, true);
  addEventListener('resize', place);
  show(0);
}
