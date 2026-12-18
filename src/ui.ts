import { showAbout, SOURCE_URL } from './about';
import { startTour, type TourHost } from './tour';
import { startGallery } from './gallery';
import { PRESETS } from './presets';
import { F_RANGE, K_RANGE, LOUPE_ZOOM, drawMap, drawMarkers, mapFrame, onMapLoaded, openFKMap, openLoupe } from './fkmap';
import { MAX_REAGENTS, paramHint, type RuleDef, type ParamSpec } from './rule';
import type { CustomChannel } from './sim';
import { PALETTES, paletteCss } from './palettes';
import { ladder, onLadderClaim } from './ladder';
import { openColourPicker } from './colourpick';
import { solitonSizes } from './stamps';

export type Tool = 'seed' | 'erase' | 'params' | 'wall' | 'unwall' | 'smooth' | 'push' | 'window' | 'join' | 'capture' | 'stamp' | 'probe';

/** Fleck palettes' default hue shape and offset (Dan's picks), the offset per palette: HSV fleck (5), OKLCH fleck (6). */
export const HUE_DEFAULTS = { shape: 1.2, offset: 0.6, offsets: { 5: 0.39, 6: 0.6 } as Record<number, number> };
/** The fleck palettes' default intensity (Dan: HSV fleck at 1.37, so it reaches full brightness, at brightness 1). */
export const fleckGainFor = (palette: number) => (palette === 5 ? 1.37 : 1);
/** The custom palette's headroom above the field's peaks, unless a rule sets its own (Dan: 0.25 left things dim). */
export const HEADROOM = 0.12;
export const hueOffsetFor = (palette: number) => HUE_DEFAULTS.offsets[palette] ?? HUE_DEFAULTS.offset;

export interface Settings {
  tool: Tool;
  /** the brush's radius, a percent of the field's width (Dan: the same on screen whatever the grid) */
  brushPct: number;
  strength: number;
  /** Each tool's own last radius, strength, hardness and shape (the app swaps them over when the tool changes). */
  toolBrush: Record<string, Partial<Pick<Settings, 'brushPct' | 'strength' | 'hardness' | 'brushShape'>>>;
  hardness: number;
  /** Brush values for the rule's paintable params. */
  paint: Record<string, number>;
  /** Paintable params the Params tool (and Fill all) leave alone, so one can be painted on its own. */
  paintSkip: Record<string, boolean>;
  /** What the Seed tool paints, by reagent: on, it pulls the reagent to value; off, leaves it alone (from the rule's seed). */
  seedPaint: Record<string, { on: boolean; value: number }>;
  /** Reagents the Erase tool (and Seed's right-drag) leave alone; reagents and painted params Smooth leaves alone. */
  eraseSkip: Record<string, boolean>;
  smoothSkip: Record<string, boolean>;
  smoothParamSkip: Record<string, boolean>;
  /** What the F/k map and presets set: the brush values, or the background (unpainted cells). */
  fkTarget: 'brush' | 'background';
  running: boolean;
  stepsPerFrame: number;
  /** The most of the GPU's time the sim takes (0–1): above it, fewer steps run, leaving the rest for the desktop. */
  gpuShare: number;
  /** The frame rate AFAP aims for. */
  afapFps: number;
  /** AFAP run by itself for each new rule, scene or size (kept in this browser). */
  autoAfap: boolean;
  /** Whether loading a rule or scene sets steps/frame (untick to keep your own). */
  ruleSpeed: boolean;
  /** a rule or Collection preset opens at its own grid size (else the field keeps the size it has) */
  ruleSize: boolean;
  /** The Rule menu lists each family's rules (and each rule's scenes) newest first; unticked, oldest first, as it was. */
  menuNewest: boolean;
  /** In rules with a paintable potential V, the Wall tool paints reflecting walls of high V instead. */
  wallsReflect: boolean;
  /** In rules with a paintable damping gamma, the Wall tool paints absorbing walls instead (reflect wins if both). */
  wallsAbsorb: boolean;
  /** In rules with traps (trap_d), the Wall tool draws traps instead. */
  wallsTrap: boolean;
  /** Ordinary walls: feeding (hold the rest values, which diffuse out) rather than sealed. */
  wallsFeed: boolean;
  /** Draw walls over the field (they still work when hidden). */
  showWalls: boolean;
  showParamMix: boolean;
  /** Show the stats line (fps, steps/s, size, rule, hovered values) over the sim's top left. */
  showStats: boolean;
  /** Custom palette: how many seconds new colours take to blend in (0 = at once). */
  colourBlend: number;
  /** Custom palette: randomise by itself every wanderEvery seconds. */
  customWander: boolean;
  /** Custom palette: 🎲 picks colours as they'll show, undoing the exponent's push towards primaries. */
  customTrueColours: boolean;
  /** Brightness set by itself for each new rule or scene, from how bright the field shows (main.ts autoBright). */
  autoBright: boolean;
  /** Custom palette: how 🎲 colours. soft: OKLCH hues, powers from the field; clip: as the fuzzer's clips (pure hues evenly round the wheel, power 1, exponent 0.85, no headroom). */
  customStyle: 'soft' | 'clip';
  wanderEvery: number;
  /** How the painting tools draw: freehand, a straight line (press → release), or a circle (centre → radius). */
  brushShape: 'free' | 'line' | 'circle';
  gridSize: number;
  /** Fraction of full resolution the sim runs at (1, ½, ¼, ⅛). */
  resScale: number;
  /** Feature size relative to the rule's own (grid spacing = 1/featureSize); above 1, stencil rules take (featureSize)² shorter steps per step. */
  featureSize: number;
  viewMode: 'reagent' | 'params' | 'outlines';
  /** Displayed reagent index and its range. */
  reagent: number;
  low: number;
  high: number;
  /** Reagent index tinting the display (hidden reagents), or -1. */
  tint: number;
  tintLow: number;
  tintHigh: number;
  tintStrength: number;
  palette: number;
  /** Fleck palettes: hue contrast and shift. */
  hueShape: number;
  hueOffset: number;
  /** Fleck palettes: the range a, b and c are mapped through before becoming colour. */
  fleckLow: number;
  fleckHigh: number;
  fleckGain: number;
  customContrast: number;
  customSaturation: number;
  /** Every palette's colour times this (1 = as is). */
  brightness: number;
  customGamma: number;
  /** Custom palette: room left above each fitted channel's 99th percentile, as a share of its range (peaks show below full, so overlaps don't burn out). */
  customHeadroom: number;
  /** Custom palette: how ranges follow the field (Auto, settling): 1 as it is, 2 with memory, 3 with memory and the rule's floors. */
  customFit: number;
  /** Custom palette: seconds a fitted range takes to shrink back after the field's extremes have passed (it widens at once); 0 follows the field as it is. */
  customMemory: number;
  /** Custom palette (7): per reagent, fitted, powered, coloured and summed. */
  custom: CustomChannel[];
  stampId: string | null;
  stampRot: number;
  stampFlip: boolean;
  placeParams: boolean;
  placeChem: boolean;
  /** List stamps captured in other rules (other reagents) too. */
  showAllStamps: boolean;
  /** The Stamp tool's soliton maker (stamps.ts makeSoliton), on rules the starter solitons fit: size (lightest 0),
   * speed (k, radians of phase per cell), phase (in π) and heading (degrees, anticlockwise from east). */
  solitonMaker: boolean;
  solSize: number;
  solSpeed: number;
  solPhase: number;
  solHeading: number;
  /** what it makes (Dan): one soliton, a breather (a second soliton of another size on the same spot, `solBreathe` of
   * its amplitude: the two beat, so its shape swells and shrinks), or a pair (stamps.ts makeSolitonPair) */
  solKind: 'single' | 'breather' | 'pair';
  solBreathe: number;
  solBreatheWith: number;
  solGap: number;
  solPairPhase: number;
  solMotion: 'still' | 'together' | 'headon' | 'spiral';
  /** The Shape tool: the picked window's remembered shape (its template's half-size in cells, aspect, angle in degrees
   * clockwise from east, and squareness: the superellipse's power, 1 a diamond, 2 an ellipse, higher a squarer box) */
  winSize: number;
  winAspect: number;
  winAngle: number;
  winSquare: number;
}

export interface Actions {
  fillParams(): void;
  /** What each paint tool touches: the menu (paintcfg.ts), and keeping the ticks after a change made in the panel. */
  configurePaint(): void;
  savePaint(): void;
  /** The Shape tool's sliders moved: the picked window's memory rewritten to them. */
  shapeWindow(): void;
  /** The Window tool's ×: the picked window deleted. */
  deleteWindow(): void;
  reset(): void;
  /** Reload the current rule or scene from scratch, as if picked from the menu. */
  restart(): void;
  clearChemistry(): void;
  clearAll(): void;
  resize(size: number): void;
  stepOnce(): void;
  saveField(): void;
  saveScene(): void;
  deleteSavedScene(): void;
  loadField(): void;
  selectRule(id: string): void;
  importRule(): void;
  saveRule(): void;
  deleteRule(): void;
  exportRule(): void;
  explore(): void;
  /** Dan's Ready collection: a tree of presets to browse and blend. */
  collection(): void;
  /** Every rule and scene as thumbnails, with a find box (picker.ts). */
  browse(query?: string): void;
  /** Undo and redo (main.ts): the rule, its parameters and the view as they were before a change. */
  undo(): void;
  redo(): void;
  canUndo(): [boolean, boolean];
  /** Low and high (and the tint's) fitted to the shown reagent's spread in the field. */
  fitView(): void;
  /** 🎨: fit every custom channel's range, then new colours. */
  customColours(): void;
  /** 🎲: roll what the dice's menu has ticked (new colours alone till it's changed); `menu`: ask first (dice.ts). */
  dice(menu?: boolean): void;
  /** The view now as the picker's thumbnail for the running rule or scene. */
  thumbnail(): void;
  /** The brightness slider moved by hand: auto-brightness leaves this rule alone. */
  brightnessChanged(): void;
  autoBrightChanged(): void;
  setGlobal(name: string, value: number): void;
  togglePaintable(name: string): void;
  /** Set the rule's base values for paintable params and retune every cell still holding the old ones. */
  setBackground(values: Record<string, number>): void;
  /** Hide/show the panel (the sim alone, centred, fullscreen). */
  toggleUI(mode?: 'whole' | 'fill' | 'split'): void;
  /** the Tour's live demo: the rule's seed painted along a line (its ends as shares of the field) */
  demoStroke(x0: number, y0: number, x1: number, y1: number, erase?: boolean): void;
  /** the Tour's rule swap: what's running, and a rule run till it's loaded */
  currentRule(): string;
  /** steps a frame set, and an Auto AFAP waiting to time this rule called off (it would set its own) */
  holdSteps(n: number): void;
  windowDemo(op: 'new' | 'move' | 'shape' | 'off'): Promise<void>;
  customLook(on: string[], dim: Record<string, number>): Promise<void>;
  paramStroke(x0: number, y0: number, x1: number, y1: number, pct: number, v: Record<string, number>): void;
  fillWith(v: Record<string, number>): void;
  /** a tool picked, its own brush brought back at once */
  useTool(id: string): void;
  /** the Gallery's: told instead of the note when the field blows up or dies out (null: the note again) */
  onTrouble(f: ((kind: 'blown' | 'flat') => void) | null): void;
  /** the grid resized (the rule kept), till it's done */
  useSize(size: number): Promise<void>;
  /** every rule and scene there is, for the Gallery's all */
  everything(): (RuleChoice & { description?: string })[];
  useRule(id: string): Promise<void>;
  /** everything as it is now (the field too), and the way back to it */
  keep(): Promise<() => Promise<void>>;
  /** the dice rolled with these ticks (the rest as the menu has them) */
  diceWith(o: Partial<import('./dice').DiceOptions>): void;
  /** As fast as possible: time a step on the GPU and set steps/frame to what keeps about s.afapFps; resolves to the steps set. */
  afap(): Promise<number>;
  /** busy timing, done (what it measured still holds), or none */
  afapStatus(): 'busy' | 'done' | 'none';
  /** Apply s.featureSize to the running sim. */
  setFeatureSize(): void;
  /** Fleck palettes: set the fleck range from the field's values. */
  fitFleckRange(): void;
  /** Custom palette: fit each reagent's low and high to the field. */
  fitCustom(only?: number): void;
  /** Custom palette: new colours and powers that work together. */
  randomiseCustom(): void;
  /** Custom palette: 🎲's style changed (the grading put back to the rule's for soft, and new colours). */
  customStyleChanged(): void;
}

/** The GitHub mark, linking to the source (Dan: a way from the app to the repo, to fork it). */
function sourceLink(): HTMLElement {
  const a = el('a', { class: 'source-link', href: SOURCE_URL, target: '_blank', rel: 'noopener', title: 'source code on GitHub (GPL-3.0): fork it, post ideas' });
  a.innerHTML = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';
  a.setAttribute('aria-label', 'source code on GitHub');
  return a;
}

/** What the panel needs to know about the current rule. */
export interface RuleContext {
  rule(): RuleDef;
  globals(): Record<string, number>;
  choices(): RuleChoice[];
  /** Whether the current rule is one of "My rules". */
  isUserRule(): boolean;
  currentId(): string;
  warnings(): string[];
  note(): string;
  /** Whether feature sizes above 1 are stable for the current rule. */
  bigFeatures(): boolean;
}

/** A Rules menu entry: a rule, or (with `rule`, the id of the rule it runs) a scene; group = its family. */
export interface RuleChoice { id: string; label: string; group: string; rule?: string; sub?: string }

export const TOOLS: { id: Tool; label: string; key: string; hint: string }[] = [
  // (in Dan's order: painting, then moving things, then walls, then copying and measuring)
  { id: 'seed', label: 'Seed', key: '1', hint: 'inject the rule\'s seed chemistry · right-drag erases' },
  { id: 'erase', label: 'Erase', key: '2', hint: 'reset reagents to their rest values · right-drag erases everything: painted parameters too (dots, tracks, painted walls) back to their global values' },
  { id: 'params', label: 'Params', key: '3', hint: 'paint the paintable parameters · right-click samples' },
  { id: 'push', label: 'Push', key: '0', hint: 'drag across a bubble to send it that way (its momentum set to its content × the rule\'s speed); in a fluid, drag to shove the fluid itself that way (Schrödinger\'s Smoke too, shedding vortices off the brush\'s sides; the line shape launches one vortex pair as wide as the brush instead); on sand, drag to bulldoze it along, piling up ahead · right-drag brakes it · strength up to 1: how far each dab goes; above 1 (up to 10): that many times the speed; negative: the other way · rules with momentum, fluids and sand only' },
  { id: 'smooth', label: 'Smooth', key: '9', hint: 'blur the pattern, rounding off walls and blurring painted params too · right-drag does just walls and painted params · walls thinner than about a sixth of the brush go · strength 0.5 is one full pass a dab, up to 8 at 1' },
  { id: 'window', label: 'Window', key: 'm', hint: 'press on a window to pick it: its remembered shape shows as an outline where it\'s going. Drag it to move it (it crawls there); drag the round handle at the end of its long side to stretch and turn it, the one on its side to widen it (either with Shift: scale it whole, its aspect kept), the square one at its corner to round or square it; or use the sliders below; its × sends it off. Press on empty sea and drag out to make a new window: the drag its size and angle, the sliders its aspect and squareness (rules with windows only)' },
  { id: 'join', label: 'Join', key: 'j', hint: 'press on a window and drag to another: the wall between them is bridged and they become one window, remembering one shape that holds them both (rules with windows only)' },
  { id: 'wall', label: 'Wall', key: '4', hint: 'no-flux barrier · right-drag removes' },
  { id: 'unwall', label: 'Unwall', key: '8', hint: 'remove walls (e.g. open a door)' },
  { id: 'capture', label: 'Capture', key: '5', hint: 'drag a rectangle to capture it as a stamp' },
  { id: 'stamp', label: 'Stamp', key: '6', hint: 'click to place the selected stamp · Q/E rotate · X mirror' },
  { id: 'probe', label: 'Probe', key: '7', hint: 'drag a rectangle to measure it · right-click a probe removes it' },
];

/** A touch screen with no mouse: a phone or tablet. */
export const onPhone = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;

export function defaultSettings(): Settings {
  return {
    tool: 'seed',
    brushPct: 5,
    strength: 1,
    toolBrush: {},
    hardness: 0.6,
    paint: {},
    fkTarget: 'background',
    paintSkip: {},
    seedPaint: {},
    eraseSkip: {},
    smoothSkip: {},
    smoothParamSkip: {},
    running: true,
    stepsPerFrame: 10,
    gpuShare: onPhone() ? 1 : 0.75, // (a phone's GPU is the sim's: held back it's slow)
    // (Dan: 30 fps and Auto AFAP on, the better start)
    afapFps: 30,
    autoAfap: true,
    ruleSpeed: true,
    ruleSize: true,
    menuNewest: true,
    wallsReflect: true,
    wallsAbsorb: false,
    wallsTrap: false,
    wallsFeed: false,
    showWalls: true,
    showParamMix: true,
    showStats: false,
    colourBlend: 0.5, // (Dan: quick, so it's clear what a new rule or roll changed; it was 7)
    customWander: false,
    customTrueColours: false,
    autoBright: true,
    customStyle: 'soft',
    wanderEvery: 30,
    brushShape: 'free',
    gridSize: 512,
    resScale: 1,
    featureSize: 1,
    viewMode: 'reagent',
    reagent: 1,
    low: 0,
    high: 0.4,
    tint: -1,
    tintLow: 0,
    tintHigh: 1,
    tintStrength: 0.8,
    palette: 7,
    hueShape: HUE_DEFAULTS.shape,
    hueOffset: HUE_DEFAULTS.offset,
    fleckLow: 0,
    fleckHigh: 1,
    fleckGain: 1,
    customContrast: 1.2,
    customSaturation: 1,
    brightness: 1,
    customGamma: 2,
    customHeadroom: HEADROOM,
    customFit: 3,
    customMemory: 20,
    custom: [],
    stampId: null,
    stampRot: 0,
    stampFlip: false,
    solitonMaker: false,
    solSize: 4,
    solSpeed: 0.15,
    solPhase: 0,
    winSize: 50,
    winAspect: 1,
    winAngle: 0,
    winSquare: 2,
    solHeading: 0,
    solKind: 'single',
    solBreathe: 1,
    solBreatheWith: 0,
    solGap: 24,
    solPairPhase: 0,
    solMotion: 'together',
    placeParams: false, // stamps place chemistry only unless asked: no hidden painting
    placeChem: true,
    showAllStamps: false,
  };
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...children);
  return e;
}

export function section(title: string, ...children: Node[]) {
  return el('section', {}, el('h2', {}, title), ...children);
}

const SMALL_WORDS = new Set(['a', 'an', 'the', 'of', 'to', 'by', 'in', 'on', 'and', 'or', 'as', 'at', 'for', 'per', 'vs']);
/**
 * Labels in Title Case: each word capitalised, except small ones mid-label, units in brackets ("(s)")
 * and names with underscores or capitals inside (parameter and reagent names keep their own case).
 */
export function titleCase(s: string) {
  return s.replace(/[A-Za-z][\w']*/g, (w: string, at: number) =>
    (at > 0 && SMALL_WORDS.has(w)) || s[at - 1] === '(' || /[A-Z0-9_]/.test(w.slice(1)) ? w : w[0].toUpperCase() + w.slice(1));
}

const MENU_SMALL = new Set([...SMALL_WORDS, 'with', 'into', 'from', 'over', 'than', 'via']);
/**
 * A rule's or scene's name as the menus show it (Dan: in Title Case): each word capitalised, also first thing in
 * brackets or after a colon, but not small words after the first, single letters (reagents: a → b → c; "a" as a word
 * is, first), words with capitals or digits in already (uSkate, BZ, FHN) or after a digit (256px).
 */
export function menuTitle(s: string) {
  return s.replace(/\p{L}[\p{L}\p{N}_']*/gu, (w: string, at: number) => {
    const first = at === 0 || /[(:]\s*$/.test(s.slice(Math.max(0, at - 2), at));
    if (w.length === 1) return first && w === 'a' && /^ \p{L}/u.test(s.slice(at + 1)) ? 'A' : w;
    if (/[\p{Lu}\p{N}_]/u.test(w.slice(1)) || /\p{N}/u.test(s[at - 1] ?? '') || (!first && MENU_SMALL.has(w))) return w;
    return w[0].toUpperCase() + w.slice(1);
  });
}

/** A button; its label in Title Case unless `raw` (names: parameters, presets). */
export function button(label: string, onClick: () => void, title = '', raw = false) {
  const b = el('button', { title }, raw ? label : titleCase(label));
  b.addEventListener('click', onClick);
  return b;
}

/** Compact number formatting for parameter values of any magnitude. */
export function fmt(v: number) {
  if (v === undefined || !Number.isFinite(v)) return String(v);
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1000 || a < 0.001) return v.toExponential(2);
  return Number(v.toPrecision(4)).toString();
}

/**
 * A labelled range slider plus an editable number. `range` can grow when a
 * typed value falls outside it.
 */
/** Says in a row's tooltip that a middle click puts its default back. */
const resetTip = (row: HTMLElement) => (row.title = row.title ? `${row.title} · double-tap or middle-click: default` : 'double-tap or middle-click: default');

/** Middle-click puts a row's value back to its default, for rows without a value ladder (which does this itself). */
function middleReset(row: HTMLElement, reset: () => void) {
  resetTip(row);
  const stop = (e: MouseEvent) => { if (e.button === 1) e.preventDefault(); };
  row.addEventListener('mousedown', stop);
  row.addEventListener('mouseup', stop);
  row.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    reset();
  });
}

function valueRow(label: string, get: () => number, set: (v: number) => void, range: [number, number], extra?: Node, title = label, def?: () => number) {
  const input = el('input', { type: 'range', step: 'any' });
  const num = el('input', { type: 'text', class: 'num', inputmode: 'decimal' });
  const lo = () => Math.min(range[0], get());
  const hi = () => Math.max(range[1], get());
  const refresh = () => {
    input.min = String(lo());
    input.max = String(hi());
    input.value = String(get());
    if (document.activeElement !== num) num.value = fmt(get());
  };
  input.addEventListener('input', () => {
    set(Number(input.value));
    num.value = fmt(get());
  });
  num.addEventListener('change', () => {
    const v = Number(num.value);
    if (Number.isFinite(v)) set(v);
    refresh();
  });
  num.addEventListener('keydown', (e) => e.stopPropagation());
  refresh();
  const row = el('label', { class: 'row param', title }, el('span', {}, label), input, num);
  if (extra) row.append(extra);
  ladder(row, { get, set: (v) => { set(v); refresh(); }, range, reset: def && (() => { set(def()); refresh(); }) });
  if (def) resetTip(row);
  return { row, refresh };
}

/** Builds the side panel. Returns `sync()` to refresh widgets and `rebuildRule()` after a rule change. */
/**
 * Sliders don't change by accident (Dan: scrolling past them kept ruining runs). A touch on a
 * slider changes nothing until it's clearly meant: a sideways drag, or a tap (lifted within a few
 * pixels of where it landed: the value where it was tapped). A swipe up or down (the panel
 * scrolling) or a gesture the browser takes over puts the value back. The mouse works as usual,
 * and the wheel never changes a number field. For every slider on the page.
 */
let guarded = false;
export function guardSliders() {
  if (guarded) return;
  guarded = true;
  let touch: { el: HTMLInputElement; value: string; x: number; y: number; ok: boolean; far: boolean; wanted?: string } | null = null;
  onLadderClaim(() => (touch = null)); // the value ladder has the gesture: not a tap, nothing to undo
  const isRange = (t: EventTarget | null): t is HTMLInputElement => t instanceof HTMLInputElement && t.type === 'range';
  const undo = () => {
    if (touch && !touch.ok && touch.el.value !== touch.value) touch.el.value = touch.value;
    touch = null;
  };
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || !isRange(e.target)) return;
    touch = { el: e.target, value: e.target.value, x: e.clientX, y: e.clientY, ok: false, far: false };
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (!touch || touch.ok) return;
    const dx = Math.abs(e.clientX - touch.x), dy = Math.abs(e.clientY - touch.y);
    if (dx > 6 || dy > 6) touch.far = true;
    if (dx > 10 && dx > 2 * dy) {
      touch.ok = true;
      touch.el.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (dy > 8) undo();
  }, true);
  document.addEventListener('pointerup', () => {
    if (touch && !touch.ok && !touch.far) {
      // a tap: the value where it landed (as the browser set it, else from the position)
      const el = touch.el, r = el.getBoundingClientRect();
      const lo = Number(el.min || 0), hi = Number(el.max || 100), f = Math.min(1, Math.max(0, (touch.x - r.left) / Math.max(1, r.width)));
      touch.ok = true;
      el.value = touch.wanted ?? String(lo + f * (hi - lo));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (touch?.ok) touch.el.dispatchEvent(new Event('change', { bubbles: true }));
    undo();
  }, true);
  document.addEventListener('pointercancel', undo, true);
  // until the gesture is a sideways drag, the slider's own events don't reach the app
  for (const type of ['input', 'change']) document.addEventListener(type, (e) => {
    if (!touch || touch.ok || e.target !== touch.el) return;
    e.stopImmediatePropagation();
    touch.wanted = touch.el.value;
    touch.el.value = touch.value;
  }, true);
  document.addEventListener('wheel', (e) => {
    if (e.target instanceof HTMLInputElement && e.target.type === 'number' && document.activeElement === e.target) e.target.blur();
  }, { capture: true, passive: true });
}

/** Tooltips for the panel's own controls, by the setting each one sets. */
const SETTING_HINTS: Partial<Record<keyof Settings, string>> = {
  winSize: 'the window\'s size: its template\'s half-width, in cells (for a long one, the mean of its two)',
  winAspect: 'how long it is for its width',
  winAngle: 'its long side\'s angle, in degrees clockwise from east',
  winSquare: 'its corners: 1 a diamond, 2 an ellipse, higher a box with ever tighter corners',
  reagent: 'which reagent the palette colours',
  low: 'the value shown as the bottom of the palette',
  high: 'the value shown as the top of the palette',
  tint: 'a second reagent that shifts the colour (none: off)',
  tintLow: 'the tint reagent\'s value that tints not at all',
  tintHigh: 'the tint reagent\'s value that tints fully',
  tintStrength: 'how strongly the tint shows: 0 none, 1 full',
  hueShape: 'fleck palettes: hue contrast (1 = even; higher packs the hues toward the ends)',
  hueOffset: 'fleck palettes: turns every hue round the wheel',
  fleckLow: 'fleck palettes: the value of a, b and c shown as none',
  fleckHigh: 'fleck palettes: the value of a, b and c shown as full',
  fleckGain: 'fleck palettes: scales lightness and colourfulness (below 1: less washed out)',
  colourBlend: 'custom palette: seconds new colours take to blend in (0 = at once)',
  wanderEvery: 'custom palette: seconds between wander\'s randomises',
  customFit: 'custom palette: how ranges that follow the field (Auto, settling) do it. v1: each range is the field\'s now (eased over a second or so). v2: with memory, so fields that come and go in cycles keep steady colours. v3: also never zoomed in narrower than the rule says a reagent\'s values span (its fit floor, where it gives one), so near-flat noise isn\'t stretched to full colour',
  customMemory: 'custom palette: how long a range that follows the field (Auto, settling) remembers its extremes: it widens at once for anything brighter or darker, but shrinks back only over this many seconds, so fields that come and go in cycles (weather, seasons, pulses) keep steady colours instead of pulsing; 0 follows the field as it is now (fit v2 and v3)',
  customHeadroom: 'custom palette: room left above each reagent\'s brightest values when its range is fitted (Auto, settling, Fit, 🎲), as a share of its range: 0.12 shows the brightest 1% at 89% (more is dimmer but keeps overlapping reagents from burning out to white); takes effect at the next fit; back to the rule\'s own (0.12 unless it says) with each new rule, as the exponent is',
  customGamma: 'custom palette: the summed colour raised to this power first (above 1 darkens the mid-tones)',
  customContrast: 'custom palette: contrast about mid-grey (1 = as is)',
  customSaturation: 'custom palette: colourfulness (0 grey, 1 as is, above 1 more vivid)',
  brightness: 'how bright the view is, every palette (1 = as is): turns it down without touching the exponent or contrast',
  viewMode: 'what the field shows: the reagents, the reagents with painted params outlined, or the painted params alone',
  brushPct: 'brush radius, a percent of the field\'s width (so the same on screen at any grid size) · [ and ], the mouse wheel over the field, or Shift-drag on it · drag past the end or type for more: past 100 it covers the whole field',
  strength: 'how much each dab moves the field toward the target: 1 sets it outright, lower builds up gradually (down to 1e-7, for fields with tiny values); negative pushes away from it',
  hardness: 'the brush edge: 1 sharp, 0 soft and fading out',
  brushShape: 'freehand strokes, straight lines, or circles',
  stepsPerFrame: 'simulation steps run each frame (per 1/60 s): more is faster, if the GPU keeps up',
  gpuShare: 'the most of the GPU\'s time the sim takes: when steps/frame would need more, it runs fewer, so the desktop and other apps stay smooth (1 takes all it can)',
  gridSize: 'the field\'s size in cells (bigger is more detail and slower); the field starts over',
  resScale: 'run on fewer cells than the grid (faster, coarser); the field starts over',
  featureSize: 'how big features are, in cells: above 1× the same pattern spans more cells (finer looking, slower)',
};

export function buildPanel(root: HTMLElement, s: Settings, actions: Actions, rc: RuleContext, extraSections: Node[] = []) {
  guardSliders();
  const syncers: (() => void)[] = [];
  const sync = () => syncers.forEach((f) => f());

  function slider(label: string, key: keyof Settings, min: number, max: number, step: number, digits: number, onChange?: () => void, def = () => defaultSettings()[key] as number) {
    const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step) });
    const out = el('output');
    input.addEventListener('input', () => {
      (s[key] as number) = Number(input.value);
      out.textContent = Number(input.value).toFixed(digits);
      onChange?.();
      sync();
    });
    syncers.push(() => {
      input.value = String(s[key]);
      out.textContent = (s[key] as number).toFixed(digits);
    });
    const row = el('label', { class: 'row', title: SETTING_HINTS[key] ?? label }, el('span', {}, titleCase(label)), input, out);
    ladder(row, {
      get: () => s[key] as number,
      set: (v) => { (s[key] as number) = v; onChange?.(); sync(); },
      range: [min, max], clamp: [min, max],
      reset: () => { (s[key] as number) = def(); onChange?.(); sync(); },
    });
    resetTip(row);
    return row;
  }

  /**
   * A slider on a log scale from `min` to `max` (fine at the low end), values kept to 3 figures; dragging on past the
   * right end keeps going up the same scale (to `limit`), and the box takes any value typed. Beside it, the brush's size
   * in cells on the grid set.
   */
  function logSlider(label: string, key: 'brushPct', min: number, max: number, limit: number, reset: () => number) {
    const input = el('input', { type: 'range', min: '0', max: '1', step: 'any' });
    const num = el('input', { type: 'text', class: 'num', inputmode: 'decimal' });
    const L = Math.log(max / min);
    const put = (v: number) => {
      s[key] = +Math.min(limit, Math.max(min, v)).toPrecision(3);
      sync();
    };
    input.addEventListener('input', () => put(min * Math.exp(Number(input.value) * L)));
    // past the right end: the input clamps, so follow the pointer ourselves
    input.addEventListener('pointermove', (e) => {
      if (!(e.buttons & 1)) return;
      const r = input.getBoundingClientRect();
      if (e.clientX > r.right) put(max * Math.exp(((e.clientX - r.right) / r.width) * L));
    });
    input.addEventListener('pointerdown', (e) => input.setPointerCapture(e.pointerId));
    num.addEventListener('change', () => {
      const v = Number(num.value);
      if (Number.isFinite(v)) put(v);
      sync();
    });
    num.addEventListener('keydown', (e) => e.stopPropagation());
    num.addEventListener('focus', () => num.select()); // typing replaces the value
    syncers.push(() => {
      input.value = String(Math.min(1, Math.log(Math.max(min, s[key]) / min) / L));
      if (document.activeElement !== num) num.value = String(s[key]);
      // (its size in cells in the hover hint, not beside it: there it made the slider tiny (Dan))
      const c = (s[key] / 100) * s.gridSize;
      row.title = `${SETTING_HINTS[key] ?? label} · now ${c < 10 ? +c.toFixed(1) : Math.round(c)} cells`;
    });
    const row = el('label', { class: 'row log', title: SETTING_HINTS[key] ?? label }, el('span', {}, titleCase(label)), input, num);
    middleReset(row, () => put(reset()));
    return row;
  }

  /**
   * Steps per frame as a plain 1–64 slider and a multiplier (×1 … ×128); the box shows (and takes) the total, which
   * is what's kept. A total from elsewhere (a rule's speed, typed) picks the smallest multiplier that fits it.
   */
  function stepsSlider(reset: () => number) {
    const MULTS = [1, 2, 4, 8, 16, 32, 64, 128], LIMIT = 5000;
    const input = el('input', { type: 'range', min: '1', max: '64', step: '1' });
    const num = el('input', { type: 'text', class: 'num', inputmode: 'numeric' });
    const mult = el('select', { class: 'mult', title: 'times this many: for rules that need thousands of steps a frame' }, ...MULTS.map((m) => el('option', { value: String(m) }, `×${m}`)));
    let m = 1;
    const fit = (total: number) => (m = MULTS.find((k) => total / k <= 64 && Number.isInteger(total / k)) ?? MULTS.find((k) => total / k <= 64) ?? 128);
    const put = (v: number) => {
      s.stepsPerFrame = Math.min(LIMIT, Math.max(1, Math.round(v)));
      sync();
    };
    input.addEventListener('input', () => put(Number(input.value) * m));
    mult.addEventListener('change', () => {
      const base = Math.max(1, Math.round(s.stepsPerFrame / m));
      m = Number(mult.value);
      put(base * m);
    });
    num.addEventListener('change', () => {
      const v = Number(num.value);
      if (Number.isFinite(v)) { fit(Math.round(v)); put(v); }
      sync();
    });
    num.addEventListener('keydown', (e) => e.stopPropagation());
    num.addEventListener('focus', () => num.select()); // typing replaces the value
    syncers.push(() => {
      // (a total this multiplier can't make: the one that can)
      if (s.stepsPerFrame / m > 64 || s.stepsPerFrame < m || !Number.isInteger(s.stepsPerFrame / m)) fit(s.stepsPerFrame);
      input.value = String(Math.round(s.stepsPerFrame / m));
      mult.value = String(m);
      if (document.activeElement !== num) num.value = String(s.stepsPerFrame);
    });
    const row = el('label', { class: 'row steps', title: SETTING_HINTS.stepsPerFrame ?? 'steps/frame' }, el('span', {}, titleCase('steps/frame')), input, mult, num);
    middleReset(row, () => { const v = reset(); fit(v); put(v); });
    // AFAP: as many steps as keep about the chosen frames a second (timed on this device, for this rule and size)
    let afapAgain = false;
    const afap = button('AFAP', async () => {
      afap.disabled = true;
      afap.textContent = 'timing…';
      try {
        const v = await actions.afap();
        fit(v);
        sync();
      } finally {
        afap.disabled = false;
        afap.textContent = 'AFAP';
        // (a new frame rate picked while this one was timing: timed now (Dan: the disabled button's click was lost))
        if (afapAgain) { afapAgain = false; afap.click(); }
      }
    }, 'as fast as possible: tries a few steps/frame on the running field, a second or so each (it says timing… meanwhile, the field speeding up and slowing down), and keeps as many as hold about the frame rate beside it; the GPU share to 98%', true);
    // (and two that aren't frame rates (Dan): every step shown, one a frame; or as many steps as the GPU will run)
    const fps = el('select', { class: 'afap-fps', title: 'the frame rate AFAP aims for · take as many steps as possible: no limit, each frame as many as the GPU frame budget holds · show every step: one step a frame, every one drawn' },
      el('option', { value: '-1' }, 'take as many steps as possible'), ...[6, 12, 24, 30, 60, 120, 200, 500, 1000].map((f) => el('option', { value: String(f) }, `${f} fps`)), el('option', { value: '0' }, 'show every step'));
    // (auto AFAP on: a new frame rate timed again at once (Dan))
    fps.addEventListener('change', () => { s.afapFps = Number(fps.value); sync(); if (s.autoAfap) { if (afap.disabled) afapAgain = true; else afap.click(); } });
    syncers.push(() => (fps.value = String(s.afapFps)));
    // (Dan)
    const auto = checkbox('auto AFAP', 'autoAfap', 'run AFAP by itself for each new rule, scene or grid size, once it has started (and now, ticking it); kept in this browser', () => {
      try { localStorage.setItem('rdui.autoAfap', s.autoAfap ? '1' : ''); } catch { /* just this time */ }
      if (s.autoAfap) afap.click();
    });
    return el('div', { class: 'steps-box' }, row, el('div', { class: 'buttons' }, afap, fps, auto));
  }

  function checkbox(label: string, key: 'ruleSpeed' | 'ruleSize' | 'autoAfap' | 'menuNewest' | 'wallsReflect' | 'wallsAbsorb' | 'wallsTrap' | 'wallsFeed' | 'showWalls' | 'showParamMix' | 'showStats' | 'customWander' | 'customTrueColours' | 'autoBright' | 'solitonMaker', title: string, then?: () => void) {
    const input = el('input', { type: 'checkbox' });
    input.addEventListener('change', () => { s[key] = input.checked; then?.(); });
    syncers.push(() => (input.checked = s[key]));
    return el('label', { class: 'check', title }, input, titleCase(label));
  }

  /**
   * Brush strength: a 0–1 slider times a multiplier on the row below (×10 down to ×1e-7, Smoke living at ~1e-7) with
   * a Negative tick there (pushes away from the target: seeds the opposite way, erase exaggerates, smooth sharpens),
   * so the sign stays out of the way; the box shows and takes the total, from -1 to 1 (10 for Push).
   */
  // the Shape tool's sliders: the picked window's remembered shape, rewritten as they move
  function shapeRows() {
    const change = () => actions.shapeWindow();
    const box = el('div', { class: 'subsection' },
      el('p', { class: 'hint' }, 'Press on a window to pick it; its outline shows the shape it remembers, with handles to drag.'),
      slider('size', 'winSize', 16, 150, 1, 0, change),
      slider('aspect', 'winAspect', 1, 4, 0.01, 2, change),
      slider('angle', 'winAngle', -90, 90, 1, 0, change),
      slider('squareness', 'winSquare', 1, 12, 0.1, 1, change),
      el('div', { class: 'buttons' }, button('Delete window', () => actions.deleteWindow(), 'clear the picked window away, memory and all (or its × on the field)')));
    syncers.push(() => (box.style.display = s.tool === 'window' && rc.rule().windows ? '' : 'none'));
    return box;
  }

  function strengthRow() {
    const POW = [1, 0, -1, -2, -3, -4, -5, -6, -7];
    const MULTS = POW.map((e) => 10 ** e);
    const label = (m: number) => `×${m >= 0.01 ? String(+m.toFixed(2)) : `1e${Math.round(Math.log10(m))}`}`;
    const input = el('input', { type: 'range', min: '0', max: '1', step: '0.001' });
    const num = el('input', { type: 'text', class: 'num', inputmode: 'decimal' });
    const mult = el('select', { class: 'mult', title: 'the multiplier the strength slider is taken times (down to ×1e-7, for fields with tiny values like Smoke\'s)' },
      ...MULTS.map((m, k) => el('option', { value: String(k) }, label(m))));
    const neg = el('input', { type: 'checkbox' });
    // Push's strength goes past 1 (to 10: 0.6 px a step at Momentum Bubbles' speed; past a cell a step the carrying goes unstable), multiplying its speed (see sim.ts); the other tools' is a blend, 1 at most
    const most = () => (s.tool === 'push' ? 10 : 1);
    let m = 1;
    // the multiplier for a total: kept while the slider stays between 0.05 and 1 of it (and the sign agrees), else the
    // smallest that holds the total (its sign)
    const fit = (v: number, loose = false) => {
      if (v === 0) return;
      const r = v / m;
      if (r > 0 && r <= 1 + 1e-9 && (loose || r >= 0.05)) return;
      const sign = v < 0 ? -1 : 1, size = Math.abs(v);
      const fits = POW.map((e) => 10 ** e).filter((x) => x >= size * (1 - 1e-9));
      m = sign * (fits.length ? fits[fits.length - 1] : 10);
    };
    const put = (v: number, refit = true) => {
      s.strength = Math.max(-most(), Math.min(most(), v));
      if (refit) fit(s.strength);
      sync();
    };
    input.addEventListener('input', () => put(Number(input.value) * m, false));
    mult.addEventListener('change', () => {
      const base = Math.min(1, Math.abs(s.strength / m));
      m = Math.sign(m) * MULTS[Number(mult.value)];
      put(base * m, false);
    });
    neg.addEventListener('change', () => {
      m = -m;
      put(-s.strength, false);
    });
    num.addEventListener('change', () => {
      const v = Number(num.value);
      if (Number.isFinite(v)) put(v);
      sync();
    });
    num.addEventListener('keydown', (e) => e.stopPropagation());
    num.addEventListener('focus', () => num.select());
    syncers.push(() => {
      // (set elsewhere, e.g. a tool's own brush or a ladder: refit if the slider can't show it)
      fit(s.strength, true);
      input.value = String(Math.min(1, Math.abs(s.strength / m)));
      mult.value = String(MULTS.findIndex((x) => Math.abs(x - Math.abs(m)) < Math.abs(m) * 1e-6));
      neg.checked = m < 0;
      if (document.activeElement !== num) num.value = fmt(s.strength);
      row.classList.toggle('negative', s.strength < 0 || m < 0);
      multRow.classList.toggle('negative', m < 0);
    });
    const row = el('label', { class: 'row strength', title: SETTING_HINTS.strength ?? 'strength' }, el('span', {}, 'Strength'), input, num);
    const multRow = el('div', { class: 'row strength-mult' }, el('span', {}, 'Multiplier'), mult,
      el('label', { class: 'check mini-check', title: 'negative strength: pushes away from the target (seeds the opposite way, erase exaggerates, smooth sharpens; Push shoves the other way)' }, neg, 'Negative'));
    ladder(row, { get: () => s.strength, set: put, range: [0, 1], get clamp(): [number, number] { return [-most(), most()]; }, reset: () => { m = 1; put(defaultSettings().strength); } });
    resetTip(row);
    return el('div', {}, row, multRow);
  }

  function select(label: string, key: keyof Settings, options: () => [number | string, string][], onChange?: () => void) {
    const sel = el('select');
    const fill = () => {
      sel.replaceChildren(...options().map(([v, name]) => el('option', { value: String(v) }, name)));
    };
    fill();
    sel.addEventListener('change', () => {
      const cur = s[key];
      (s[key] as number | string) = typeof cur === 'number' ? Number(sel.value) : sel.value;
      onChange?.();
      sync();
    });
    // (options made afresh if the value isn't among them: a list that adds it (the grid's, for a rule's own size) does)
    syncers.push(() => {
      if (![...sel.options].some((o) => o.value === String(s[key]))) fill();
      sel.value = String(s[key]);
    });
    return { row: el('label', { class: 'row', title: SETTING_HINTS[key] ?? label }, el('span', {}, titleCase(label)), sel), fill };
  }

  /** The palette: a button showing the current one, opening a grid of every palette with its preview. */
  function palettePicker() {
    const choose = (id: number) => {
      s.palette = id;
      // custom: fit the reagents' ranges to the field on first choosing it for this rule
      if (s.palette === 7 && s.custom.every((c) => c.low === 0 && c.high === 1)) actions.fitCustom();
      // a fleck palette starts from its own hue offset
      if (s.palette === 5 || s.palette === 6) {
        s.hueOffset = hueOffsetFor(s.palette);
        s.fleckGain = fleckGainFor(s.palette);
        // (brightness 1: their intensity sets it; auto-brightness leaves them be)
        s.brightness = 1;
      }
      // HSV wants a second reagent for the saturation: default to the other one
      const n = rc.rule().reagents.length;
      if (s.palette === 4 && s.tint < 0 && n > 1) {
        s.tint = s.reagent === 0 ? 1 : 0;
        s.tintStrength = 1;
      }
      sync();
    };
    const swatch = el('span', { class: 'pal-swatch' });
    const name = el('span', { class: 'pal-name' });
    const btn = el('button', { class: 'pal-button', title: 'choose a palette' }, swatch, name);
    syncers.push(() => {
      const p = PALETTES.find((q) => q.id === s.palette) ?? PALETTES[0];
      swatch.style.background = paletteCss(p.id, s.custom);
      name.textContent = p.name;
      btn.title = p.title;
    });
    btn.addEventListener('click', () => {
      // tiles apply at once and the grid stays open: Enter, ✕ or a tap outside keep the choice,
      // Esc puts back what was there when it opened
      const was = { palette: s.palette, hueOffset: s.hueOffset, tint: s.tint, tintStrength: s.tintStrength, custom: structuredClone(s.custom) };
      // Back closes it too (keeping the choice): it has a history entry while open
      const close = (popped = false) => {
        sheet.remove();
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('popstate', onPop);
        if (!popped && history.state?.rduiPalette) history.back();
      };
      const onPop = () => close(true);
      history.pushState({ rduiPalette: true }, '');
      window.addEventListener('popstate', onPop);
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          Object.assign(s, structuredClone(was));
          sync();
        } else if (e.key !== 'Enter') return;
        e.preventDefault();
        e.stopPropagation();
        close();
      };
      const groups = [...new Set(PALETTES.map((p) => p.group))];
      const grid = el('div', { class: 'pal-grid' }, ...groups.flatMap((g) => [
        el('div', { class: 'pal-group' }, g),
        ...PALETTES.filter((p) => p.group === g).map((p) => {
          const tile = el('button', { class: 'pal-tile' + (p.id === s.palette ? ' active' : ''), title: p.title },
            el('span', { class: 'pal-swatch', style: `background: ${paletteCss(p.id, s.custom)}` }), el('span', { class: 'pal-name' }, p.name));
          tile.addEventListener('click', () => {
            choose(p.id);
            grid.querySelectorAll('.pal-tile.active').forEach((t) => t.classList.remove('active'));
            tile.classList.add('active');
            tile.blur(); // so Enter means "keep", not "press this tile again"
          });
          return tile;
        }),
      ]));
      const sheet = el('div', { class: 'pal-sheet' }, el('div', { class: 'pal-panel' },
        el('div', { class: 'pal-head' }, el('span', {}, 'Palette'), el('span', { class: 'pal-hint' }, 'Enter keeps · Esc cancels'),
          (() => { const x = el('button', { title: 'done: keep the chosen palette' }, '✕'); x.addEventListener('click', () => close()); return x; })()), grid));
      sheet.addEventListener('click', (e) => { if (e.target === sheet) close(); });
      document.addEventListener('keydown', onKey, true);
      document.body.append(sheet);
      grid.querySelector('.active')?.scrollIntoView({ block: 'center' });
    });
    return el('label', { class: 'row' }, el('span', {}, 'Palette'), btn);
  }

  function rangeRow(label: string, key: 'low' | 'high' | 'tintLow' | 'tintHigh' | 'fleckLow' | 'fleckHigh', range: [number, number]) {
    // the rule's view range for low and high, the usual tint range; the fleck range has no simple default
    const v = () => rc.rule().view;
    const def = { low: () => v().low, high: () => v().high, tintLow: () => 0, tintHigh: () => (s.tint >= 0 ? 0.4 : 1) }[key as string];
    const r = valueRow(titleCase(label), () => s[key], (x) => (s[key] = x), range, undefined, SETTING_HINTS[key] ?? label, def);
    syncers.push(r.refresh);
    return r.row;
  }

  // --- tools
  const toolRow = el('div', { class: 'tools' });
  const toolHint = el('p', { class: 'hint' });
  // (Dan: Big Coral and U cavity 6 don't work at 256²: their walls and tracks are laid out across the field, so a small
  // one squeezes them while what runs through them stays its size)
  const smallGridHint = el('p', { class: 'hint' }, '⚠ Some rules and scenes need 512² or more to start or work properly: those with walls, tracks or cavities laid out across the field (contraptions, U cavities, big coral) get squeezed on a smaller one.');
  syncers.push(() => (smallGridHint.style.display = s.gridSize * s.resScale < 512 ? '' : 'none'));
  // only for rules with wall distance fields (the Schrödinger rule, where real walls leak)
  // (one or the other: ticking one unticks the other)
  const reflectBox = checkbox('walls reflect', 'wallsReflect', 'the Wall tool draws walls of high potential (wall_V) that waves bounce off; untick both for ordinary walls', () => { if (s.wallsReflect) s.wallsAbsorb = s.wallsTrap = false; sync(); });
  const absorbBox = checkbox('walls absorb', 'wallsAbsorb', "the Wall tool draws damping (wall_gamma, fading in gently so it doesn't reflect) that soaks waves up", () => { if (s.wallsAbsorb) s.wallsReflect = s.wallsTrap = false; sync(); });
  const trapBox = checkbox('traps', 'wallsTrap', 'the Wall tool draws traps (click for a round one): a shallow well with friction and gain that catches a soliton, parks it and sets it to the standard power', () => { if (s.wallsTrap) s.wallsReflect = s.wallsAbsorb = false; sync(); });
  // ordinary walls (rules without wall distance fields): sealed, or feeding fresh rest values
  const feedBox = checkbox('walls feed', 'wallsFeed', 'the Wall tool draws walls that hold the rest values (for Gray-Scott a = 1, b = 0: fresh substrate) and let them diffuse out, instead of sealed walls nothing crosses. Feed walls show green. FFT rules always feed: their diffusion can\'t be sealed');
  // in both Tool and View, kept in step
  const showWallsBox = () => checkbox('show walls', 'showWalls', 'untick to hide walls (they still work, just unseen)', sync);
  const wallBoxes = el('div', { class: 'checks' }, reflectBox, absorbBox, trapBox, feedBox, showWallsBox());
  syncers.push(() => {
    const r = rc.rule(), p = r.paintable;
    const fft = r.laplacian === 'spectral' || r.laplacian === 'spectral-exact';
    const sdf = p.includes('reflect_d') || p.includes('absorb_d');
    reflectBox.style.display = p.includes('reflect_d') ? '' : 'none';
    absorbBox.style.display = p.includes('absorb_d') ? '' : 'none';
    trapBox.style.display = p.includes('trap_d') ? '' : 'none';
    feedBox.style.display = sdf ? 'none' : '';
    const fb = feedBox.querySelector('input');
    if (fb) {
      fb.disabled = fft;
      if (fft) fb.checked = true;
    }
    wallBoxes.style.display = '';
  });
  for (const t of TOOLS) {
    const b = button(t.label, () => {
      s.tool = t.id;
      sync();
    }, `${t.hint} (${t.key})`);
    syncers.push(() => b.classList.toggle('active', s.tool === t.id));
    // Push only for rules with momentum, and fluids
    if (t.id === 'push') syncers.push(() => { const r = rc.rule(); b.style.display = r.momentum || r.stir || r.vortexPush || r.doze ? '' : 'none'; });
    // Move and Shape only for rules with windows
    if (t.id === 'window' || t.id === 'join') syncers.push(() => { b.style.display = rc.rule().windows ? '' : 'none'; });
    toolRow.append(b);
  }
  syncers.push(() => (toolHint.textContent = TOOLS.find((t) => t.id === s.tool)?.hint ?? ''));

  /**
   * A scene's name as listed under its rule, in its family's menu: without what the menus already say. The rule's
   * name in front ("Gray-Scott Niches: worm battle" → "worm battle"), else the family's ("Contraptions 15: …" → "15: …"),
   * or a word of it ("Schrödinger tunnelling" → "tunnelling"), and the rule in brackets at the end ("… (Momentum
   * Bubbles 13)"). Saved scenes (★) as they are. The full name shows as the option's tooltip.
   */
  function shortScene(label: string, rule: string, family: string) {
    if (label.startsWith('★')) return label;
    const key = (w: string) => w.replace(/:$/, '').toLowerCase();
    let s = label;
    const tail = s.match(/^(.*\S)\s+\(([^()]+)\)$/);
    if (tail && (rule.toLowerCase().startsWith(tail[2].toLowerCase()) || tail[2].toLowerCase().startsWith(rule.toLowerCase()))) s = tail[1];
    const words = s.split(' '), rw = rule.split(' ').map(key);
    let n = 0;
    while (n < words.length - 1 && n < rw.length && key(words[n]) === rw[n]) n++;
    // (or a word of the rule's name: "Schrödinger tunnelling" under Saturable Schrödinger (NLS))
    if (!n && words.length > 1 && (key(words[0]) === family.toLowerCase() || rw.includes(key(words[0])))) n = 1;
    return n ? words.slice(n).join(' ').replace(/^[:\s]+/, '') : s;
  }

  // --- rule section (rebuilt when the rule changes)
  // Three menus: the family; its rules, a numbered series (Momentum Bubbles 1, 2, …) under one heading, each by its
  // number and subtitle; and, when the rule has scenes, its scenes (or none: the rule's own start).
  const familySel = el('select', { class: 'rule-select', title: 'rule family' });
  const ruleSel = el('select', { class: 'rule-select', title: 'rule (a numbered series under its name)' });
  const sceneSel = el('select', { class: 'rule-select', title: 'one of this rule\'s scenes, or none: the rule\'s own start' });
  let shownFamily = '';
  // a family picked to look through: its rules listed, none loaded till one's chosen (Dan: a heavy first rule, Mud
  // cracks on the phone, loaded by itself and crashed it)
  let browsing: string | null = null;
  // "Momentum Bubbles 12 (soft gates)" → series "Momentum Bubbles", "12 · soft gates"; "Sand dunes (ever deeper)" →
  // "Sand dunes", "ever deeper"; "Fluid swirls: upwind" → "Fluid swirls", "upwind". An unnumbered name is its
  // series' first: "1" in a numbered one ("Mud cracks"; "Flame waves (self-lighting)" → "1 · self-lighting"), else "plain"
  const seriesOf = (name: string) => {
    const m = name.match(/^(.+?) (\d+)(?: \((.*)\))?$/);
    if (m) return { series: m[1], short: m[3] ? `${m[2]} · ${m[3]}` : m[2], numbered: true };
    const b = name.match(/^(.+?) \((.*)\)$/) ?? name.match(/^(.+?): (.*)$/);
    return b ? { series: b[1], short: b[2], numbered: false } : { series: name, short: '', numbered: false };
  };
  function fillRules() {
    const all = rc.choices(), cur = rc.currentId();
    const here = all.find((c) => c.id === cur);
    if (browsing === here?.group) browsing = null;
    const family = browsing ?? here?.group ?? (shownFamily || 'Imported');
    shownFamily = family;
    const families = [...new Set(all.map((c) => c.group))];
    if (!families.includes(family)) families.push(family);
    familySel.replaceChildren(...families.map((f) => el('option', { value: f }, menuTitle(f))));
    familySel.value = family;
    // (newest first, as menuNewest says: the rules and scenes come oldest first)
    const order = <T,>(xs: T[]) => (s.menuNewest ? [...xs].reverse() : xs);
    const rules = order(all.filter((c) => !c.rule && c.group === family));
    const ruleId = here?.rule ?? cur;
    // the rules: under a named group where they have one (RULE_GROUPS, a pick's sub), else a series of two or more
    // under its heading, in the order its first member comes
    const info = rules.map((r) => ({ r, ...seriesOf(r.label) }));
    const count = new Map<string, number>(), numbered = new Set<string>(), subSeries = new Map<string, Set<string>>();
    for (const i of info) {
      count.set(i.series, (count.get(i.series) ?? 0) + 1);
      if (i.numbered) numbered.add(i.series);
      if (i.r.sub) (subSeries.get(i.r.sub) ?? subSeries.set(i.r.sub, new Set()).get(i.r.sub)!).add(i.series);
    }
    const nodes: HTMLElement[] = [], groups = new Map<string, HTMLElement>();
    const shortOf = (i: (typeof info)[number]) => {
      const first = numbered.has(i.series) && !i.numbered;
      return first ? (i.short ? `1 · ${i.short}` : '1') : i.short || 'plain';
    };
    for (const i of info) {
      const key = i.r.sub ?? i.series;
      if (!i.r.sub && (count.get(i.series) ?? 0) < 2) { nodes.push(el('option', { value: i.r.id, title: i.r.label }, i.r.label)); continue; }
      let g = groups.get(key);
      if (!g) { g = el('optgroup', { label: key }); groups.set(key, g); nodes.push(g); }
      let text = shortOf(i);
      if (i.r.sub) {
        // one series in the group: its numbers and subtitles, the group's own name taken off ("6 · lava lamp, even
        // heating" under Lava lamp: "6 · even heating"); a mix: the whole names
        // (whole names starting with the group's own, that taken off: "Ripples: damped" under Ripples, "damped")
        if (subSeries.get(i.r.sub)!.size > 1 || (count.get(i.series) ?? 0) < 2 && !i.numbered) {
          const lead = i.r.label.slice(0, i.r.sub.length).toLowerCase() === i.r.sub.toLowerCase() ? i.r.label.slice(i.r.sub.length).match(/^(?:: | \((.*)\)$)(.*)$/) : null;
          text = lead ? (lead[1] ?? lead[2]) || i.r.label : i.r.label;
        }
        else {
          const cut = new RegExp(`^(\\d+ · )?${i.r.sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: \\d+)?(?:, |$)`, 'i');
          text = text.replace(cut, '$1').replace(/ · $/, '');
        }
      }
      g.append(el('option', { value: i.r.id, title: i.r.label }, text));
    }
    // the current rule if it isn't one of the family's (an imported or edited one); browsing another, a prompt
    if (browsing) nodes.unshift(el('option', { value: '', disabled: '' }, `Choose a rule (${rules.length})…`));
    else if (!rules.some((c) => c.id === ruleId)) nodes.push(el('option', { value: ruleId }, rc.rule().source ?? rc.rule().name));
    ruleSel.replaceChildren(...nodes);
    ruleSel.value = browsing ? '' : ruleId;
    // its scenes
    const rl = all.find((c) => c.id === ruleId)?.label ?? rc.rule().name;
    const scenes = order(all.filter((c) => c.rule === ruleId));
    sceneSel.replaceChildren(el('option', { value: ruleId }, scenes.length ? `no scene (${scenes.length} here)` : 'no scenes'),
      ...scenes.map((c) => el('option', { value: c.id, title: c.label }, shortScene(c.label, rl, family))));
    sceneSel.value = cur;
    sceneSel.disabled = !scenes.length;
    if (browsing) { sceneSel.replaceChildren(el('option', { value: '' }, 'Choose a rule first')); sceneSel.disabled = true; }
  }
  fillRules();
  familySel.addEventListener('change', () => {
    browsing = familySel.value;
    fillRules();
  });
  ruleSel.addEventListener('change', () => { if (!ruleSel.value) return; browsing = null; actions.selectRule(ruleSel.value); });
  sceneSel.addEventListener('change', () => actions.selectRule(sceneSel.value));
  const ruleBody = el('div');
  // what the Seed and Params tools paint, on the Tool tab (rebuilt with the rule, as ruleBody is)
  const paintBody = el('div');
  let ruleSyncers: (() => void)[] = [];
  syncers.push(() => ruleSyncers.forEach((f) => f()));

  function rebuildRule() {
    const rule = rc.rule();
    const globals = rc.globals();
    ruleSyncers = [];
    fillRules();

    const nodes: Node[] = [];
    const warn = rc.warnings();
    if (warn.length) nodes.push(el('p', { class: 'hint error' }, warn.join(' · ')));
    if (rc.note()) nodes.push(el('p', { class: 'note' }, rc.note()));
    if (rule.description) {
      nodes.push(el('details', { class: 'desc' }, el('summary', {}, `${rule.name} · ${rule.reagents.join(' ')}`), el('p', {}, rule.description)));
    }
    nodes.push(el('div', { class: 'buttons' },
      button('Explore…', actions.explore, 'a grid of variants of this rule, and a live map over any two parameters'),
      button('Collection…', actions.collection, 'Dan\'s Ready patterns: rules and their presets as a tree; drag between entries to blend them'),
      button('Save as rule…', actions.saveRule, 'keep this rule with its current parameter values and view under "My rules"'),
      ...(rc.isUserRule() ? [button('Export', actions.exportRule, 'download this rule as a .json file'), button('Delete', actions.deleteRule, 'remove it from My rules')] : []),
    ));

    // Paintable params: brush values.
    const paintBox = el('div', { class: 'paintable' });
    const hasFK = rule.paintable.includes('F') && rule.paintable.includes('k');
    if (hasFK) {
      // the map and presets set either the brush or the background (what unpainted cells hold)
      const target = () => (s.fkTarget === 'brush' ? s.paint : globals);
      const setFK = (F: number, k: number) => {
        if (s.fkTarget === 'brush') {
          s.paint.F = F;
          s.paint.k = k;
        } else actions.setBackground({ F, k });
        sync();
      };
      const pad = buildFKPad(s, () => globals, setFK);
      ruleSyncers.push(pad.draw);
      const targetRow = el('div', { class: 'presets fk-target' }, el('span', { class: 'hint' }, 'Map Sets'));
      for (const [id, label, hint] of [['brush', 'Brush', 'the values the Params tool paints'], ['background', 'Background', 'the unpainted field: every cell still at the old base values follows (painted areas and walls stay); Reset starts from it too']] as const) {
        const b = button(label, () => {
          s.fkTarget = id;
          sync();
        }, hint);
        ruleSyncers.push(() => b.classList.toggle('active', s.fkTarget === id));
        targetRow.append(b);
      }
      targetRow.append(button('Map ⤢', () => openFKMap(s, () => globals, setFK, sync), 'the whole map, with Pearson\'s classes and the bifurcation curves'));
      const presetRow = el('div', { class: 'presets' });
      for (const p of PRESETS) {
        const b = button(p.name, () => setFK(p.feed, p.kill), p.note, true);
        ruleSyncers.push(() => b.classList.toggle('active', Math.abs(target().F - p.feed) < 1e-5 && Math.abs(target().k - p.kill) < 1e-5));
        presetRow.append(b);
      }
      const bgReadout = el('p', { class: 'hint' });
      ruleSyncers.push(() => (bgReadout.textContent = `background F ${globals.F.toFixed(4)} · k ${globals.k.toFixed(4)}`));
      paintBox.append(pad.canvas, targetRow, presetRow, bgReadout);
    }
    for (const name of rule.paintable) {
      const spec = rule.params.find((p) => p.name === name)!;
      if (spec.distance) continue; // drawn with the Wall tool
      const unpaint = button('✕', () => actions.togglePaintable(name), 'stop painting this parameter (make it global)');
      unpaint.classList.add('mini');
      // whether the Params tool paints this one: off, it (and Fill all) leave it as it is, so others can be painted alone
      const on = button('●', () => {
        s.paintSkip[name] = !s.paintSkip[name];
        actions.savePaint();
        sync();
      }, 'whether the Params tool (and Fill all) paints this parameter: ● paints it, ○ leaves it as it is');
      on.classList.add('mini');
      ruleSyncers.push(() => {
        on.textContent = s.paintSkip[name] ? '○' : '●';
        on.classList.toggle('on', !s.paintSkip[name]);
      });
      const r = valueRow(name, () => s.paint[name], (v) => {
        s.paint[name] = v;
        sync();
      }, [spec.min, spec.max], el('span', {}, on, unpaint), `${paramHint(rule, spec)} · painted with the Params tool`, () => spec.value);
      ruleSyncers.push(r.refresh);
      paintBox.append(r.row);
    }
    if (rule.paintable.some((n) => !rule.params.find((p) => p.name === n)?.distance)) {
      paintBox.append(el('p', { class: 'hint' }, 'The Params tool paints the ● ones at these values; ○ to leave one as it is.'));
    }
    if (!rule.paintable.length) paintBox.append(el('p', { class: 'hint' }, 'No paintable parameters — use 🖌 on a global one below.'));

    // Walls drawn as distance fields: how far to grow (or shrink) them, and their strengths.
    const WALL_PARAMS = ['wall_grow', 'wall_V', 'wall_gamma'];
    const wallBox = el('div', { class: 'globals' });
    for (const spec of rule.params) {
      if (!WALL_PARAMS.includes(spec.name)) continue;
      const r = valueRow(spec.name, () => globals[spec.name], (v) => {
        globals[spec.name] = v;
        actions.setGlobal(spec.name, v);
      }, [spec.min, spec.max], undefined, paramHint(rule, spec), () => spec.value);
      wallBox.append(r.row);
    }

    // Global params: live sliders (in both tabs, so kept in step)
    const globalRow = (spec: ParamSpec) => {
      const paint = button('🖌', () => actions.togglePaintable(spec.name), 'make this parameter paintable per cell');
      paint.classList.add('mini');
      const r = valueRow(spec.name, () => globals[spec.name], (v) => {
        globals[spec.name] = v;
        actions.setGlobal(spec.name, v);
        sync();
      }, [spec.min, spec.max], paint, paramHint(rule, spec), () => spec.value);
      ruleSyncers.push(r.refresh);
      return r.row;
    };
    const globalBox = el('div', { class: 'globals' });
    for (const spec of rule.params) {
      if (WALL_PARAMS.includes(spec.name) || spec.distance) continue;
      // a paintable one: here its background (every cell not painted), its brush value on the Tool tab
      if (rule.paintable.includes(spec.name)) {
        const unpaint = button('🖌', () => actions.togglePaintable(spec.name), 'painted per cell (its brush value is in the Tool tab\'s Paint Values): click to make it global again');
        unpaint.classList.add('mini', 'on');
        const r = valueRow(spec.name, () => globals[spec.name], (v) => actions.setBackground({ [spec.name]: v }),
          [spec.min, spec.max], unpaint, `${paramHint(rule, spec)} · here the background, for every cell not painted (painted cells keep theirs)`, () => spec.value);
        ruleSyncers.push(r.refresh);
        globalBox.append(r.row);
        continue;
      }
      globalBox.append(globalRow(spec));
    }
    // the global ones again on the Tool tab, under the paint values, so all are at hand while painting
    const toolGlobals = el('div', { class: 'globals' });
    for (const spec of rule.params) {
      if (!WALL_PARAMS.includes(spec.name) && !spec.distance && !rule.paintable.includes(spec.name)) toolGlobals.append(globalRow(spec));
    }

    // Seed values: which reagents the Seed tool paints, and to what
    const seedBox = el('div', { class: 'globals' });
    for (const name of rule.reagents) {
      const i = rule.reagents.indexOf(name);
      const sp = () => (s.seedPaint[name] ??= { on: rule.seed[i] !== null && rule.seed[i] !== undefined, value: rule.seed[i] ?? rule.rest[i] ?? 0 });
      const on = button('●', () => {
        sp().on = !sp().on;
        actions.savePaint();
        sync();
      }, 'whether the Seed tool paints this reagent: ● pulls it to this value, ○ leaves it as it is');
      on.classList.add('mini');
      ruleSyncers.push(() => {
        on.textContent = sp().on ? '●' : '○';
        on.classList.toggle('on', sp().on);
      });
      const r = valueRow(name, () => sp().value, (v) => {
        sp().value = v;
        sp().on = true;
        actions.savePaint();
        sync();
      }, [Math.min(0, sp().value), Math.max(1, 2 * sp().value)], on, `what the Seed tool paints ${name} to (setting it ticks it on)`);
      ruleSyncers.push(r.refresh);
      seedBox.append(r.row);
    }
    seedBox.append(el('p', { class: 'hint' }, 'The Seed tool paints the ● reagents at these values (with the rule\'s noise); ○ to leave one as it is.'));

    paintBody.replaceChildren(
      el('details', { class: 'globals-wrap' }, el('summary', {}, 'Seed Values'), seedBox),
      el('h3', {}, 'Paint Values'), paintBox,
      el('div', { class: 'buttons' }, button('Fill all', actions.fillParams, 'apply the paint values to the whole field (keeps walls); with Unwall, takes every wall away, and with Wall, walls it all · F')),
      ...(toolGlobals.childElementCount ? [el('details', { class: 'globals-wrap', open: '' }, el('summary', {}, `Global Parameters (${toolGlobals.childElementCount})`), toolGlobals)] : []),
    );
    nodes.push(
      el('div', { class: 'buttons' },
        button('Reset', actions.reset, 'regenerate the initial pattern · R'),
        button('Clear all', actions.clearAll, 'a blank field: chemistry at rest, painted params and walls removed (Clear chem keeps them)'),
      ),
      ...(wallBox.childElementCount ? [el('h3', { title: 'walls drawn with the Wall tool (walls reflect / walls absorb): wall_grow moves every edge out (or in, below 0) by that many cells' }, 'Walls'), wallBox] : []),
      el('details', { class: 'globals-wrap', open: '' }, el('summary', {}, `Parameters (${globalBox.childElementCount})`), globalBox),
    );
    ruleBody.replaceChildren(...nodes);
    viewReagent.fill();
    viewTint.fill();
    featureSel.fill();
    sync();
  }

  // --- run controls
  const runBtn = button('', () => {
    s.running = !s.running;
    sync();
  }, 'space');
  syncers.push(() => (runBtn.textContent = s.running ? 'Pause' : 'Run'));
  // (and up with the always-there buttons (Dan); as text, not emoji, like ⟲ beside it)
  const headRun = button('', () => {
    s.running = !s.running;
    sync();
  }, 'pause or run the simulation · space');
  // (a fixed width: ⏸ and ▶ differ, and the row shifted as it switched (Dan))
  headRun.className = 'narrow run-btn';
  // (drawn, not ⏸/▶ glyphs: those came out bigger and lower than ↶ ↷ ⟲ beside them (Dan: line them up))
  const RUN_ICON = { pause: '<path d="M2 1h2.6v10H2zM7.4 1H10v10H7.4z"/>', play: '<path d="M2.5 1l8 5-8 5z"/>' };
  syncers.push(() => {
    const k = s.running ? 'pause' : 'play';
    if (headRun.dataset.icon === k) return;
    headRun.dataset.icon = k;
    headRun.innerHTML = `<svg class="run-icon" viewBox="0 0 12 12" width="9" height="9" fill="currentColor" aria-hidden="true">${RUN_ICON[k]}</svg>`;
    headRun.setAttribute('aria-label', s.running ? 'pause' : 'run');
  });

  // --- view
  const reagentOptions = (): [number, string][] => rc.rule().reagents.map((r, i) => [i, r]);
  const viewReagent = select('show', 'reagent', reagentOptions);
  // fleck palettes only: the range a, b and c are mapped through before becoming colour
  const fleckRows = el('div', {},
    rangeRow('fleck low', 'fleckLow', [-1, 1]),
    rangeRow('fleck high', 'fleckHigh', [0, 2]),
    slider('intensity', 'fleckGain', 0.05, 1.5, 0.01, 2),
    // (Dan: HSV fleck couldn't reach full brightness; the same brightness as the custom palette's, kept in step)
    slider('brightness', 'brightness', 0.05, 4, 0.01, 2, actions.brightnessChanged),
    el('div', { class: 'buttons' }, button('fit fleck range', actions.fitFleckRange, 'set the fleck range from the field: from the 2nd to the 98th percentile of a, b and c together')));
  syncers.push(() => (fleckRows.style.display = s.palette === 5 || s.palette === 6 ? '' : 'none'));

  const viewTint = select('tint by', 'tint', () => [[-1, 'none'], ...reagentOptions()]);
  // only shown where they do something: tint for the one-reagent palettes (not fleck or custom),
  // hue shape and offset for the fleck palettes
  const tintRows = el('div', {}, viewTint.row,
    rangeRow('tint low', 'tintLow', [-1, 1]),
    rangeRow('tint high', 'tintHigh', [-1, 2]),
    slider('tint mix', 'tintStrength', 0, 1, 0.01, 2));
  const hueRows = el('div', {},
    slider('hue shape', 'hueShape', 0.1, 4, 0.01, 2),
    slider('hue offset', 'hueOffset', 0, 1, 0.01, 2));
  // the shown reagent and its range: not for custom (each reagent has its own there)
  const showRows = el('div', {}, viewReagent.row, rangeRow('low', 'low', [-1, 1]), rangeRow('high', 'high', [-1, 2]),
    // (Dan: a fit here too, as the custom palette has)
    el('div', { class: 'buttons' }, button('Fit', () => actions.fitView(), 'low and high (and the tint\'s, if one\'s on) set to the field\'s own spread of the reagent shown: its 1st to 99th percentile')));
  syncers.push(() => {
    showRows.style.display = s.palette === 7 ? 'none' : '';
    const fleck = s.palette === 5 || s.palette === 6;
    tintRows.style.display = fleck || s.palette === 7 ? 'none' : '';
    hueRows.style.display = fleck ? '' : 'none';
  });

  // the custom palette's eyedropper pauses the sim while it's picking (and only then)
  let heldForDropper = false;
  const holdForDropper = (on: boolean) => {
    if (on && s.running) {
      heldForDropper = true;
      s.running = false;
    } else if (!on && heldForDropper) {
      heldForDropper = false;
      s.running = true;
    }
    sync();
  };

  // custom palette only: per reagent, on/off, colour, low, high, power (rebuilt for each rule)
  const customBox = el('div', {});
  const gradeRows = el('div', {}, slider('blend (s)', 'colourBlend', 0, 10, 0.1, 1),
    el('div', { class: 'checks' }, checkbox('wander', 'customWander', 'randomise the colours by themselves every so often (each blending in over blend)'),
      checkbox('true colours', 'customTrueColours', '🎲 picks colours as they\'ll show: the exponent pushes colours towards primaries (light blue comes out plain blue), and this undoes that for the colours 🎲 picks, so they come out lighter and softer (at each 🎲, for the exponent then)')),
    select('🎲 style', 'customStyle', () => [['soft', 'soft: hues and powers to suit'], ['clip', 'clip: as the fuzzer\'s clips']], actions.customStyleChanged).row,
    slider('every (s)', 'wanderEvery', 1, 60, 0.5, 1), slider('headroom', 'customHeadroom', 0, 2, 0.01, 2, undefined, () => rc.rule().view.customHeadroom ?? HEADROOM),
      select('fit', 'customFit', () => [[1, 'v1: follow the field'], [2, 'v2: + memory'], [3, 'v3: + memory, floors']]).row, slider('memory (s)', 'customMemory', 0, 120, 0.5, 1), slider('exponent', 'customGamma', 0.2, 4, 0.01, 2, undefined, () => rc.rule().view.customGamma ?? 2),
      slider('contrast', 'customContrast', 0.5, 3, 0.01, 2, undefined, () => rc.rule().view.customContrast ?? 1.2),
      slider('saturation', 'customSaturation', 0, 3, 0.01, 2, undefined, () => rc.rule().view.customSaturation ?? 1),
      slider('brightness', 'brightness', 0.05, 4, 0.01, 2, actions.brightnessChanged),
      checkbox('auto brightness', 'autoBright', 'set each new rule or scene\'s brightness by itself, a few seconds in and as it grows: brightened till its brightest parts are near full, or dimmed (to 0.4 at most) when most of it is bright, every 3 s through its first minute (3 at the most); moving brightness stops it for that one', actions.autoBrightChanged));
  let customKey = '';
  // (shown while any reagent is soloed)
  const soloOff = button('no solo', () => { s.custom.forEach((c) => delete c.solo); customRefresh(); }, 'untick every solo: back to all the reagents switched on');
  const toHex = (c: number[]) => '#' + c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
  const fillCustom = () => {
    const names = rc.rule().reagents;
    const key = names.join() + ':' + s.custom.length;
    if (key === customKey) return;
    customKey = key;
    const refreshers: (() => void)[] = [];
    const rows: Node[] = [];
    names.slice(0, MAX_REAGENTS).forEach((name, r) => {
      const ch = () => s.custom[r];
      if (!ch()) return;
      const on = el('input', { type: 'checkbox' });
      on.addEventListener('change', () => (ch().on = on.checked));
      const colour = el('button', { class: 'swatch', title: `${name}'s colour (its contribution at full strength)` });
      colour.addEventListener('click', () => openColourPicker(colour, ch().color, (c) => {
        ch().color = c;
        colour.style.background = toHex(c);
      }, holdForDropper));
      const lo = valueRow('Low', () => ch().low, (v) => (ch().low = v), [-1, 1], undefined, `${name}'s value that shows no colour`, () => 0);
      const hi = valueRow('High', () => ch().high, (v) => (ch().high = v), [0, 2], undefined, `${name}'s value that shows its full colour`, () => 1);
      const pw = valueRow('Power', () => ch().power, (v) => (ch().power = Math.max(0.05, v)), [0.1, 4], undefined, `${name}'s curve from low to high: above 1 shows only its peaks, below 1 lifts the faint parts`, () => 1);
      const auto = el('input', { type: 'checkbox' });
      auto.addEventListener('change', () => { ch().auto = auto.checked; });
      const solo = el('input', { type: 'checkbox' });
      solo.addEventListener('change', () => { ch().solo = solo.checked; customRefresh(); });
      const rev = el('input', { type: 'checkbox' }) as HTMLInputElement;
      rev.addEventListener('change', () => { ch().reverse = rev.checked; });
      const cyc = el('input', { type: 'checkbox' }) as HTMLInputElement;
      cyc.addEventListener('change', () => { ch().cyclic = cyc.checked; });
      refreshers.push(() => { on.checked = ch().on; auto.checked = !!ch().auto; solo.checked = !!ch().solo; rev.checked = !!ch().reverse; cyc.checked = !!ch().cyclic; colour.style.background = toHex(ch().color); lo.refresh(); hi.refresh(); pw.refresh(); });
      const fit = button('fit', () => actions.fitCustom(r), `fit ${name}'s low and high to the field (1st to 99th percentile)`);
      fit.classList.add('mini');
      rows.push(el('div', { class: 'custom-channel' }, el('label', { class: 'check' }, on, name), el('span', { class: 'custom-tools' }, el('label', { class: 'check mini-check', title: `show ${name} alone (with any other reagents soloed too, to compare them together), switched on or not; untick every solo to see them all again` }, solo, 'Solo'), el('label', { class: 'check mini-check', title: `reverse ${name}'s ramp: its full colour at low, none at high` }, rev, '⇄'), el('label', { class: 'check mini-check', title: `${name} is an angle (a phase): low to high is one full turn, the colour rising to full halfway and back, so there's no hard edge where it wraps round` }, cyc, '↻'), el('label', { class: 'check mini-check', title: `${name}'s low and high follow the field all the time, smoothly (1st to 99th percentile, eased over a second or so): for values that keep drifting` }, auto, 'Auto'), fit, colour)), lo.row, hi.row, pw.row);
    });
    customBox.replaceChildren(
      el('div', { class: 'buttons' },
        button('🎲 randomise', actions.randomiseCustom, 'new colours and powers for the reagents switched on: hues spread round the wheel, powers from each reagent\'s spread in the field'),
        button('enable all', () => { s.custom.slice(0, names.length).forEach((c) => c && (c.on = true)); customRefresh(); }, 'switch every reagent on'),
        soloOff,
        button('fit all', () => actions.fitCustom(), "set every reagent's low and high from the field: its 1st to 99th percentile")),
      gradeRows,
      ...rows);
    customRefresh = () => { refreshers.forEach((f) => f()); soloOff.style.display = s.custom.some((c) => c.solo) ? '' : 'none'; };
  };
  let customRefresh = () => {};
  syncers.push(() => {
    customBox.style.display = s.palette === 7 ? '' : 'none';
    if (s.palette !== 7) return;
    fillCustom();
    customRefresh();
  });

  // 🎨 (Dan): new custom colours with the ranges fitted to the field, shown only while the custom palette is
  function paintButton() {
    // (always there (Dan): from another palette it switches to custom first)
    const b = button('🎨', () => {
      if (s.palette !== 7) { s.palette = 7; sync(); }
      actions.customColours();
    }, 'new custom colours, each reagent\'s range fitted to the field first (switching to the custom palette)', true);
    return b;
  }
  function ruleLine() {
    const line = el('div', { class: 'rule-line' });
    line.addEventListener('click', () => actions.browse());
    // too long for the line: cut in the middle, both ends kept (Dan: a scene's name is often at its end)
    let full = '';
    const fit = () => {
      line.textContent = full;
      if (line.scrollWidth <= line.clientWidth || !line.clientWidth) return;
      let lo = 0, hi = full.length;
      while (lo < hi) {
        const k = (lo + hi + 1) >> 1;
        line.textContent = `${full.slice(0, Math.ceil(k / 2)).trimEnd()}…${full.slice(full.length - Math.floor(k / 2)).trimStart()}`;
        if (line.scrollWidth <= line.clientWidth) lo = k; else hi = k - 1;
      }
      line.textContent = `${full.slice(0, Math.ceil(lo / 2)).trimEnd()}…${full.slice(full.length - Math.floor(lo / 2)).trimStart()}`;
    };
    new ResizeObserver(fit).observe(line);
    syncers.push(() => {
      const id = rc.currentId(), text = rc.choices().find((x) => x.id === id)?.label ?? rc.rule().name;
      if (full !== text) { full = text; line.title = `${text}\n(click to find another)`; fit(); }
    });
    return line;
  }
  // ⏩: AFAP from any tab (Dan), as the Sim tab's button does, at its frame rate; a double-click turns auto AFAP on or
  // off (a tap waits out a double-click's 250 ms, so a double doesn't time twice first). Looks like any button till
  // pressed, pulses while timing, goes dark once done till something its measure depends on changes; yellow while auto
  // is on (Dan). (Drawn, not the emoji: Android's is an orange tile that can't take a colour)
  function afapButton() {
    const run = async () => {
      try { await actions.afap(); } finally { sync(); }
    };
    const b = el('button', { class: 'afap-btn', title: 'AFAP, as fast as possible: tries a few steps/frame on the running field and keeps as many as hold the frame rate set beside the Sim tab\'s AFAP; dark once done, till the rule, size or steps change · double-click: auto AFAP on or off (yellow while on: for each new rule, scene or size)' });
    b.innerHTML = '<svg viewBox="0 0 20 14" width="18" height="13" aria-hidden="true"><path d="M1 1.5 9.5 7 1 12.5Z M10 1.5 18.5 7 10 12.5Z" fill="currentColor"/></svg>';
    let tap = 0;
    b.addEventListener('click', () => {
      clearTimeout(tap);
      tap = window.setTimeout(() => { tap = 0; void run(); }, 250);
    });
    b.addEventListener('dblclick', () => {
      clearTimeout(tap);
      tap = 0;
      s.autoAfap = !s.autoAfap;
      try { localStorage.setItem('rdui.autoAfap', s.autoAfap ? '1' : ''); } catch { /* just this time */ }
      sync();
      if (s.autoAfap) void run();
    });
    syncers.push(() => {
      const st = actions.afapStatus();
      b.classList.toggle('auto', s.autoAfap);
      b.classList.toggle('busy', st === 'busy');
      b.classList.toggle('done', st === 'done');
      b.disabled = st === 'busy';
    });
    return b;
  }
  // ↶ ↷, after 🎲 (greyed when there's nothing to go back or forward to)
  function undoButtons() {
    const u = button('↶', () => actions.undo(), 'undo: the rule, its parameters and the view as they were before the last change (a roll, a rule picked, a slider…) · Ctrl+Z', true);
    const r = button('↷', () => actions.redo(), 'redo · Ctrl+Shift+Z', true);
    u.classList.add('undo-btns');
    r.classList.add('undo-btns');
    syncers.push(() => { const [a, b] = actions.canUndo(); u.disabled = !a; r.disabled = !b; });
    return [u, r];
  }
  // 🎲: a tap rolls; a double-click or long-press opens the menu of what to roll (Dan). (A tap waits out a double-click's
  // 250 ms, so a double doesn't roll twice first.)
  function diceButton() {
    const b = el('button', { title: 'roll the dice: new colours, or whatever its menu has ticked · double-click or long-press: choose what to randomise' }, '🎲');
    let tap = 0, press = 0, pressed = false;
    b.addEventListener('pointerdown', () => {
      pressed = false;
      press = window.setTimeout(() => { pressed = true; clearTimeout(tap); tap = 0; actions.dice(true); }, 500);
    });
    for (const t of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(t, () => clearTimeout(press));
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      if (pressed) { pressed = false; return; }
      if (tap) { clearTimeout(tap); tap = 0; actions.dice(true); return; }
      tap = window.setTimeout(() => { tap = 0; actions.dice(); }, 250);
    });
    return b;
  }
  const thumbBtn = button('📷', () => actions.thumbnail(), 'make this the picker\'s thumbnail for the rule or scene running: the view as it is now, kept in this browser and downloaded too (for public/thumbs, to ship with rdui)');
  const importBtn = button('Import…', actions.importRule, 'load a Ready formula pattern (.vti) or a saved rdui rule (.json)');
  // feature size: ¼–1 for any rule, up to 4 where the rule's diffusion is exact (stable at any size)
  // shown while a saved scene is loaded
  const deleteSceneBtn = button('Delete saved scene', actions.deleteSavedScene, 'remove the current ★ scene from this browser');
  syncers.push(() => (deleteSceneBtn.style.display = rc.currentId().startsWith('saved:') ? '' : 'none'));
  const featureSel = select('feature size', 'featureSize', () => [
    [0.125, '⅛'], [0.25, '¼'], [0.5, '½'], [1, '1×'], ...(rc.bigFeatures() ? [[2, '2×'], [4, '4×']] as [number, string][] : [[2, '2× (4× slower)'], [4, '4× (16× slower)']] as [number, string][]),
  ], actions.setFeatureSize);

  root.append(
    el('header', {}, Object.assign(el('h1', { class: 'about-link', title: 'about rdui: what it is, its licence, source code and credits' }, 'rdui'), { onclick: () => showAbout() }), sourceLink(),
      el('span', { class: 'sub' }, 'reaction-diffusion sandbox'), el('span', { class: 'sub build' }, el('span', { class: 'fps', title: 'frames drawn per second (the stats line, in the View section, has more)' })),
      // (Dan: the rule or scene running, in a line of its own, cut to fit; the build is in About)
      ruleLine(),
      // (Dan: the always-there buttons on a row of their own, find among them)
      el('div', { class: 'header-btns' },
        button('🔍', () => actions.browse(), 'find a rule, scene or Ready file: every rule and scene as thumbnails, with a find box (/)'), diceButton(), paintButton(), headRun, afapButton(), button('⟲', () => actions.restart(), 'restart: start this rule or scene over'), button('⛶', () => actions.toggleUI(), 'hide the panel: just the sim, fullscreen · H (Back or Esc returns)'),
      Object.assign(button('', () => actions.toggleUI('fill'), 'hide the panel and fill the screen with the sim (cropped, no black bars) · Back or Esc returns'), { className: 'narrow', innerHTML: '<span>⛶</span>' }),
        // (Dan: a link to the docs, a tutorial/demo mode and a gallery; here, as the subtitle's line ran out of room;
        // at the row's end, 🔍 first again (Dan))
        Object.assign(el('button', { class: 'gallery-btn', title: 'the gallery: interesting patterns, a few minutes each, some painted or opened up as they go' }, '🖼️'), { onclick: () => gallery() }),
        Object.assign(el('button', { class: 'tour-btn', title: 'the tour: a quick walk round the app, showing each part live' }, '🧭'), { onclick: () => tour() }),
        Object.assign(el('a', { class: 'guide-link', href: 'guide.html', target: '_blank', rel: 'noopener', title: 'the guide: how to use rdui, every tool and key' }, '📖'), {}))),
    section('Tool', toolRow, toolHint,
      // (Dan: tick on and off what each tool paints, kept per rule)
      // (undo and redo here, off the top row (Dan))
      el('div', { class: 'buttons' }, ...undoButtons(), button('Configure paint…', () => actions.configurePaint(), 'which reagents and painted parameters each tool touches (Seed, Erase, Params, Smooth), kept in this browser for this rule, with a reset'),
        // (moved here from the top row for ⏩ (Dan))
        button('◧ Live analysis', () => actions.toggleUI('split'), 'hide the panel: the sim and live analysis (a phase plot, histograms, history) side by side, or stacked on a phone · Back or Esc returns', true)),
      wallBoxes,
      // past 80 by dragging on or typing: a brush bigger than the field covers all of it
      logSlider('brush %', 'brushPct', 0.1, 50, 1000, () => defaultSettings().brushPct),
      strengthRow(),
      slider('hardness', 'hardness', 0, 1, 0.01, 2),
      shapeRows(),
      select('shape', 'brushShape', () => [['free', 'freehand'], ['line', 'line (press, drag to the end)'], ['circle', 'circle (press the centre, drag out)']]).row,
      paintBody,
    ),
    section('Rule', el('div', { class: 'rule-row' }, familySel, thumbBtn, importBtn), el('div', { class: 'rule-row' }, ruleSel), el('div', { class: 'rule-row' }, sceneSel),
      checkbox('newest first', 'menuNewest', 'list each family\'s rules, and each rule\'s scenes, newest first (untick for oldest first)', fillRules), ruleBody),
    section('Simulation',
      el('div', { class: 'buttons' }, runBtn, button('Step', actions.stepOnce, '.'), button('Restart', actions.restart, 'start the rule or scene over from scratch: its own parameters, opening, paint and stamps (Reset keeps your parameters)'), button('Clear chem', actions.clearChemistry, 'C')),
      stepsSlider(() => rc.rule().view.stepsPerFrame ?? defaultSettings().stepsPerFrame), // the rule's own speed, else the app's
      slider('GPU share', 'gpuShare', 0.1, 1, 0.05, 2),
      checkbox('rules set steps/frame', 'ruleSpeed', 'untick to keep your own steps/frame when you load a rule or scene (e.g. to watch a fast one start slowly)'),
      // (and a rule's own size if it's none of these: Nested bubbles' 384 showed an empty box (Dan))
      select('grid', 'gridSize', () => [...new Set([128, 256, 512, 1024, 2048, s.gridSize])].sort((a, b) => a - b).map((v) => [v, `${v}²`] as [number, string]), () => actions.resize(s.gridSize)).row,
      // (Dan)
      checkbox('rules set res', 'ruleSize', 'untick to keep this grid size when you load a rule or Collection preset (scenes still bring their own, being laid out for it)'),
      select('resolution', 'resScale', () => [[1, 'full'], [0.5, '½'], [0.25, '¼'], [0.125, '⅛']], () => actions.resize(s.gridSize)).row,
      smallGridHint,
      featureSel.row,
      el('div', { class: 'buttons' },
        button('Save field…', actions.saveField, 'download the rule, params, walls, chemistry and probes · ctrl+S'),
        button('Load field…', actions.loadField, 'ctrl+O'),
      ),
      el('div', { class: 'buttons' },
        button('Save scene…', actions.saveScene, 'keep the whole field as it is now (chemistry, walls, painted params, probes, view) as a scene in this browser: Rules menu, ★ under its family'),
        deleteSceneBtn,
      ),
    ),
    section('View',
      palettePicker(),
      select('mode', 'viewMode', () => [['reagent', 'reagent'], ['outlines', 'reagent + param outlines'], ['params', 'parameter map']]).row,
      el('div', { class: 'checks' }, showWallsBox(), checkbox('show painted', 'showParamMix', 'show the painted tracks, sensors and sources a rule colours in (custom palette; only rules that ask for it)', sync), checkbox('show stats', 'showStats', 'show the stats line over the sim (fps, steps/s, size, rule, and the values under the pointer); never shown fullscreen')),
      showRows,
      tintRows,
      hueRows,
      fleckRows,
      customBox,
    ),
    ...extraSections,
    el('footer', {}, el('p', { class: 'hint' },
      '1–7 tools · [ ] radius · space run/pause · . step · F fill · R reset · C clear · V cycle reagent · T cycle tint · H hide panel · right-click alt action · Esc cancel · hold the middle button on a slider (or long-press it) for a value ladder: up/down picks the step, left/right drags')),
  );

  // the stamps in the Tool tab under the tools, shown with the Stamp and Capture tools (Dan: there when the Stamp tool's
  // picked); the probes at the end of the Tool tab (drawn with the Probe tool, read while using any)
  const byTitle = (t: string) => [...root.querySelectorAll<HTMLElement>(':scope > section')].find((sec) => sec.querySelector(':scope > h2')?.textContent === t);
  for (const part of ['Stamps', 'Probes']) {
    const sec = byTitle(part), host = byTitle('Tool');
    if (!sec || !host) continue;
    sec.querySelector(':scope > h2')!.remove();
    const sub = el('div', { class: 'subsection' }, el('h3', {}, part), ...sec.childNodes);
    if (part === 'Stamps') {
      toolHint.after(sub);
      // the soliton maker, over the stamps, with the Stamp tool on a rule its solitons fit (the stamps hide while it's on)
      const sizes = solitonSizes();
      const sizeSel = el('select', {}, ...sizes.map((z, i) => el('option', { value: String(i) }, z.label))) as HTMLSelectElement;
      sizeSel.addEventListener('change', () => { s.solSize = Number(sizeSel.value); sync(); });
      syncers.push(() => (sizeSel.value = String(Math.min(s.solSize, sizes.length - 1))));
      const speedOut = el('span', { class: 'hint' });
      // speed: a soft limit (Dan): the slider to 1.2, more by typing or the ladder, to 2.5 (lab/nls-speeds.ts: whole to 2.5;
      // at 3, near the grid's limit of π, its peak falls to a third)
      const speedRow = valueRow('Speed', () => s.solSpeed, (v) => { s.solSpeed = Math.min(2.5, Math.max(0, v)); sync(); }, [0, 1.2], undefined,
        'how fast: the kick, in radians of phase per cell (the slider goes to 1.2; type more, or use the ladder, up to 2.5)', () => 0.15);
      syncers.push(speedRow.refresh);
      // heading: snaps to every 45° within 5° of it (Dan: easy to get 45, 90, 180), ticks marking them
      const headingRow = slider('heading', 'solHeading', 0, 360, 1, 0, () => {
        const snap = Math.round(s.solHeading / 45) * 45;
        if (Math.abs(s.solHeading - snap) <= 5) s.solHeading = snap % 360;
      });
      const ticks = el('datalist', { id: 'sol-heading-ticks' }, ...[0, 45, 90, 135, 180, 225, 270, 315, 360].map((v) => el('option', { value: String(v) })));
      headingRow.append(ticks);
      headingRow.querySelector('input')!.setAttribute('list', 'sol-heading-ticks');
      syncers.push(() => (speedOut.textContent = `${(0.288 * s.solSpeed).toFixed(3)} cells/step at the default timestep`));
      // what it makes (Dan): one, a breather, or a pair, each with its own rows
      const kind = select('make', 'solKind', () => [['single', 'one soliton'], ['breather', 'a breather (two on one spot)'], ['pair', 'a pair']]);
      // (the second soliton: another of the sizes, faint by default; on the standard size it breathes for good)
      const breatheWith = select('with', 'solBreatheWith', () => sizes.map((z, i) => [i, `${z.label}, on the same spot`] as [number, string]));
      const breatherRows = el('div', {}, breatheWith.row, slider('breathing', 'solBreathe', 0.1, 1, 0.01, 2),
        el('p', { class: 'hint' }, 'Two solitons of different sizes on one spot beat against each other. On the standard size it breathes for good, about every 340 steps; lighter ones breathe slower, then settle.'));
      const motion = select('motion', 'solMotion', () => [['still', 'still, side by side'], ['together', 'travelling together'], ['headon', 'head-on'], ['spiral', 'spiralling round']]);
      const pairRows = el('div', {}, motion.row,
        slider('gap (cells)', 'solGap', 8, 120, 1, 0),
        slider('phase apart (π)', 'solPairPhase', 0, 2, 0.01, 2),
        el('p', { class: 'hint' }, 'In phase (0) they pull together; half a turn out (1) they push apart; in between, power flows from one to the other.'));
      syncers.push(() => {
        breatherRows.style.display = s.solKind === 'breather' ? '' : 'none';
        pairRows.style.display = s.solKind === 'pair' ? '' : 'none';
      });
      const maker = el('div', { class: 'subsection soliton-maker' },
        checkbox('soliton maker', 'solitonMaker', 'stamp a soliton made to order: its size, speed, phase and heading set here (Q/E turn the heading 15°), rather than one of the fixed stamps'),
        el('div', { class: 'maker-body' },
          kind.row,
          el('label', { class: 'row' }, el('span', {}, 'Size'), sizeSel),
          speedRow.row, speedOut,
          headingRow,
          slider('phase (π)', 'solPhase', 0, 2, 0.01, 2),
          breatherRows, pairRows));
      const fitsRule = () => { const r = rc.rule().reagents.join(); return sizes.some((z) => z.stamp.reagents.join() === r); };
      sub.before(maker);
      syncers.push(() => {
        const on = s.tool === 'stamp' && fitsRule();
        maker.style.display = on ? '' : 'none';
        (maker.querySelector('.maker-body') as HTMLElement).style.display = s.solitonMaker ? '' : 'none';
        if (on && s.solitonMaker) sub.style.display = 'none';
      });
      syncers.push(() => (sub.style.display = (s.tool === 'stamp' && !(s.solitonMaker && fitsRule())) || s.tool === 'capture' ? '' : 'none'));
    } else host.append(sub);
    sec.remove();
  }

  // the sections as tabs under the header: one at a time, the last one chosen remembered
  const TAB_KEY = 'rdui.panelTab';
  const sections = [...root.querySelectorAll<HTMLElement>(':scope > section')];
  const names = sections.map((sec) => sec.querySelector('h2')?.textContent ?? '');
  let current = names.includes('Rule') ? 'Rule' : names[0];
  try {
    // (the tabs the stamps and probes had: theirs now)
    const t = ({ Stamps: 'Rule', Probes: 'Tool' } as Record<string, string>)[localStorage.getItem(TAB_KEY) ?? ''] ?? localStorage.getItem(TAB_KEY);
    if (t && names.includes(t)) current = t;
  } catch { /* no storage */ }
  // (short labels, so they fit one row on a phone)
  const SHORT: Record<string, string> = { Simulation: 'Sim', Record: 'Rec' };
  const tabButtons = names.map((n) => button(SHORT[n] ?? n, () => showTab(n), `show ${n}`));
  // the tabs in this order (the sections' own order otherwise), the first shown until another is chosen
  const ORDER = ['Rule', 'View', 'Simulation', 'Tool', 'Record'];
  const rank = (n: string) => (ORDER.includes(n) ? ORDER.indexOf(n) : ORDER.length);
  const tabBar = el('nav', { class: 'tabs' }, ...tabButtons.map((b, i) => ({ b, i })).sort((p, q) => rank(names[p.i]) - rank(names[q.i]) || p.i - q.i).map(({ b }) => b));
  // the header and the tabs stay at the top as the panel scrolls
  const header = root.querySelector<HTMLElement>(':scope > header');
  if (header) {
    const top = el('div', { class: 'panel-top' });
    header.before(top);
    top.append(header, tabBar);
  }
  else root.prepend(tabBar);
  function showTab(n: string) {
    current = n;
    try { localStorage.setItem(TAB_KEY, n); } catch { /* no storage */ }
    sections.forEach((sec, i) => (sec.style.display = names[i] === n ? '' : 'none'));
    tabButtons.forEach((b, i) => b.classList.toggle('active', names[i] === n));
    root.scrollTop = 0;
  }
  showTab(current);
  function tour() {
    startTour(host());
  }
  function gallery() {
    startGallery({ ...host(), tool: () => s.tool, toggleUI: (mode) => actions.toggleUI(mode), onTrouble: (f) => actions.onTrouble(f),
      useSize: (n) => actions.useSize(n), steps: (n) => { actions.holdSteps(n); sync(); },
      feedWalls: (on) => { const was = s.wallsFeed; if (on !== undefined) { s.wallsFeed = on; sync(); } return was; },
      windowDemo: (op) => actions.windowDemo(op),
      customLook: (on, dim) => actions.customLook(on, dim),
      paramStroke: (...a) => actions.paramStroke(...a), fillWith: (v) => actions.fillWith(v),
      // (as 🎨 does: the custom palette, new colours, each reagent's range fitted to the field)
      fitColours: () => { if (s.palette !== 7) { s.palette = 7; sync(); } actions.customColours(); } });
  }
  function host(): TourHost {
    return ({
      showTab,
      setTool: (id) => { actions.useTool(id); sync(); },
      setRunning: (on) => { if (s.running !== on) { s.running = on; sync(); } },
      demoStroke: (x0, y0, x1, y1, erase) => actions.demoStroke(x0, y0, x1, y1, erase),
      currentRule: () => actions.currentRule(),
      everything: () => actions.everything(),
      useRule: (id) => actions.useRule(id),
      dice: () => actions.dice(),
      diceWith: (o) => actions.diceWith(o),
      keep: () => actions.keep(),
      brush: (pct) => { if (pct !== undefined) { s.brushPct = pct; sync(); } return s.brushPct; },
    });
  }

  rebuildRule();
  return { sync, rebuildRule };
}

/**
 * The small (kill → x, feed ↑ y) map in the panel: the simulated map dimmed
 * behind presets and the brush/background markers. Pressing picks and shows a
 * magnifier for fine dragging (fkmap.ts).
 */
function buildFKPad(s: Settings, background: () => Record<string, number>, set: (F: number, k: number) => void) {
  const W = 260;
  const H = 170;
  const dpr = window.devicePixelRatio || 1;
  const canvas = el('canvas', { class: 'fkpad', title: 'hold to magnify the map about the current feed (y) and kill (x); drag to move them finely' });
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d')!;
  const frame = mapFrame(W, H);

  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawMap(ctx, frame, { dim: 0.55, big: false, guides: true });
    drawMarkers(ctx, frame, s, background());
  }
  onMapLoaded(draw);

  // Press: show the magnifier about the current value (wherever the press is:
  // nothing changes yet); drag: move the value at the magnifier's scale (fine
  // control); lift: the magnifier goes. The big map picks values directly. A touch
  // has to be held still for HOLD_MS first, so swiping over the pad still
  // scrolls the panel; a mouse press engages at once.
  const HOLD_MS = 300;
  const SLOP = 8;
  let drag: { x: number; y: number; F: number; k: number; loupe: ReturnType<typeof openLoupe> } | null = null;
  let pending: { id: number; x: number; y: number; timer: number } | null = null;
  const cancelPending = () => {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  };
  const end = () => {
    cancelPending();
    drag?.loupe.close();
    drag = null;
  };
  const engage = (id: number, x: number, y: number) => {
    pending = null;
    canvas.setPointerCapture(id);
    const cur = s.fkTarget === 'background' ? background() : s.paint;
    drag = { x, y, F: cur.F, k: cur.k, loupe: openLoupe(s, background) };
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return engage(e.pointerId, e.clientX, e.clientY);
    cancelPending();
    const { pointerId: id, clientX: x, clientY: y } = e;
    pending = { id, x, y, timer: window.setTimeout(() => {
      navigator.vibrate?.(15);
      engage(id, x, y);
    }, HOLD_MS) };
  });
  // once engaged, the drag belongs to the map, not the panel's scroll
  canvas.addEventListener('touchmove', (e) => drag && e.cancelable && e.preventDefault(), { passive: false });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointermove', (e) => {
    if (pending && Math.hypot(e.clientX - pending.x, e.clientY - pending.y) > SLOP) cancelPending();
    if (!drag) return;
    const r = canvas.getBoundingClientRect();
    const dk = ((e.clientX - drag.x) / r.width) * (K_RANGE[1] - K_RANGE[0]) / LOUPE_ZOOM;
    const dF = (-(e.clientY - drag.y) / r.height) * (F_RANGE[1] - F_RANGE[0]) / LOUPE_ZOOM;
    const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(Math.max(v, lo), hi);
    set(clamp(drag.F + dF, F_RANGE), clamp(drag.k + dk, K_RANGE));
    drag.loupe.draw();
  });
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  return { canvas, draw };
}
