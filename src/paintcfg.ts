/**
 * What the paint tools touch (Dan): per tool, ticks for the reagents or painted parameters it changes. Seed's are its
 * ●/○ (the Seed Values), the Params tool's its paint ●/○; Erase (and Seed's right-drag) and Smooth have their own.
 * Kept in this browser per rule or scene, with Reset back to the rule's own.
 */
import { el, button } from './ui';
import type { Settings } from './ui';
import type { RuleDef } from './rule';

/** The ticks kept for a rule: what's off (the seed's on and value too). */
interface Saved {
  seed?: Record<string, { on: boolean; value: number }>;
  paintSkip?: Record<string, boolean>;
  eraseSkip?: Record<string, boolean>;
  smoothSkip?: Record<string, boolean>;
  smoothParamSkip?: Record<string, boolean>;
}
const KEY = (id: string) => `rdui-paint:${id}`;

/** The Seed tool's default for a reagent: the rule's seed. */
export const seedDefault = (rule: RuleDef, i: number) => ({ on: rule.seed[i] !== null && rule.seed[i] !== undefined, value: rule.seed[i] ?? rule.rest[i] ?? 0 });

/** The rule's own ticks into `s`, then any kept for `id` over them (a rule or scene just loaded). */
export function loadPaintCfg(s: Settings, rule: RuleDef, id: string) {
  s.paintSkip = {};
  s.eraseSkip = {};
  s.smoothSkip = {};
  s.smoothParamSkip = {};
  s.seedPaint = {};
  rule.reagents.forEach((r, i) => (s.seedPaint[r] = seedDefault(rule, i)));
  let saved: Saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY(id)) ?? '{}'); } catch { /* none kept */ }
  for (const [r, v] of Object.entries(saved.seed ?? {})) if (rule.reagents.includes(r)) s.seedPaint[r] = v;
  const keep = (from: Record<string, boolean> | undefined, to: Record<string, boolean>, names: string[]) => {
    for (const [k, v] of Object.entries(from ?? {})) if (v && names.includes(k)) to[k] = true;
  };
  keep(saved.paintSkip, s.paintSkip, rule.paintable);
  keep(saved.eraseSkip, s.eraseSkip, rule.reagents);
  keep(saved.smoothSkip, s.smoothSkip, rule.reagents);
  keep(saved.smoothParamSkip, s.smoothParamSkip, rule.paintable);
}

/** Keep the current ticks for `id`. */
export function savePaintCfg(s: Settings, id: string) {
  const saved: Saved = { seed: s.seedPaint, paintSkip: s.paintSkip, eraseSkip: s.eraseSkip, smoothSkip: s.smoothSkip, smoothParamSkip: s.smoothParamSkip };
  try { localStorage.setItem(KEY(id), JSON.stringify(saved)); } catch { /* no storage: just this time */ }
}

/** Forget what was kept for `id`, back to the rule's own. */
export function resetPaintCfg(s: Settings, rule: RuleDef, id: string) {
  try { localStorage.removeItem(KEY(id)); } catch { /* fine */ }
  loadPaintCfg(s, rule, id);
}

let dialog: HTMLDialogElement | null = null;

/** The menu for the rule running (`id`); `changed` after every tick (the panel syncs). */
export function openPaintMenu(s: Settings, rule: RuleDef, id: string, changed: () => void) {
  dialog?.remove();
  const body = el('div', {});
  // (painted params that aren't wall distance fields: those the Wall tool draws)
  const params = rule.paintable.filter((n) => !rule.params.find((p) => p.name === n)?.distance);
  const tick = (label: string, on: () => boolean, set: (v: boolean) => void) => {
    const box = el('input', { type: 'checkbox' }) as HTMLInputElement;
    box.checked = on();
    box.addEventListener('change', () => { set(box.checked); savePaintCfg(s, id); changed(); });
    return el('label', { class: 'check' }, box, label);
  };
  const group = (title: string, hint: string, ticks: HTMLElement[]) =>
    ticks.length ? [el('h3', {}, title), el('p', { class: 'hint' }, hint), el('div', { class: 'checks' }, ...ticks)] : [];
  const fill = () => body.replaceChildren(
    ...group('Seed', 'reagents the Seed tool pulls to its Seed Values', rule.reagents.map((r, i) =>
      tick(r, () => s.seedPaint[r]?.on ?? false, (v) => { s.seedPaint[r] = { ...(s.seedPaint[r] ?? seedDefault(rule, i)), on: v }; }))),
    ...group('Erase', 'reagents the Erase tool (and Seed\'s right-drag) set back to rest; Erase\'s right-drag still erases everything', rule.reagents.map((r) =>
      tick(r, () => !s.eraseSkip[r], (v) => { s.eraseSkip[r] = !v; }))),
    ...group('Params', 'painted parameters the Params tool (and Fill all) paint', params.map((n) =>
      tick(n, () => !s.paintSkip[n], (v) => { s.paintSkip[n] = !v; }))),
    ...group('Smooth', 'reagents its drag blurs', rule.reagents.map((r) =>
      tick(r, () => !s.smoothSkip[r], (v) => { s.smoothSkip[r] = !v; }))),
    ...group('Smooth, right-drag', 'painted parameters it blurs (as well as smoothing walls)', params.map((n) =>
      tick(n, () => !s.smoothParamSkip[n], (v) => { s.smoothParamSkip[n] = !v; }))),
  );
  fill();
  const reset = button('Reset to the rule\'s own', () => { resetPaintCfg(s, rule, id); fill(); changed(); }, 'forget these ticks for this rule: back to what it paints by default');
  dialog = el('dialog', { class: 'about paintcfg' }, el('div', {},
    el('h2', {}, `What to paint: ${rule.name}`),
    body,
    el('p', { class: 'hint' }, 'Kept in this browser for this rule or scene.'),
    el('div', { class: 'buttons' }, reset, el('form', { method: 'dialog' }, el('button', {}, 'Close'))))) as HTMLDialogElement;
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog!.close(); });
  dialog.addEventListener('close', () => { dialog?.remove(); dialog = null; });
  document.body.append(dialog);
  dialog.showModal();
}
