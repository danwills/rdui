/**
 * The dice's menu (Dan): a long-press or double-click on 🎲 asks what to randomise, ticked and unticked, and its big 🎲
 * rolls them. A plain tap on 🎲 rolls the same ticks again (new colours alone, as it always did, until they change).
 * Kept in this browser.
 */
import { el } from './ui';

export interface DiceOptions {
  /** a random rule or scene first: from the family showing, or from everything */
  rule: boolean;
  ruleScope: 'family' | 'all';
  /** each parameter nudged by up to `amount` of its slider's range, either way (not the timestep) */
  params: boolean;
  amount: number;
  /** a random palette from the list (custom among them) */
  palette: boolean;
  /** new custom colours and powers (switching to the custom palette, unless a palette is rolled too), in a style:
   * soft (OKLCH hues, powers from the field), clip (the fuzzer's clips: pure hues evenly round the wheel), either at
   * random, or whichever the View tab has */
  colours: boolean;
  style: 'keep' | 'soft' | 'clip' | 'either';
  /** the custom palette's exponent, contrast and saturation */
  grade: boolean;
  /** the field started over (when the rule stays) */
  restart: boolean;
}

const KEY = 'rdui-dice';
// (Dan: a rule ticked, from everything, by default)
export const DICE_DEFAULTS: DiceOptions = { rule: true, ruleScope: 'all', params: false, amount: 0.15, palette: false, colours: true, style: 'keep', grade: false, restart: false };

export function diceOptions(): DiceOptions {
  try {
    return { ...DICE_DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
  } catch {
    return { ...DICE_DEFAULTS };
  }
}
function save(o: DiceOptions) {
  try { localStorage.setItem(KEY, JSON.stringify(o)); } catch { /* no storage: just this time */ }
}

let dialog: HTMLDialogElement | null = null;

/** The menu; `roll` is called with the ticks when its big 🎲 is pressed (they're kept for a tap on 🎲 too). */
export function openDiceMenu(roll: (o: DiceOptions) => void) {
  dialog?.remove();
  const o = diceOptions();
  const tick = (key: 'rule' | 'params' | 'palette' | 'colours' | 'grade' | 'restart', label: string, hint: string, ...extra: HTMLElement[]) => {
    const box = el('input', { type: 'checkbox' }) as HTMLInputElement;
    box.checked = o[key];
    box.addEventListener('change', () => { o[key] = box.checked; save(o); });
    return el('div', { class: 'dice-opt' }, el('label', {}, box, el('span', {}, el('b', {}, label), el('small', {}, hint))), ...extra);
  };
  const scope = el('select', {}, el('option', { value: 'family' }, 'from this family'), el('option', { value: 'all' }, 'from everything')) as HTMLSelectElement;
  scope.value = o.ruleScope;
  scope.addEventListener('change', () => { o.ruleScope = scope.value as DiceOptions['ruleScope']; save(o); });
  const style = el('select', {}, el('option', { value: 'keep' }, 'in the View tab\'s style'), el('option', { value: 'soft' }, 'soft'),
    el('option', { value: 'clip' }, 'clip: the fuzzer\'s clips\' look'), el('option', { value: 'either' }, 'soft or clip, at random')) as HTMLSelectElement;
  style.value = o.style;
  style.addEventListener('change', () => { o.style = style.value as DiceOptions['style']; save(o); });
  const amount = el('input', { type: 'range', min: '0.02', max: '0.6', step: '0.01' }) as HTMLInputElement;
  const amountOut = el('output', {});
  const showAmount = () => (amountOut.textContent = `±${Math.round(o.amount * 100)}% of range`);
  amount.value = String(o.amount);
  showAmount();
  amount.addEventListener('input', () => { o.amount = Number(amount.value); showAmount(); save(o); });

  const go = el('button', { class: 'dice-go', title: 'roll the ticked ones (a tap on 🎲 rolls them again)' }, '🎲');
  dialog = el('dialog', { class: 'about dice' }, el('div', {},
    el('h2', {}, 'What to randomise?'),
    tick('rule', 'Rule or scene', 'pick one at random, then the rest', scope),
    tick('params', 'Parameters', 'nudge every parameter (not the timestep)', el('span', { class: 'dice-amount' }, amount, amountOut)),
    tick('palette', 'Colouring mode', 'a random palette: colour maps, HSV, custom…'),
    tick('colours', 'Custom colours', 'new colours and powers for the reagents', style),
    tick('grade', 'Custom grading', 'exponent, contrast and saturation'),
    tick('restart', 'Restart the field', 'start it over from its seed'),
    el('div', { class: 'dice-foot' }, go, el('p', { class: 'hint' }, 'A tap on 🎲 rolls the same ticks; a long-press or double-click brings this back.'),
      el('form', { method: 'dialog' }, el('button', {}, 'Close'))))) as HTMLDialogElement;
  go.addEventListener('click', () => {
    dialog!.close();
    roll({ ...o });
  });
  // a click on the backdrop closes it
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog!.close(); });
  dialog.addEventListener('close', () => { dialog?.remove(); dialog = null; });
  document.body.append(dialog);
  dialog.showModal();
  go.focus();
}
