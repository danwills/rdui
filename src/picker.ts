/**
 * The rule picker (Dan: finding things that are there somewhere, when showing rdui to people): every rule, scene,
 * fuzzer find, Ready pattern and saved thing as a long scrollable list of thumbnails and names, by family, with a find
 * box on top. Typing narrows it at once (every word must match the name, family, its rule or the description; names
 * starting with it first); the arrows and Enter pick, Esc or Back closes. Opened from the rule section or with `/`.
 * Thumbnails are stills the lab renders ahead (lab/thumbs.mjs → public/thumbs/), one per choice id; anything without
 * one (my rules, saved scenes) gets a tile in its family's colour. Finding also looks through `more` (Dan's Ready
 * collection, 1551 presets, fetched at the first letter typed), which browsing leaves out: there it's one Collection… card.
 */
import { el, button, type RuleChoice } from './ui';

export interface PickerEnv {
  choices: () => RuleChoice[];
  current: string;
  /** A choice's description, if it has one (searched, and shown as the card's tooltip). */
  describe: (id: string) => string | undefined;
  select: (id: string) => void;
  /** Start with this typed in (the `/` key's character, say). */
  query?: string;
  /** When a choice came into rdui (unix seconds: lab/added.mjs), for sorting newest or oldest first. */
  added?: (id: string) => number;
  /** A thumbnail made in this browser (📷), over the bundled one. */
  localThumb?: (id: string) => string | undefined;
  /** Choices only finding shows (fetched once, at the first letter typed), each with its own thumbnail (or none). */
  more?: () => Promise<(RuleChoice & { thumb: string | null; extra?: string; sub?: string })[]>;
}

type Sort = 'usual' | 'newest' | 'oldest' | 'az';
const SORT_KEY = 'rdui-picker-sort';
// (Dan: the last several searches, newest first, kept for next time)
const RECENT_KEY = 'rdui-picker-recent', RECENT_MAX = 8;
function recentSearches(): string[] {
  try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
function rememberSearch(q: string) {
  q = q.trim();
  if (!q) return;
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([q, ...recentSearches().filter((x) => x !== q)].slice(0, RECENT_MAX))); } catch { /* no storage */ }
}
const THUMBS = `${import.meta.env.BASE_URL}thumbs/`;
/** A choice id as a file name: "builtin:12" → "builtin_12", "scene:gs-worms" → "scene_gs-worms". */
export const thumbName = (id: string) => `${id.replace(/[^\w.-]+/g, '_')}.webp`;

// accents and case folded, so "schrodinger" finds Schrödinger
// file names' words found too: "grayscott-historyWave_bouncy" also as "grayscott history wave bouncy"
const fold = (s: string) => {
  const f = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
  const split = f.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-/]+/g, ' ');
  return (split === f ? f : `${f} ${split}`).toLowerCase();
};
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;

export function openPicker(env: PickerEnv) {
  const all = env.choices();
  const byId = new Map(all.map((c) => [c.id, c]));
  interface Item { c: RuleChoice; order: number; parent: string; desc: string; name: string; hay: string; thumb?: string | null; when?: number }
  const when = (i: Item) => (i.when ??= env.added?.(i.c.id) ?? 0);
  const bySort = (a: Item, b: Item) => sort === 'newest' ? when(b) - when(a) || b.order - a.order
    : sort === 'oldest' ? when(a) - when(b) || a.order - b.order
    : a.c.label.localeCompare(b.c.label, undefined, { numeric: true, sensitivity: 'base' });
  const items: Item[] = all.map((c, order) => {
    const parent = c.rule ? byId.get(c.rule)?.label ?? '' : '';
    const desc = env.describe(c.id) ?? '';
    return { c, order, parent, desc, name: fold(c.label), hay: fold(`${c.label} ${c.group} ${parent} ${desc}`) };
  });
  // (finding only: fetched at the first letter typed)
  let more: Item[] = [], moreState: 'no' | 'loading' | 'in' = env.more ? 'no' : 'in';
  function loadMore() {
    if (moreState !== 'no') return;
    moreState = 'loading';
    env.more!().then((xs) => {
      more = xs.map((c, i) => ({ c, order: items.length + i, parent: c.sub ?? '', desc: '', thumb: c.thumb, name: fold(c.label), hay: fold(`${c.label} ${c.group} ${c.extra ?? ''}`) }));
      moreState = 'in';
      if (!closed && input.value.trim()) render();
    }, () => { moreState = 'in'; });
  }

  const input = el('input', { type: 'search', class: 'picker-find', placeholder: 'Find a rule or scene…', 'aria-label': 'find' }) as HTMLInputElement;
  const count = el('span', { class: 'hint' });
  // (Dan: newest first and so on; kept for next time)
  let sort: Sort = 'usual';
  try { sort = (localStorage.getItem(SORT_KEY) as Sort | null) ?? 'usual'; } catch { /* no storage */ }
  const sortSel = el('select', { class: 'picker-sort', title: 'the order: by family as the menus have it (when finding, best matches first), by when each came into rdui, or by name' },
    ...([['usual', 'by family'], ['newest', 'newest first'], ['oldest', 'oldest first'], ['az', 'A–Z']] as const).map(([v, t]) => el('option', { value: v }, t))) as HTMLSelectElement;
  sortSel.value = sort;
  sortSel.addEventListener('change', () => {
    sort = sortSel.value as Sort;
    try { localStorage.setItem(SORT_KEY, sort); } catch { /* no storage */ }
    render();
    input.focus();
  });
  const list = el('div', { class: 'picker-list' });
  // the recent searches, a tap away
  const recent = recentSearches();
  const recentRow = el('div', { class: 'picker-recent' }, ...(recent.length ? [el('span', { class: 'hint' }, 'recent:')] : []),
    ...recent.map((q) => button(q, () => { input.value = q; render(); input.focus(); }, `search for "${q}" again`, true)));
  const root = el('div', { class: 'picker' },
    el('div', { class: 'explore-bar' }, el('strong', {}, 'Rules'), input, sortSel, count, button('✕', () => close(), 'close without changing anything (Esc or Back too)')),
    ...(recent.length ? [recentRow] : []),
    list);
  document.body.append(root);
  history.pushState({ rduiPicker: true }, '');
  const onPop = () => close(true);
  window.addEventListener('popstate', onPop);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'Enter') { if (shown[hi]) pick(shown[hi].c.id); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!shown.length) return;
      // (down and up a row of the grid: as many cards as fit across)
      const across = Math.max(1, Math.round(list.clientWidth / (cards[0]?.offsetWidth || 160)));
      mark(Math.max(0, Math.min(shown.length - 1, hi + (e.key === 'ArrowDown' ? across : -across))));
      e.preventDefault();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && document.activeElement !== input) {
      mark(Math.max(0, Math.min(shown.length - 1, hi + (e.key === 'ArrowRight' ? 1 : -1))));
      e.preventDefault();
    } else return;
    e.stopPropagation();
  };
  window.addEventListener('keydown', onKey, true);

  let shown: Item[] = [], cards: HTMLElement[] = [], hi = 0;
  function card(it: Item, family = false) {
    const { c } = it;
    // (no still for it: a tile in its family's colour, with the name's first letters)
    const tile = el('div', { class: 'picker-thumb picker-tile', style: `--h: ${hue(c.group)}` }, c.label.split(/\s+/).map((w) => w.match(/[\p{L}\p{N}]/u)?.[0]).filter(Boolean).slice(0, 2).join('').toUpperCase());
    const src = env.localThumb?.(c.id) ?? (it.thumb === undefined ? THUMBS + thumbName(c.id) : it.thumb);
    const img = src ? el('img', { class: 'picker-thumb', loading: 'lazy', alt: '', src }) as HTMLImageElement : tile;
    img.addEventListener('error', () => img.replaceWith(tile), { once: true });
    const kind = c.rule ? (c.id.startsWith('saved:') ? 'saved scene' : 'scene') : '';
    const node = el('button', { class: `picker-card${c.id === env.current ? ' current' : ''}${c.rule ? ' scene' : ''}`, title: [c.label, it.parent && `scene of ${it.parent}`, it.desc].filter(Boolean).join('\n') },
      img, el('span', { class: 'picker-name' }, c.label.replace(/([_-])(?=\w)/g, '$1\u200b')), ...(kind || it.parent || family ? [el('span', { class: 'picker-sub' }, [kind, it.parent || (family ? c.group : '')].filter(Boolean).join(' · '))] : []));
    node.addEventListener('click', () => pick(c.id));
    return node;
  }

  function render() {
    const words = fold(input.value).split(/\s+/).filter(Boolean);
    const nodes: HTMLElement[] = [];
    if (!words.length && sort !== 'usual') {
      // everything in one long grid, each card saying its family
      shown = [...items].sort(bySort);
      nodes.push(el('div', { class: 'picker-grid' }, ...shown.map((i) => card(i, true))));
      count.textContent = `${items.length} in all`;
    } else if (!words.length) {
      // everything by family, each rule followed by its scenes, in the menus' order
      shown = [];
      const fams = [...new Set(items.map((i) => i.c.group))];
      for (const f of fams) {
        const inF = items.filter((i) => i.c.group === f);
        const rules = inF.filter((i) => !i.c.rule), scenes = inF.filter((i) => i.c.rule);
        const ordered = rules.flatMap((r) => [r, ...scenes.filter((s) => s.c.rule === r.c.id)]);
        // (scenes of a rule from elsewhere, at the end)
        ordered.push(...scenes.filter((s) => !ordered.includes(s)));
        shown.push(...ordered);
        nodes.push(el('h3', { class: 'picker-family' }, `${f} `, el('span', { class: 'hint' }, String(ordered.length))));
        nodes.push(el('div', { class: 'picker-grid' }, ...ordered.map((i) => card(i))));
      }
      count.textContent = `${items.length} in all`;
    } else {
      // every word somewhere; names that start with the first word, then names containing them all, then the rest
      const score = (i: Item) => (i.name.startsWith(words[0]) ? 0 : words.every((w) => i.name.includes(w)) ? 1 : 2);
      loadMore();
      const pool = [...items, ...more];
      // (at most 300 cards: a short word in 1880 names makes a long page)
      const found = pool.filter((i) => words.every((w) => i.hay.includes(w))).sort(sort === 'usual' ? (a, b) => score(a) - score(b) || a.order - b.order : bySort);
      shown = found.slice(0, 300);
      nodes.push(el('div', { class: 'picker-grid' }, ...shown.map((i) => card(i, sort !== 'usual'))));
      if (!shown.length && moreState !== 'loading') nodes.push(el('p', { class: 'hint' }, 'Nothing matches.'));
      count.textContent = `${found.length > shown.length ? `first ${shown.length} of ${found.length}` : found.length} of ${pool.length}${moreState === 'loading' ? ' (fetching the collection…)' : ''}`;
    }
    list.replaceChildren(...nodes);
    cards = [...list.querySelectorAll<HTMLElement>('.picker-card')];
    // the current one marked when browsing by family; otherwise the first (the best match, the newest...), from the top
    const browsing = !words.length && sort === 'usual';
    if (!browsing) list.scrollTop = 0;
    mark(browsing ? Math.max(0, shown.findIndex((i) => i.c.id === env.current)) : 0, browsing);
  }
  function mark(i: number, centre = false) {
    cards[hi]?.classList.remove('hi');
    hi = i;
    cards[hi]?.classList.add('hi');
    cards[hi]?.scrollIntoView({ block: centre ? 'center' : 'nearest' });
  }

  function pick(id: string) {
    close();
    if (id !== env.current) env.select(id);
  }
  let closed = false;
  function close(fromPop = false) {
    if (closed) return;
    closed = true;
    rememberSearch(input.value);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('popstate', onPop);
    root.remove();
    // (as the collection does: the entry left, unmarked, rather than going back, which could land after the choice)
    if (!fromPop && history.state?.rduiPicker) history.replaceState(null, '');
  }

  input.addEventListener('input', render);
  // (opened with nothing typed: the last search, selected, so typing replaces it)
  input.value = env.query ?? recent[0] ?? '';
  render();
  input.focus();
  if (!env.query) input.select();
}
