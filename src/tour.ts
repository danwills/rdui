/**
 * The Tour (Dan: a tutorial/demo mode to help explain how to use it): a spotlight on one part of the app at a time with
 * a card saying what it's for, Back / Next / Done. Some steps do something live as they open (show a tab, pick the Seed
 * tool, paint a stroke onto the field), so it demonstrates as it goes. Esc or ✕ ends it.
 */
import { el } from './ui';

export interface TourHost {
  showTab(name: string): void;
  /** pick a tool, as its button would */
  setTool(id: string): void;
  /** paint the rule's seed along a line, its ends as shares of the field (0–1 across, 0–1 down) */
  demoStroke(x0: number, y0: number, x1: number, y1: number): void;
  setRunning(on: boolean): void;
}

interface Step {
  /** what to light up: a function finding it (null: the card alone, in the middle) */
  at: () => Element | null | undefined;
  title: string;
  text: string;
  /** done as the step opens */
  go?: (h: TourHost) => void;
}

const q = (sel: string) => document.querySelector(sel);
// a button by its text (the header's emoji buttons, the tabs)
const btn = (scope: string, text: string) => [...document.querySelectorAll<HTMLElement>(`${scope} button`)].find((b) => b.textContent?.trim() === text);
const tab = (name: string) => btn('nav.tabs', name);
const section = (name: string) => [...document.querySelectorAll<HTMLElement>('section')].find((s) => s.querySelector('h2')?.textContent === name);

const STEPS: Step[] = [
  { at: () => null, title: 'Welcome to rdui',
    text: 'This is a reaction-diffusion field: every cell holds a few chemicals that react and spread to their neighbours, and patterns grow by themselves. This tour shows the main parts in about a minute, doing things live as it goes. Esc ends it at any time.' },
  { at: () => q('canvas'), title: 'The field',
    text: 'The pattern is growing here on your GPU. With the Seed tool you paint the rule\'s chemistry straight in, and the pattern grows from your stroke. Watch, I\'ll paint one now; then try it yourself by dragging on the field (right-drag erases).',
    go: (h) => { h.setTool('seed'); h.setRunning(true); h.demoStroke(0.3, 0.3, 0.7, 0.3); } },
  { at: () => q('.header-btns'), title: 'Always-there buttons',
    text: '🔍 finds any rule or scene by thumbnail (or press /). 🎲 rolls new colours. 🎨 fits custom colours to the field. ↶ ↷ undo and redo. ▶/⏸ runs and pauses (Space). ⟲ starts the rule over. ⛶ gives the field the whole screen.' },
  { at: () => tab('Rule'), title: 'Rule tab',
    text: 'Pick what runs: a family, a rule in it, and any of its scenes (set-ups with their own starting layout). Hundreds to choose from: spots, stripes, bubbles, cracks, lightning, fluids, sand…',
    go: (h) => h.showTab('Rule') },
  { at: () => section('Rule'), title: 'Live parameters',
    text: 'Under the menus are the rule\'s parameters. Drag one while it runs and the pattern changes as you watch; hover one for what it does. Long-press (or hold the middle button on) a slider for fine steps.' },
  { at: () => tab('View'), title: 'View tab',
    text: 'Which chemical is shown and how it\'s coloured: palettes, a second chemical as a tint, or the custom palette, which gives each its own colour so you can see several at once. V cycles the shown one.',
    go: (h) => h.showTab('View') },
  { at: () => tab('Sim'), title: 'Sim tab',
    text: 'Steps per frame (how fast it runs), the grid size (finer or coarser), reset and clear. AFAP in the header finds the most your GPU can keep up with.',
    go: (h) => h.showTab('Simulation') },
  { at: () => tab('Tool'), title: 'Tool tab',
    text: 'The painting tools, each with a key: Seed 1, Erase 2, paint parameters 3, Wall 4, Capture and Stamp 5 and 6 to copy pieces around, Probe 7 to measure, Smooth 9, Push 0 to shove moving things. Brush size: [ ] or the mouse wheel over the field.',
    go: (h) => h.showTab('Tool') },
  { at: () => tab('Rec'), title: 'Rec tab',
    text: 'Save the whole field to open later, save it as a scene, or record a video of the view (EXR sequences too, for compositing).',
    go: (h) => h.showTab('Record') },
  { at: () => q('.guide-link'), title: 'That\'s the tour',
    text: 'The Guide has the rest: every tool, the keys, phones, and the window rules. The Tour button runs this again any time. Have fun growing things!',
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
    try { st.go?.(host); } catch { /* a step that can't act here still explains */ }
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
    spot.remove(); card.remove(); ending = null;
  };
  ending = end;
  back.onclick = () => i > 0 && show(i - 1);
  next.onclick = () => (i < STEPS.length - 1 ? show(i + 1) : end());
  close.onclick = end;
  addEventListener('keydown', key, true);
  addEventListener('resize', place);
  show(0);
}
