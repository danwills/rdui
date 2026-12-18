import './style.css';
import { recordSection, renderStill, stillPixels } from './record';
import { inPageTooltips } from './tooltip';
import { FUZZ_FINDS } from './fuzz-finds';
import { Simulation, stableAtAnySpacing, BrushMode, type BrushStroke, type CustomChannel, type ViewOptions } from './sim';
import { buildPanel, defaultSettings, el, fleckGainFor, fmt, HEADROOM, HUE_DEFAULTS, hueOffsetFor, menuTitle, onPhone, TOOLS, type RuleChoice, type Settings } from './ui';
import { ProbeSet, type Rect } from './probes';
import { StampLibrary, newStampId, stampThumbnail, transformStamp, type Stamp } from './stamps';
import { Overlay, type Ghost } from './overlay';
import { stampSection, probeSection } from './panels';
import { encodeSnapshot, decodeSnapshot, download, pickFile } from './snapshot';
import {
  BUILTIN_RULES, MAX_REAGENTS, RULE_FAMILIES, RULE_GROUPS, GRAY_SCOTT, RuleError, compileRule, defaultGlobals, initialField, layoutOf, remapCells,
  type CompiledRule, type RuleDef,
} from './rule';
import { BUNDLED_PATTERNS, importReady, loadBundled } from './ready';
import { SCENES, type Scene } from './scenes';
import { UserRules } from './userRules';
import { SavedScenes } from './saved-scenes';
import { openExplorerPanel } from './explorer';
import { openCollection, presetImport, presetStart } from './collection';
import { openPicker, thumbName } from './picker';
import { openDiceMenu, diceOptions, type DiceOptions } from './dice';
import { PALETTES } from './palettes';
import ADDED from './added.json';
import { FAMILY_PICKS } from './family-picks';
import { loadPaintCfg, openPaintMenu, savePaintCfg, seedDefault } from './paintcfg';
import { noGpuPage, softwareAdapter, softwareGpuNote, gpuSpeedTest } from './gpuhelp';
import { startAnalysis } from './analysis';
import { viewColour } from './palettes';
import { STARTER_STAMPS, boostStamp, compositeOnto, stampBackground, makeSoliton, makeSolitonPair, makeBreather, solitonSizes } from './stamps';

/** An OKLCH colour (lightness 0-1, chroma, hue in turns) as sRGB 0-1, scaled down to fit if it's out of gamut. */
function oklchToRgb(L: number, C: number, h: number): [number, number, number] {
  const a = C * Math.cos(2 * Math.PI * h), b = C * Math.sin(2 * Math.PI * h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, q = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * q, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * q, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * q];
  const srgb = lin.map((x) => { x = Math.max(0, x); return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055; });
  const top = Math.max(1, ...srgb);
  return srgb.map((x) => x / top) as [number, number, number];
}

/**
 * The custom palette's starting point: every reagent on (untick the ones that only wash it out). Up to
 * three get orange, cyan and green; more get hues spread round the wheel, dimmed by how many are summed
 * so they don't burn out to white. Low and high are fitted to the field once it has some structure.
 * A rule's view can name reagents to start off (customOff: helpers and hidden fields, like a lava lamp's heat).
 */
function defaultCustom(reagents: string[], off: string[] = [], auto = false, cyclic: Record<string, [number, number]> = {}): CustomChannel[] {
  const colours: [number, number, number][] = [[1, 0.55, 0.2], [0.2, 0.75, 1], [0.6, 1, 0.3]];
  const m = Math.min(reagents.length, MAX_REAGENTS), dim = Math.min(1, 2.2 / m);
  return Array.from({ length: m }, (_, r) => ({
    on: !off.includes(reagents[r]), low: 0, high: 1, power: 1, ...(auto ? { auto } : {}),
    // (an angle (Ready's Orbits' phase): its one turn as the range, the ramp wrapping round it)
    ...(cyclic[reagents[r]] ? { cyclic: true, low: cyclic[reagents[r]][0], high: cyclic[reagents[r]][1] } : {}),
    color: m <= 3 ? colours[r] : oklchToRgb(0.72, 0.15, 0.08 + r / m).map((x) => x * dim) as [number, number, number],
  }));
}

const RECT_TOOLS = new Set(['capture', 'probe']);
const PROBE_SAMPLE_EVERY = 3; // frames

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** Field contents in some layout, to be remapped by name into the current one. */
interface FieldData {
  state: Float32Array;
  params: Float32Array;
  reagents: string[];
  paramNames: string[];
  S: number;
  P: number;
}

interface ApplyOptions {
  globals?: Record<string, number>;
  size?: { width: number; height: number };
  /** 'initial' = run the rule's generator; 'carry' = keep the current field; or explicit data. */
  field: 'initial' | 'carry' | FieldData;
  /** Per-reagent starting images (y-down), overriding the generator. */
  image?: Float32Array[];
  /** Keep the current view settings (used when only paintability changes). */
  keepView?: boolean;
  id?: string;
  warnings?: string[];
  /** Run at `size` whatever the resolution setting (scenes laid out cell by cell: stamps, eaters). */
  exact?: boolean;
}

async function init() {
  inPageTooltips();
  const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
  const overlayCanvas = document.querySelector<HTMLCanvasElement>('#overlay')!;
  const stage = document.querySelector<HTMLElement>('#stage')!;
  const app = document.querySelector<HTMLElement>('#app')!;
  const readout = document.querySelector<HTMLElement>('#readout')!;
  const panel = document.querySelector<HTMLElement>('#panel')!;

  // (no WebGPU: help getting it, for this system; gpuhelp.ts)
  let gotAdapter: GPUAdapter | null = null, gotDevice: GPUDevice | null = null, why = '';
  splash('asking for the GPU…');
  try {
    gotAdapter = (await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })) ?? null;
    if (gotAdapter) gotDevice = await gotAdapter.requestDevice();
  } catch (e) { why = (e as Error).message; }
  if (!gotAdapter || !gotDevice) {
    stage.replaceChildren(noGpuPage(why || (!navigator.gpu ? 'it has no WebGPU, or it\'s switched off' : 'it found no graphics adapter to use')));
    splash(null);
    return;
  }
  const adapter = gotAdapter, device = gotDevice;
  splash('starting the simulation…');
  // A lost device (a phone short of memory takes it back: Dan's, Android killing apps the moment before) can't be got
  // back by this page's objects: the page reloads itself onto the same rule, unless it did that under 30 s ago (a loop)
  let deviceLost = false;
  const restartOn = (id: string) => {
    history.replaceState(null, '', `#rule=${encodeURIComponent(id)}`);
    setTimeout(() => location.reload(), 600);
  };
  device.lost.then((info) => {
    deviceLost = true;
    console.error(`GPU device lost (${info.reason}):`, info.message);
    if (info.reason === 'destroyed') return;
    let last = 0;
    try { last = Number(sessionStorage.getItem('rdui-lost-reload') ?? 0); sessionStorage.setItem('rdui-lost-reload', String(Date.now())); } catch { /* (no storage: one try) */ }
    // onto the last rule that loaded, rather than a #rule= link it was opened by; lost again within 30 s, that rule's
    // too much for the device just now: plain Gray-Scott, light anywhere (Dan: the phone kept coming back to Mud cracks
    // 12, losing it again, and then no other rule would load)
    const again = Date.now() - last < 30000;
    let id = 'builtin:0';
    try { if (!again) id = localStorage.getItem(LAST_RULE_KEY) || id; } catch { /* (Gray-Scott) */ }
    readout.textContent = 'GPU device lost — restarting…';
    splash(again ? 'the GPU dropped this page again: restarting on plain Gray-Scott…' : 'the GPU dropped this page (low on memory?): restarting…');
    restartOn(id);
  });
  device.addEventListener('uncapturederror', (e) => console.error((e as GPUUncapturedErrorEvent).error.message));

  const ctx = canvas.getContext('webgpu')!;
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });

  const s: Settings = defaultSettings();
  // the brush's radius in cells: its percent of the field's width
  const brushCells = () => (s.brushPct / 100) * sim.width;
  // the brush a step bigger or smaller (×1.15), kept to 3 figures, between 0.05% and 1000%
  const brushStep = (k: number) => +Math.min(1000, Math.max(0.05, s.brushPct * k)).toPrecision(3);

  // --- rule state
  let rule: RuleDef = clone(GRAY_SCOTT);
  let ruleId = 'builtin:0';
  const LAST_RULE_KEY = 'rdui.lastRule';
  let warnings: string[] = [];
  let note = ''; // shown under the rule picker (scene description)
  let globals: Record<string, number> = defaultGlobals(rule);
  for (const n of rule.paintable) s.paint[n] = globals[n];
  s.custom = defaultCustom(rule.reagents, rule.view.customOff, rule.view.customAuto, rule.view.customCyclic);
  let customFor = ''; // the rule or scene the custom palette was set up for
  // the last session's settings (all but running), rule and its parameters, kept in this browser: everything but the field
  const SESSION_KEY = 'rdui.session';
  // (defaults: the rule's own values when saved, so a value whose default has changed since isn't brought back)
  type Session = { ruleId: string; settings: Partial<Settings>; globals: Record<string, number>; defaults?: Record<string, number> };
  let session: Session | null = null;
  try {
    session = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
  } catch {
    // storage blocked or garbled: start afresh
  }
  // (brush sizes kept in cells before they were a percent of the field's width (Dan): taken on the grid they were set on)
  if (session?.settings) {
    type Old = Partial<Settings> & { radius?: number };
    const o = session.settings as Old, grid = typeof o.gridSize === 'number' ? o.gridSize : 512;
    const pct = (r: number) => +Math.min(1000, Math.max(0.05, (100 * r) / grid)).toPrecision(3);
    if (typeof o.radius === 'number' && o.brushPct === undefined) o.brushPct = pct(o.radius);
    delete o.radius;
    for (const b of Object.values(o.toolBrush ?? {}) as { brushPct?: number; radius?: number }[]) {
      if (typeof b.radius === 'number' && b.brushPct === undefined) b.brushPct = pct(b.radius);
      delete b.radius;
    }
    // (a tool's brush left huge by the Gallery before it put them back (Dan: radius like 718): back to the default)
    for (const b of Object.values(o.toolBrush ?? {}) as { brushPct?: number }[]) if ((b.brushPct ?? 0) > 300) b.brushPct = defaultSettings().brushPct;
    if ((o.brushPct ?? 0) > 300) o.brushPct = defaultSettings().brushPct;
  }
  const sessionSettings = () => {
    const { running: _, ...rest } = s;
    return rest;
  };
  if (session?.settings) {
    const defs = defaultSettings();
    // a phone's GPU share remembered at the old default (0.75) takes the phone's own (all of it)
    if (session.settings.gpuShare === 0.75) session.settings.gpuShare = defs.gpuShare;
    // only known keys of the right type (a setting renamed since is left at its default)
    for (const [k, v] of Object.entries(session.settings)) if (k in defs && k !== 'running' && typeof v === typeof (defs as unknown as Record<string, unknown>)[k]) (s as unknown as Record<string, unknown>)[k] = v;
    // (and a tool since taken away, back to the default: Move and Shape, made the Window tool, broke the start (Dan))
    if (!TOOLS.some((t) => t.id === s.tool)) s.tool = defs.tool;
  }
  let sessionSaved = '';
  let sessionT = 0;
  function saveSession() {
    const json = JSON.stringify({ ruleId, settings: sessionSettings(), globals, defaults: defaultGlobals(rule) } satisfies Session);
    if (json === sessionSaved) return;
    sessionSaved = json;
    try {
      localStorage.setItem(SESSION_KEY, json);
    } catch {
      // storage blocked: nothing is remembered
    }
  }
  addEventListener('pagehide', saveSession);
  // the custom palette as shown: eases toward s.custom over about s.colourBlend seconds
  let shownCustom: CustomChannel[] = structuredClone(s.custom);
  let shownGrade = [s.customContrast, s.customSaturation, s.customGamma];
  let colourEasing = false, rangesMoving = false;
  let blendT = performance.now();
  let wanderT = performance.now(); // when wander last randomised
  // and once first fitted, one randomise (new colours and powers): the default look
  let customAutoRandomise = true;
  /*
   * Custom palette ranges that follow the field. Each channel can have a target low/high that its range eases toward
   * (span in log, so a range shrinking from 1 to 1e-7 glides), written by: a channel's auto, which refits it a few times
   * a second for good; a randomise (🎲); and, after its channels are set up afresh, settling: every channel follows the
   * field until the ranges stop moving (under SETTLE_RATE of their span per second, over SETTLE_WINDOW), then holds.
   * Low or high changed by anything else (a slider, Fit) drops the target, and stops that channel settling.
   * Followed ranges have a memory (customMemory, seconds): the target widens at once to take in the field's new extremes
   * but shrinks back towards the field's own range only over that long, so a field that comes and goes in cycles (the
   * mud cracks' weather) keeps steady colours instead of the fit chasing every swing. This is fit v2 (customFit); v1
   * follows the field as it is, and v3 adds the rule's fit floors (see floored).
   */
  const FIT_EVERY = 250, FIT_TAU = 1.2, SETTLE_WINDOW = 2, SETTLE_RATE = 0.05, SETTLE_MAX = 60;
  let fits: { target?: [number, number]; wrote?: [number, number]; touched?: boolean; held?: { lo: number; hi: number; t: number } }[] = [];
  let settle: { t0: number; hist: { t: number; v: ([number, number] | null)[] }[]; rate: number; worst?: string; end?: string } | null = { t0: performance.now(), hist: [], rate: Infinity };
  let fitBusy = false, fitT = 0, fitEaseT = performance.now(), rangeSyncT = 0;
  let compiled: CompiledRule = compileRule(rule);
  let sim = new Simulation(device, format, s.gridSize, s.gridSize, compiled);
  // the field's full-resolution size; the sim runs at full × s.resScale. Separately,
  // feature size sets the grid spacing (cellScale = 1/featureSize): features, seeds
  // and the brush grow with it (so resolution ½ + feature size ½ shows the same picture)
  let full = { width: s.gridSize, height: s.gridSize };
  let cellScale = 1;
  // outline colours by rank: traps take gamma's (orange) slot once one has been drawn
  let trapsDrawn = false;

  const probes = new ProbeSet(device);
  const stamps = new StampLibrary();
  s.stampId = stamps.stamps[0]?.id ?? null;
  const overlay = new Overlay(overlayCanvas);

  const strokes: BrushStroke[] = []; // resolved at input time so later tool changes don't affect them
  let pendingSteps = 0;
  let lastFrameT = performance.now(), stepCarry = 0;
  // sharing the GPU: one frame's work in flight at a time, and the steps scaled by `throttle` so the GPU is busy with
  // ours (submit to done, which counts others' work queued ahead too) for at most gpuShare of the time
  const phone = onPhone();
  let inFlight = 0, busySince = 0, lastDone = 0, busyMs = 0, stepMs = 0, stepMsSim: unknown = null, busyT = performance.now(), throttle = 1, gpuUse = 0;
  // (off when easing the steps right down didn't bring the GPU under its share: the time isn't the steps'. Firefox takes
  // ~90 ms to draw and show each frame, with almost no steps: eased for that, the field all but stopped (Dan). Back on
  // with each new start)
  let easeHelps = true;
  // (and told quickly, under the splash: a second in, if over the share, the steps cut straight to a tenth for half a
  // second; still over, easing them doesn't help)
  let easeProbe: 'wait' | 'probing' | 'done' = 'wait', easeT = performance.now(), easeWas = 1;
  /** As fast as possible: time k steps alone on the GPU (submitted and waited for, the best of two), doubling k till a
   *  batch takes long enough (40 ms) that a submit's fixed cost and the timing's jitter (a few ms on a phone) are small
   *  beside it, or till it's clearly fast enough (even counting all that as steps, the cap of steps fits a frame);
   *  steps/frame set to as many as fill 70% of a frame at s.afapFps, and the GPU share to 98%. They're real steps:
   *  the field runs on a little. (Comparing two short batches instead, as before, read 3-17x slow on a phone.) */
  // (one at a time: each holds the main loop's steps and puts back what it found, so one overlapping another put back
  // the pause the first had made (Dan: stuck paused after AFAP))
  // (steps/frame for "take as many steps as possible": past anything a frame's budget runs)
  const UNLIMITED_STEPS = 100000;
  let afapQueue: Promise<unknown> = Promise.resolve();
  // (what a finished AFAP measured, so ⏩ can show it done till something it depends on changes: the rule, the field's
  // size, steps/frame, the frame rate aimed for, the GPU share or the feature size (Dan))
  let afapBusy = 0, afapSig = '';
  // (screen-rate AFAP steps by rule, size and screen: what fps past the screen's rate are cut from)
  const afapRef = new Map<string, number>();
  const afapKey = () => `${ruleId}|${sim.width}x${sim.height}|${s.stepsPerFrame}|${s.afapFps}|${s.gpuShare}|${s.featureSize}`;
  function afap(keepMore = false): Promise<number> {
    afapBusy++;
    uiSync();
    const run = afapQueue.then(() => afapOnce(keepMore));
    afapQueue = run.catch(() => {});
    void run.then(() => { afapSig = afapKey(); }, () => {}).finally(() => { afapBusy--; uiSync(); });
    return run;
  }
  const uiSync = () => { try { ui.sync(); } catch { /* (the panel not built yet) */ } };
  const afapStatus = (): 'busy' | 'done' | 'none' => (afapBusy ? 'busy' : afapSig === afapKey() ? 'done' : 'none');
  /**
   * AFAP, measured on the running sim: a steps/frame tried for most of a second, its real frame time counted (drawing,
   * the browser's own overhead and all), and the next guess from the line through the last two (frame time = overhead +
   * cost × steps), till it lands on afapFps. Timing batches of steps by the GPU's done-signal came out several times too
   * slow in Firefox, whose signal waits on its own schedule (Dan: 26 a frame at 6 fps, 21 at 12, where 100 ran at 7 fps).
   */
  // (afapFps 0: show every step, one step (cycle) a frame; −1: take as many steps as possible, no limit, each frame as
  // many as its GPU budget holds (400 ms of work, 50 on a phone); neither needs timing (Dan))
  async function afapOnce(keepMore: boolean) {
    const cycle = rule.stepCycle ?? 1, cap = 5000;
    if (s.afapFps === 0) { s.stepsPerFrame = cycle; return s.stepsPerFrame; }
    if (s.afapFps < 0) { s.stepsPerFrame = UNLIMITED_STEPS - (UNLIMITED_STEPS % cycle); s.gpuShare = 0.98; return s.stepsPerFrame; }
    const wasRunning = s.running, sim0 = sim;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // (an fps past the screen's (Dan: 120 and 200 came out the same as 60): fitted at the screen's rate, then the steps
    // cut to what one frame at the asked-for fps would hold, as a high-speed camera's frames played back at the screen's
    // rate: slow motion. The screen's rate counted with the sim paused)
    s.running = false;
    const hz = await new Promise<number>((done) => {
      let k = 0, t0 = 0;
      const tick = (t: number) => { if (k++ === 0) t0 = t; if (k <= 20) requestAnimationFrame(tick); else done(1000 * 20 / Math.max(1, t - t0)); };
      requestAnimationFrame(tick);
    });
    s.running = wasRunning;
    const shown = Math.min(s.afapFps, hz);
    const fit = (x: number) => Math.min(cap, Math.max(cycle, Math.round(x / cycle) * cycle));
    // (past the screen's rate, from a screen-rate fit already timed for this rule and size: set at once, without timing
    // again, whose tries ran up to the screen rate's steps, fast and flashy, before cutting them (Dan))
    const refKey = `${ruleId}|${sim.width}x${sim.height}|${s.featureSize}|${Math.round(hz)}`;
    const ref = afapRef.get(refKey);
    if (s.afapFps > hz && ref) { s.stepsPerFrame = fit(ref * hz / s.afapFps); s.gpuShare = 0.98; ui.sync(); return s.stepsPerFrame; }
    const target = 0.95 * (1000 / shown);
    // (a frame keeping up with the screen meets the target, though it can't come in under 95% of the screen's own
    // frame: from 1 step a frame (after "show every step") every try read as too slow and AFAP never climbed (Dan))
    const meets = (T: number) => T < Math.max(target, 1.15 * (1000 / hz));
    // a frame's time (ms) and steps at steps/frame n
    const measure = async (n: number) => {
      s.stepsPerFrame = n;
      s.running = true;
      throttle = 1;
      easeHelps = true;
      const settle = frameNo + 2, t1 = performance.now();
      while (frameNo < settle && performance.now() - t1 < 3000) await wait(10);
      const f0 = frameNo, st0 = stepsTotal, t0 = performance.now();
      while ((performance.now() - t0 < 700 || frameNo - f0 < 3) && performance.now() - t0 < 5000) await wait(10);
      const frames = Math.max(1, frameNo - f0);
      return { T: (performance.now() - t0) / frames, a: (stepsTotal - st0) / frames };
    };
    s.gpuShare = 1;
    try {
      // (from "as many steps as possible", far past the cap, the frame budget hides what more steps cost: started from
      // what a step's measured cost says fits instead)
      const unlimited = s.stepsPerFrame > cap;
      let n = fit(unlimited ? (stepMs > 0 ? 0.5 * target / stepMs : 10 * cycle) : Math.max(s.stepsPerFrame, cycle));
      const pts: { T: number; a: number; n: number }[] = [];
      for (let i = 0; i < 12 && sim === sim0; i++) {
        const m = { ...(await measure(n)), n };
        pts.push(m);
        let next: number;
        const prev = pts.length > 1 ? pts[pts.length - 2] : null;
        if (prev && Math.abs(m.a - prev.a) > 0.5) {
          const c = (m.T - prev.T) / (m.a - prev.a);
          // the line through the last two: its overhead F the frame time with no steps. The steps get what's left of
          // the frame, but at least half of it: a frame mostly overhead (Firefox's: ~57 ms a frame) had AFAP cutting
          // steps to 1 chasing an fps it couldn't reach (Dan)
          if (c > 1e-4) next = Math.max(target - (m.T - c * m.a), 0.5 * target) / c;
          // the time didn't grow with the steps (held by the screen's rate or the overhead): more if there's room,
          // else the more of the two and done
          else if (meets(m.T)) next = Math.max(n, prev.n) * 2;
          else { n = Math.max(n, prev.n); break; }
        } else next = meets(m.T) ? Math.max(n + cycle, n * Math.min(2, Math.max(1.25, target / m.T))) : n / 2;
        // (no more than 2× or a quarter at a go, and a step up taken a little short of the line's crossing: it creeps up
        // from below rather than overshooting (Dan: it looked like it could go heaps faster, then went back); 8× had let
        // a try run several times too many steps for most of a second)
        if (next > n) next = n + 0.9 * (next - n);
        next = fit(Math.min(2 * n, Math.max(n / 4, next)));
        // (settled, once there's a line to go by: from 1 a step, frames at the screen's rate, 2 had looked close enough)
        if (pts.length > 1 && Math.abs(next - n) <= Math.max(cycle, 0.08 * n)) { n = next; break; }
        n = next;
        // (out of tries: the most steps that were measured to keep the fps, never a guess untried)
        if (i === 11) { const ok = pts.filter((q) => q.T <= target * 1.1); n = ok.length ? Math.max(...ok.map((q) => q.n)) : Math.min(...pts.map((q) => q.n)); }
      }
      if (shown >= hz && sim === sim0) afapRef.set(refKey, n);
      if (s.afapFps > shown) n = fit(n * shown / s.afapFps);
      s.stepsPerFrame = keepMore && !unlimited ? Math.max(n, s.stepsPerFrame) : n;
      // (no making up slow frames with more steps (up to 6×), which fed on itself: Ready's waveAndhistoryCoupling
      // crawled at 9 fps)
      easeHelps = true;
      throttle = 1;
    } finally {
      s.running = wasRunning;
    }
    s.gpuShare = 0.98;
    ui.sync();
    return s.stepsPerFrame;
  }
  // Auto AFAP (Dan): ticked, AFAP times each new rule, scene or size by itself, once it's set up and running (not
  // while the startup's GPU check runs, nor paused: it waits for those). Once: it measures real frames now, over
  // seconds, so a hiccup just after a load (Dan: Lightning 6 had come out crawling) weighs little
  let autoAfapRun = 0;
  function queueAutoAfap() {
    const run = ++autoAfapRun;
    if (!s.autoAfap) return;
    const go = async () => {
      if (run !== autoAfapRun || !s.autoAfap) return;
      if (settingUp || timingGpu || !s.running) { setTimeout(go, 500); return; }
      await afap();
    };
    setTimeout(go, 2000);
  }
  // no steps while a scene is being set up: its stamps go down one GPU read at a time, and solitons meant to
  // meet in phase must all start on the same step (one frame apart is ~30° of phase for a standard soliton)
  let settingUp = false;

  // (undo's history, main.ts "undo and redo" below: here, as the panel asks after it while it's built)
  interface Checkpoint { ruleId: string; settings: string; globals: Record<string, number>; field?: { state: Float32Array; params: Float32Array; width: number; height: number } }
  const undos: Checkpoint[] = [], redos: Checkpoint[] = [];
  // (fields are big: a 1024² field of 8 reagents is 128 MB; kept to 64 MB each and 256 MB in all, as Firefox was
  // crashing; past that a checkpoint keeps the rule and view without the field)
  const UNDO_MAX = 40, UNDO_FIELDS = 4, UNDO_FIELD_MB = 64, UNDO_ALL_MB = 256;
  // (not undone: whether it's running, and the tool in hand)
  const NOT_UNDONE = new Set(['running', 'tool']);
  let undoing = false;
  const userRules = new UserRules();
  const savedScenes = new SavedScenes();
  await savedScenes.load();
  /** The menu group of a bundled Ready pattern: Dan's orbits ones together. */
  const patternGroup = (name: string) => (name.startsWith('orbits') ? 'Orbits' : 'Ready patterns');
  const familyOf = (ruleId: string) => {
    if (ruleId.startsWith('user:')) return 'My rules';
    if (ruleId.startsWith('pattern:')) return patternGroup(ruleId.slice(8));
    if (ruleId.startsWith('vti:')) return FAMILY_PICKS.find((p) => p.id === ruleId)?.group ?? 'Ready collection';
    if (ruleId.startsWith('find:')) return 'Fuzzer finds';
    if (!ruleId.startsWith('builtin:')) return 'My rules';
    const r = BUILTIN_RULES[Number(ruleId.slice(8))];
    return RULE_FAMILIES.find(([, rs]) => rs.includes(r))?.[0] ?? 'Other media';
  };
  // rules in family order, then each scene under its rule's family
  const ruleChoices = (): RuleChoice[] => [
    ...userRules.rules.map((u) => ({ id: `user:${u.id}`, label: u.rule.name, group: 'My rules' })),
    // (the built-in names, picks, finds and scenes in Title Case (Dan); My rules, saved scenes and files as they're named)
    ...RULE_FAMILIES.flatMap(([fam, rs]) => rs.map((r) => ({ id: `builtin:${BUILTIN_RULES.indexOf(r)}`, label: menuTitle(r.name), group: fam, sub: RULE_GROUPS.get(r) }))),
    // (presets from the collection in a family too, family-picks.ts)
    ...FAMILY_PICKS.map((p) => ({ id: p.id, label: menuTitle(p.label), group: p.group, sub: p.sub, rule: p.of })),
    // (Dan's loved rules from the rule fuzzer, lab/fuzz-finds.mjs: by their fuzz id, so more never move another)
    ...FUZZ_FINDS.map((f) => ({ id: `find:${f.id}`, label: menuTitle(f.rule.name), group: 'Fuzzer finds' })),
    // (Dan: the collection as a pretend rule among the Ready patterns, opening its browser)
    { id: 'collection', label: 'Collection… (all your Ready files)', group: 'Ready patterns' },
    ...BUNDLED_PATTERNS.map((p) => ({ id: `pattern:${p.name}`, label: p.name, group: patternGroup(p.name) })),
    // a preset from the collection (its browser opens with Collection…): only the one running
    ...(ruleId.startsWith('vti:') && !FAMILY_PICKS.some((p) => p.id === ruleId) ? [{ id: ruleId, label: rule.name, group: 'Ready collection' }] : []),
    ...SCENES.map((sc) => ({ id: `scene:${sc.id}`, label: menuTitle(sc.scene.name), group: familyOf(sc.scene.rule), rule: sc.scene.rule })),
    ...savedScenes.scenes.map((sc) => ({ id: `saved:${sc.id}`, label: `★ ${sc.name}`, group: familyOf(sc.base), rule: sc.base })),
  ];

  /** The rule the current field runs: a scene's or saved scene's own rule id, else the current id. */
  function baseRuleId() {
    if (ruleId.startsWith('scene:')) return SCENES.find((x) => x.id === ruleId.slice(6))?.scene.rule ?? ruleId;
    if (ruleId.startsWith('saved:')) return savedScenes.get(ruleId.slice(6))?.base ?? ruleId;
    return ruleId;
  }

  // the view and painting settings a saved scene keeps
  const SAVED_VIEW = ['reagent', 'low', 'high', 'tint', 'tintLow', 'tintHigh', 'tintStrength', 'palette', 'hueShape', 'hueOffset', 'fleckLow', 'fleckHigh', 'fleckGain', 'custom', 'customContrast', 'customSaturation', 'customGamma', 'customHeadroom', 'viewMode', 'stepsPerFrame', 'paint'] as const;

  /** Save the whole field (rule, params, walls, chemistry, probes) and view as a scene in this browser. */
  async function saveScene() {
    const name = prompt('Name for the scene (saved in this browser; Rules menu, ★)', `${rule.name} ${new Date().toLocaleString()}`);
    if (!name) return;
    const { params, state } = await sim.readRegion(0, 0, sim.width, sim.height);
    const L = sim.layout;
    const data = encodeSnapshot({
      header: { width: sim.width, height: sim.height, probes: probes.toJSON(), rule, globals, reagents: L.reagents, paramNames: L.paramNames, S: L.S, P: L.P },
      params, state,
    });
    const view = Object.fromEntries(SAVED_VIEW.map((k) => [k, structuredClone(s[k])]));
    try {
      const sc = await savedScenes.add({ name, base: baseRuleId(), data, view });
      ruleId = `saved:${sc.id}`;
      history.replaceState(history.state, '', `#rule=${encodeURIComponent(ruleId)}`); // the link, without a history entry (Back belongs to the views)
      ui.rebuildRule();
    } catch (e) {
      alert(`Couldn't save the scene: ${(e as Error).message}`);
    }
  }

  async function loadSavedScene(id: string) {
    const sc = savedScenes.get(id.slice(6));
    if (!sc) throw new Error('not in your saved scenes any more');
    const snap = decodeSnapshot(await sc.data.arrayBuffer());
    const h = snap.header;
    const ok = await applyRule(h.rule, {
      field: { state: snap.state, params: snap.params, reagents: h.reagents, paramNames: h.paramNames, S: h.S, P: h.P },
      size: { width: h.width, height: h.height }, globals: h.globals, id,
    });
    if (!ok) return;
    probes.load(h.probes ?? []);
    probePanel.render();
    const v = sc.view as Partial<Settings>;
    for (const k of SAVED_VIEW) if (v[k] !== undefined && (k !== 'stepsPerFrame' || s.ruleSpeed)) (s as unknown as Record<string, unknown>)[k] = v[k];
    note = `Saved ${new Date(sc.created).toLocaleString()} from ${h.rule.name}.`;
    ui.rebuildRule();
  }

  async function deleteSavedScene() {
    const sc = savedScenes.get(ruleId.slice(6));
    if (!ruleId.startsWith('saved:') || !sc || !confirm(`Delete the saved scene "${sc.name}" from this browser?`)) return;
    await savedScenes.remove(sc.id);
    await selectRule(sc.base);
  }

  /**
   * The current rule as a stand-alone rule: parameter values (globals, with any
   * `values` overriding them) and the current view baked in, its initial pattern
   * generator kept; its rest state is relaxed again for the new values.
   */
  function ruleSnapshot(name: string, values: Record<string, number> = {}): RuleDef {
    const g = { ...globals, ...values };
    const r: RuleDef = {
      ...clone(rule),
      name,
      params: rule.params.map((p) => ({ ...p, value: g[p.name], min: Math.min(p.min, g[p.name]), max: Math.max(p.max, g[p.name]) })),
      view: {
        ...rule.view,
        reagent: rule.reagents[s.reagent], low: s.low, high: s.high,
        tint: s.tint >= 0 ? rule.reagents[s.tint] : undefined,
        stepsPerFrame: s.stepsPerFrame, palette: s.palette, hueShape: s.hueShape, hueOffset: s.hueOffset, fleckLow: s.fleckLow, fleckHigh: s.fleckHigh, fleckGain: s.fleckGain, custom: structuredClone(s.custom), customContrast: s.customContrast, customSaturation: s.customSaturation, customGamma: s.customGamma, customHeadroom: s.customHeadroom,
      },
      size: { ...full },
    };
    delete r.restRelaxed;
    return r;
  }

  /** The fleck range from the field: the 2nd to 98th percentile of a, b and c together (a strided sample of the middle 512²). */
  async function fitFleckRange() {
    const w = Math.min(512, sim.width), h = Math.min(512, sim.height);
    const { state } = await sim.readRegion((sim.width - w) >> 1, (sim.height - h) >> 1, w, h);
    const S4 = sim.layout.S * 4, R = Math.min(3, rule.reagents.length), v: number[] = [];
    for (let i = 0; i < w * h; i += 7) for (let r = 0; r < R; r++) {
      const x = state[i * S4 + r];
      if (Number.isFinite(x)) v.push(x);
    }
    if (!v.length) return;
    v.sort((p, q) => p - q);
    const lo = v[Math.floor(v.length * 0.02)], hi = v[Math.floor(v.length * 0.98)];
    s.fleckLow = lo;
    s.fleckHigh = hi > lo ? hi : lo + 1e-3;
    ui.sync();
  }

  /** Custom palette: each reagent's low and high from its 1st to 99th percentile (a strided sample of the middle 512²). */
  /**
   * Each reagent's values, sorted (a strided sample of the middle 512², ~24k cells; non-finite ones left out), or only
   * the `want`ed ones' (the rest empty). Typed arrays, sorted natively: with a comparator, a rule of 17 reagents took
   * ~0.5 s a fit, every 250 ms, and the frames came in bursts.
   */
  /** How two reagents go together over the field (Pearson's r, −1 to 1; 0 for a flat one). */
  async function correlation(r1: number, r2: number) {
    const w = Math.min(256, sim.width), h = Math.min(256, sim.height);
    const { state } = await sim.readRegion((sim.width - w) >> 1, (sim.height - h) >> 1, w, h);
    const S4 = sim.layout.S * 4;
    let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < w * h; i += 3) {
      const x = state[i * S4 + r1], y = state[i * S4 + r2];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    }
    const vx = sxx - (sx * sx) / n, vy = syy - (sy * sy) / n;
    return n > 1 && vx > 1e-12 && vy > 1e-12 ? (sxy - (sx * sy) / n) / Math.sqrt(vx * vy) : 0;
  }

  async function reagentSamples(want: (r: number) => boolean = () => true): Promise<Float32Array[]> {
    const w = Math.min(512, sim.width), h = Math.min(512, sim.height);
    const { state } = await sim.readRegion((sim.width - w) >> 1, (sim.height - h) >> 1, w, h);
    const S4 = sim.layout.S * 4, STRIDE = 11;
    return s.custom.map((_, r) => {
      if (!want(r)) return new Float32Array(0);
      const v = new Float32Array(Math.ceil((w * h) / STRIDE));
      let n = 0;
      for (let i = 0; i < w * h; i += STRIDE) {
        const x = state[i * S4 + r];
        if (Number.isFinite(x)) v[n++] = x;
      }
      return v.subarray(0, n).sort();
    });
  }
  /** A channel's 1st-99th percentile (plus headroom), or null if (nearly) uniform for its size (Smoke lives at ~1e-7). */
  function fitRange(v: ArrayLike<number>): [number, number] | null {
    if (!v.length) return null;
    const lo = v[Math.floor(v.length * 0.01)], hi = v[Math.floor(v.length * 0.99)];
    // the high end leaves headroom above the field's peaks, so they (and reagents overlapping) don't burn out
    return hi - lo > 1e-4 * Math.max(Math.abs(lo), Math.abs(hi)) && hi - lo > 1e-30 ? [lo, hi + s.customHeadroom * (hi - lo)] : null;
  }
  /**
   * Fit v3: a range no narrower than the rule's fit floor for that reagent, widened about its middle, or upwards from
   * its low end when that's at or just above 0 (a reagent that's never negative).
   */
  function floored(r: number, range: [number, number]): [number, number] {
    const floor = s.customFit >= 3 ? rule.fitFloor?.[rule.reagents[r]] : undefined;
    const [lo, hi] = range;
    if (!floor || hi - lo >= floor) return range;
    if (lo >= 0 && lo < floor) return [lo, lo + floor];
    const mid = (lo + hi) / 2;
    return [mid - floor / 2, mid + floor / 2];
  }
  /** Fits a custom channel's low and high to its 1st-99th percentile at once; false if (nearly) uniform. */
  function fitChannel(c: CustomChannel, v: ArrayLike<number>) {
    const f = fitRange(v);
    if (!f) return false;
    [c.low, c.high] = f;
    return true;
  }
  /** Custom palette: fit every reagent's low and high to the field now, or just reagent `only` (yours from then on: it stops settling). */
  async function fitCustom(only?: number) {
    const samples = await reagentSamples();
    s.custom.forEach((c, r) => {
      if (only !== undefined && r !== only) return;
      if (only === undefined && c.cyclic) return; // (a cyclic one keeps its turn unless fitted by itself)
      if (fitChannel(c, samples[r])) fits[r] = { touched: true };
    });
    ui.sync();
  }
  /** Fresh channels: follow the field until their ranges settle. */
  function startSettling() {
    settle = { t0: performance.now(), hist: [], rate: Infinity };
    fits = [];
    easeHelps = true;
    easeProbe = 'wait';
    easeT = performance.now();
  }
  /** Writes a channel's range (remembering it, to tell when something else changes it). */
  function writeRange(r: number, lo: number, hi: number) {
    const c = s.custom[r];
    c.low = lo;
    c.high = hi;
    (fits[r] ??= {}).wrote = [lo, hi];
  }
  /** Each frame: a range something else changed loses its target (and stops settling); the rest ease toward theirs. */
  function easeRanges() {
    const t = performance.now(), dt = Math.min(0.25, (t - fitEaseT) / 1000);
    fitEaseT = t;
    const k = 1 - Math.exp(-dt / FIT_TAU);
    let moving = 0; // (the fastest a shown channel's range moves, as a share of its span a second: for the note by the cursor)
    if (fits.some((f) => f?.target) && t - rangeSyncT > 250) { rangeSyncT = t; ui.sync(); } // the sliders follow, a few times a second
    s.custom.forEach((c, r) => {
      const f = fits[r];
      if (!f) return;
      if (f.wrote && (c.low !== f.wrote[0] || c.high !== f.wrote[1])) {
        f.target = undefined;
        f.wrote = undefined;
        f.touched = true;
        return;
      }
      if (!f.target) return;
      const [tl, th] = f.target, span = c.high - c.low, ts = th - tl;
      const mid = (c.low + c.high) / 2 + ((tl + th) / 2 - (c.low + c.high) / 2) * k;
      const w = span > 0 && ts > 0 ? Math.exp(Math.log(span) + (Math.log(ts) - Math.log(span)) * k) : span + (ts - span) * k;
      if (c.on && dt > 0 && span > 0) moving = Math.max(moving, (Math.abs(mid - (c.low + c.high) / 2) + Math.abs(w - span)) / span / dt);
      if (Math.abs(mid - (tl + th) / 2) < 1e-3 * ts && Math.abs(w - ts) < 1e-3 * ts) { writeRange(r, tl, th); f.target = undefined; }
      else writeRange(r, mid - w / 2, mid + w / 2);
    });
    rangesMoving = moving > 0.03;
  }
  /** A few times a second, while anything follows the field: new targets from it, and how settling is going. */
  async function fitTick() {
    if (fitBusy) return;
    fitBusy = true;
    try {
      // (only the channels it'll fit: auto ones, and while settling, the untouched)
      const settling = !!settle && !settle.end;
      const samples = await reagentSamples((r) => !!s.custom[r]?.auto || (settling && !fits[r]?.touched));
      const now = performance.now(), ranges = samples.map(fitRange);
      s.custom.forEach((c, r) => {
        const f = (fits[r] ??= {});
        let range = ranges[r];
        // (a cyclic channel's range is its turn: left be while settling; Auto, ticked, still fits it)
        if (!range || !(c.auto || (settling && !f.touched && !c.cyclic))) { f.held = undefined; return; }
        // the remembered extremes: out at once, back in over customMemory
        const h = s.customFit >= 2 ? f.held : undefined, back = h && s.customMemory > 0 ? 1 - Math.exp(-(now - h.t) / 1000 / s.customMemory) : 1;
        f.held = !h ? { lo: range[0], hi: range[1], t: now } : {
          lo: range[0] < h.lo ? range[0] : h.lo + (range[0] - h.lo) * back,
          hi: range[1] > h.hi ? range[1] : h.hi + (range[1] - h.hi) * back,
          t: now,
        };
        range = ranges[r] = floored(r, [f.held.lo, f.held.hi]); // (settling watches these too)
        // a range never fitted (still 0 to 1) takes the field's at once
        if (!f.wrote && c.low === 0 && c.high === 1) { writeRange(r, ...range); f.target = undefined; }
        else f.target = range;
      });
      if (settling && settle) {
        const age = (now - settle.t0) / 1000;
        if (ranges.some(Boolean)) {
          if (customAutoRandomise) { customAutoRandomise = false; await randomiseCustom(false); recheckLook(); }
          settle.hist.push({ t: now, v: ranges });
          while (settle.hist.length > 2 && now - settle.hist[1].t > 2 * SETTLE_WINDOW * 1000) settle.hist.shift(); // (one kept from before: slow frames)
          if (now - settle.hist[0].t >= 1.8 * SETTLE_WINDOW * 1000) {
            // how fast the shown channels' ranges drift (hidden ones are fitted along the way but don't hold it up): each channel's mean range over the last window against the one before (a busy
            // field jitters about a steady range, which averages out), the most any end moved per second as a share of its span
            const mid = now - SETTLE_WINDOW * 1000;
            const mean = (r: number, late: boolean) => {
              const vs = settle!.hist.filter((h) => (h.t >= mid) === late && h.v[r]).map((h) => h.v[r]!);
              return vs.length ? [vs.reduce((a, v) => a + v[0], 0) / vs.length, vs.reduce((a, v) => a + v[1], 0) / vs.length] : null;
            };
            const rates = ranges.map((_, r) => {
              const a = mean(r, true), b = mean(r, false);
              return a && b && s.custom[r]?.on ? (Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1])) / Math.max(a[1] - a[0], b[1] - b[0]) / SETTLE_WINDOW : 0;
            });
            settle.rate = Math.max(0, ...rates);
            settle.worst = rule.reagents[rates.indexOf(settle.rate)] ?? '';
            if (settle.rate < SETTLE_RATE) settle.end = `settled after ${age.toFixed(1)} s`;
          }
        }
        if (!settle.end && age > SETTLE_MAX) settle.end = `stopped after ${SETTLE_MAX} s, still moving ${(settle.rate * 100).toFixed(0)}%/s (most: ${settle.worst})`;
      }
    } finally {
      fitBusy = false;
    }
  }
  /** For the stats line: how the custom palette's ranges are following the field. */
  function fitInfo() {
    if (s.palette !== 7) return '';
    const auto = s.custom.map((c, r) => (c.auto ? rule.reagents[r] : '')).filter(Boolean);
    const st = !settle ? '' : settle.end ?? `settling ${((performance.now() - settle.t0) / 1000).toFixed(1)} s${Number.isFinite(settle.rate) ? `, moving ${(settle.rate * 100).toFixed(0)}%/s (most: ${settle.worst})` : ''}`;
    return [st && `colour ranges: ${st}`, auto.length ? `auto: ${auto.join(' ')}` : ''].filter(Boolean).join(' · ');
  }
  /**
   * Custom palette: new colours and powers for the reagents switched on, chosen to work together, each refitted to the
   * field first.
   * Colours: hues spread evenly round the wheel from a random start (a little jitter), at a fixed
   * perceptual lightness and chroma (OKLCH), dimmed by how many are summed so they don't burn out
   * to white (true colours: raised to 1/exponent first, so they show as picked). Powers: from each reagent's own spread in the field, so its median cell lands at a
   * random 20-45% of its colour (sparse reagents don't vanish, dense ones don't flood), jittered.
   */
  /**
   * Two reagents' colours, from Dan's ratings of four rounds of random pairs painted on six two-reagent fields
   * (GS spots and maze, FitzHugh–Nagumo maze and worms, Turing dots, Ginzburg–Landau spirals), 200 rated, 41 adjusted:
   * hues 0.22–0.5 of the wheel apart, strong (OKLCH chroma 0.17–0.3: he raised it on nearly every colour he adjusted),
   * one reagent reversed (all but two of his good pairs), the second more often, and that one the darker two times in three.
   */
  function twoColours(corr = 0) {
    const r = (a: number, b: number) => a + Math.random() * (b - a);
    const h1 = Math.random(), h2 = (h1 + r(0.22, 0.5) * (Math.random() < 0.5 ? 1 : -1) + 1) % 1;
    // one reversed (the second, 7 in 10), unless the two rise where the other falls (Gray-Scott's a and b, r < −0.4):
    // reversed, they light up the same places, one colour (Dan: nearly monochrome), so then only 1 in 10
    const rev = Math.random() < (corr < -0.4 ? 0.1 : 1) ? (Math.random() < 0.7 ? 1 : 0) : -1, darker = Math.random() < 2 / 3;
    // (the darker of the two: the reversed one 2 in 3, or with neither reversed either)
    const dk = rev < 0 ? (Math.random() < 0.5 ? 1 : 0) : rev;
    const L = [0, 1].map((k) => ((k === dk) === darker ? r(0.45, 0.66) : r(0.64, 0.88)));
    return { lch: [0, 1].map((k) => [L[k], r(0.17, 0.3), k ? h2 : h1] as const), reverse: [rev === 0, rev === 1] };
  }

  // the field's cells, a few thousand, each with all its reagents (for judging how a palette would look on it)
  async function fieldCells() {
    const w = Math.min(256, sim.width), h = Math.min(256, sim.height), R = s.custom.length, S4 = sim.layout.S * 4, STRIDE = 13;
    const { state } = await sim.readRegion((sim.width - w) >> 1, (sim.height - h) >> 1, w, h);
    const out = new Float32Array(Math.ceil((w * h) / STRIDE) * R);
    let n = 0;
    for (let i = 0; i < w * h; i += STRIDE, n++) for (let r = 0; r < R; r++) out[n * R + r] = state[i * S4 + r];
    return { cells: out, n, R };
  }
  /** How much light and dark the custom palette as set would give the field: its brightness's 1st to 99th percentile
   *  spread (0–1: the extremes, so a pattern over a little of the field, sparks or bolts, counts), worked out as render.wgsl's customColor does (cyclic ones taken as straight ramps). */
  function paletteContrast({ cells, n, R }: Awaited<ReturnType<typeof fieldCells>>) {
    const g = Math.max(s.customGamma, 1e-3), L: number[] = [];
    for (let i = 0; i < n; i++) {
      const c = [0, 0, 0];
      for (let r = 0; r < R; r++) {
        const ch = s.custom[r];
        if (!ch.on) continue;
        const [lo, hi] = fits[r]?.target ?? [ch.low, ch.high], x = cells[i * R + r];
        if (!Number.isFinite(x)) continue;
        let t = Math.min(1, Math.max(0, (x - lo) / (hi - lo || 1)));
        if (ch.reverse) t = 1 - t;
        const k = t ** Math.max(ch.power, 1e-3);
        for (let j = 0; j < 3; j++) c[j] += k * ch.color[j];
      }
      const d = c.map((x) => (Math.min(1, Math.max(0, x)) ** g - 0.5) * s.customContrast + 0.5);
      L.push(Math.min(1, Math.max(0, 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2])));
    }
    if (!L.length) return 1;
    L.sort((a, b) => a - b);
    // (less for much of the field burnt bright: picked for spread alone, 🎨 came out mega bright (Dan))
    const burnt = L.filter((x) => x > 0.85).length / L.length;
    return L[Math.floor(L.length * 0.99)] - L[Math.floor(L.length * 0.01)] - 2 * Math.max(0, burnt - 0.1);
  }
  // the first look's colours, rolled as a rule starts, are fitted to a field barely begun: a few seconds on, if they're
  // still those and the field's grown flat under them, rolled again as 🎨 does (fitted to it first) (Dan: often not very
  // contrasty at first)
  const lookKey = () => JSON.stringify(s.custom.map((c) => [c.on, c.color, c.power, c.reverse]));
  function recheckLook() {
    // (again at 10 s, after one at 4 s too: Gray-Scott's field at 4 s is still mostly bare)
    const id = ruleId;
    let key = lookKey();
    for (const ms of [4000, 10000]) setTimeout(() => void (async () => {
      if (ruleId !== id || s.palette !== 7 || lookKey() !== key) return;
      if (paletteContrast(await fieldCells()) >= ENOUGH_CONTRAST) return;
      if (ruleId !== id || lookKey() !== key) return;
      await fitCustom();
      await randomiseCustom(false);
      key = lookKey();
    })(), ms);
  }
  // new custom colours, rolled a few times over if one comes out flat (Dan: often not very contrasty at first, good after
  // a few presses of random): the first with enough light and dark kept, else the best of them. (One go for wander.)
  const ENOUGH_CONTRAST = 0.5;
  async function randomiseCustom(refit = true, tries = 8) {
    const samples = await reagentSamples(), field = tries > 1 ? await fieldCells() : null;
    let best: { score: number; custom: CustomChannel[]; grade: number[] } | null = null;
    for (let k = 0; k < tries; k++) {
      await rollCustom(refit, samples);
      if (!field) return;
      const score = paletteContrast(field);
      if (!best || score > best.score) best = { score, custom: structuredClone(s.custom), grade: [s.customGamma, s.customContrast, s.customSaturation, s.customHeadroom] };
      if (score >= ENOUGH_CONTRAST) break;
    }
    if (best) { s.custom = best.custom; [s.customGamma, s.customContrast, s.customSaturation, s.customHeadroom] = best.grade; ui.sync(); }
  }
  async function rollCustom(refit: boolean, samples: Float32Array[]) {
    // clip: the fuzzer's clips' look (lab/fuzz.ts): each reagent a pure hue, evenly round the wheel, power 1, summed at
    // 1.5/√n, its range the field's own with no headroom, and a light exponent
    const clip = s.customStyle === 'clip';
    if (clip) { s.customGamma = 0.85; s.customContrast = 1; s.customSaturation = 1; s.customHeadroom = 0; }
    if (!s.custom.some((c) => c.on)) s.custom.forEach((c, r) => (c.on = r < 3));
    const on = s.custom.map((c, r) => [c, r] as const).filter(([c]) => c.on);
    const n = on.length, h0 = Math.random(), dim = Math.min(1, 2.2 / n);
    const order = on.map((_, i) => i).sort(() => Math.random() - 0.5);
    // (clip's pure hues: none in pink, between magenta and red (Dan): those taken on round to red-orange)
    const unpink = (h: number) => { h = ((h % 1) + 1) % 1; return h > 0.88 ? 0.02 + (h - 0.88) * 0.5 : h; };
    const hueRgb = (h0: number, h = unpink(h0)) => [0, 2, 4].map((o) => Math.max(0, Math.min(1, Math.abs(((h * 6 + o) % 6) - 3) - 1)) * 1.5 / Math.sqrt(n)) as [number, number, number];
    const pair = !clip && n === 2 ? twoColours(await correlation(on[0][1], on[1][1])) : null;
    // (a pair at exponent 1.3 and contrast 1, as Dan rated them, unless the rule sets its own: contrast 1.2 clipped them
    // to garish primaries)
    if (pair && rule.view.customGamma === undefined) s.customGamma = 1.3;
    if (pair && rule.view.customContrast === undefined) s.customContrast = 1;
    on.forEach(([c, r], i) => {
      const v = samples[r];
      // the field's range as it is now (a flat one keeps the range it had): taken at once if never fitted, else eased to
      // (not a cyclic one: its range is its turn, and fitted narrower its wrap came back as a hard edge, Dan: phase turbulence)
      const fitted = !c.cyclic && (refit || (c.low === 0 && c.high === 1)) ? fitRange(v) : null, range = fitted && floored(r, fitted);
      // (a roll's fit goes in at once, before its colours blend in, rather than easing in after and muting them (Dan))
      if (range && (refit || (c.low === 0 && c.high === 1))) { writeRange(r, ...range); if (fits[r]) fits[r].target = undefined; }
      else if (range) (fits[r] ??= {}).target = range;
      const [low, high] = fits[r]?.target ?? [c.low, c.high];
      if (clip) { c.color = hueRgb((h0 + i / n) % 1); c.power = 1; c.reverse = false; return; }
      const hue = h0 + order[i] / n + (Math.random() - 0.5) * (0.12 / n);
      // (true colours: raised to 1/exponent here, so the exponent brings them back to the colour picked)
      const pre = s.customTrueColours ? 1 / s.customGamma : 1;
      const [L, C, h] = pair ? pair.lch[i] : [0.72 + (Math.random() - 0.5) * 0.12, 0.15, hue];
      // (no pink (Dan: still too pink; reds kept at the iron, orangey end, the very high hues avoided; magenta on to
      // blue-purple fine): the pink band (hue 0.94 round to 0.06) folded onto iron red to orange (0.06-0.12), and magenta
      // (0.86-0.94) taken darker and stronger
      const hh = ((h % 1) + 1) % 1, inPink = hh > 0.94 || hh < 0.06, magenta = hh > 0.86 && !inPink;
      const hu = inPink ? 0.06 + (((hh + 0.06) % 1) / 0.12) * 0.06 : hh;
      c.color = oklchToRgb(magenta ? Math.min(L, 0.55) : L, magenta ? Math.max(C, 0.24) : C, hu).map((x) => x ** pre * dim) as [number, number, number];
      // (now and then the ramp reversed, high to low (Dan))
      c.reverse = pair ? pair.reverse[i] : Math.random() < 0.25;
      const m = v.length ? Math.min(1, Math.max(0, (v[v.length >> 1] - low) / (high - low || 1))) : 0.5;
      const tMed = c.reverse ? 1 - m : m;
      const target = pair ? 0.27 + Math.random() * 0.13 : 0.2 + Math.random() * 0.25;
      const p = tMed > 0.01 && tMed < 0.99 ? Math.log(target) / Math.log(tMed) : Math.exp((Math.random() - 0.5) * 1.6);
      c.power = Math.min(4, Math.max(0.25, p * Math.exp((Math.random() - 0.5) * 0.5)));
    });
    ui.sync();
  }

  /** The field at size², started over (a scene set up again at that size). */
  async function resizeTo(size: number) {
    if (ruleId.startsWith('saved:')) return selectRule(ruleId);
    await checkpoint(true);
    // (a bigger field: steps/frame cut to keep a frame's work, rather than frames of seconds (Dan: crashes changing size))
    const grow = (size * size) / (sim.width * sim.height);
    if (grow > 1) s.stepsPerFrame = Math.max(1, Math.round(s.stepsPerFrame / grow));
    const done = loading(`${size}²`);
    try {
      await (ruleId.startsWith('scene:') ? loadScene(ruleId, SCENES.find((x) => x.id === ruleId.slice(6))!.scene, { width: size, height: size })
      : applyRule(rule, { field: 'initial', size: { width: size, height: size }, keepView: true }));
      if (ruleId.startsWith('vti:')) await startOver();
    } finally {
      done();
    }
  }

  /** Dan's Ready collection (collection.ts); the main sim pauses while it's open. */
  async function openCollectionPanel() {
    const wasRunning = s.running;
    s.running = false;
    ui.sync();
    let current;
    // from the collection, or a Ready file (bundled or opened) the collection finds by its file name
    const file = /^(pattern|file):/.test(ruleId) ? ruleId.replace(/^\w+:/, '').split('/').pop()!.replace(/\.vti$/i, '') : undefined;
    if (ruleId.startsWith('vti:') || file) {
      const w = Math.min(256, sim.width), h = Math.min(256, sim.height);
      current = { famId: file ? '' : ruleId.split(':')[1], md5: file ? undefined : ruleId.split(':')[2], file, params: { ...globals }, section: { w, h, state: (await sim.readRegion(Math.floor((sim.width - w) / 2), Math.floor((sim.height - h) / 2), w, h)).state } };
    }
    let reopened = false;
    openCollection({
      device, format, view: viewOptions, current,
      use: (famId, md5, values) => {
        reopened = true;
        // the same family: just the values, on the running field; another: load it first
        const live = ruleId.startsWith(`vti:${famId}:`);
        void (live ? Promise.resolve() : selectRule(`vti:${famId}:${md5}`)).then(() => {
          if (!ruleId.startsWith(`vti:${famId}:`)) return; // it didn't load (selectRule said why)
          for (const [k, v] of Object.entries(values)) {
            if (!(k in globals)) continue;
            globals[k] = v;
            sim.setGlobal(k, v);
          }
          s.running = true;
          ui.rebuildRule();
          ui.sync();
          // the preview carries on as the main view, filling the screen (Back brings the panel)
          if (!app.classList.contains('ui-hidden')) toggleUI('fill');
        });
      },
      onClose: () => {
        if (reopened) return;
        s.running = wasRunning;
        ui.sync();
      },
    });
  }

  /** The explorer (explorer.ts) on the current rule; the main sim pauses while it's open. */
  async function openExplorer() {
    const wasRunning = s.running;
    s.running = false;
    ui.sync();
    // a piece from the middle of the field, for the explorer's sims to start from
    const w = Math.min(256, sim.width), h = Math.min(256, sim.height);
    const section = { w, h, state: (await sim.readRegion(Math.floor((sim.width - w) / 2), Math.floor((sim.height - h) / 2), w, h)).state };
    openExplorerPanel({
      device, format, rule, globals: { ...globals }, section,
      // Paint mode: the current tool's stroke into an explore sim (tools that need the main sim's
      // param layout, or aren't strokes, seed instead)
      brush: (target, ax, ay, bx, by, alt) => {
        const tool = s.tool === 'erase' || s.tool === 'wall' || s.tool === 'unwall' || s.tool === 'smooth' ? s.tool : 'seed';
        const mode = tool === 'erase' ? BrushMode.Erase : tool === 'wall' ? (alt ? BrushMode.Unwall : BrushMode.Wall)
          : tool === 'unwall' ? (alt ? BrushMode.Wall : BrushMode.Unwall) : tool === 'smooth' ? BrushMode.Smooth
          : alt ? BrushMode.Erase : BrushMode.Seed;
        const fft = rule.laplacian === 'spectral' || rule.laplacian === 'spectral-exact';
        target.brush({ ax, ay, bx, by, mode, radius: brushCells(), strength: s.strength, hardness: s.hardness, paint: [],
          ...(mode === BrushMode.Wall ? { base: s.wallsFeed || fft ? 2 : 1 } : {}), ...(mode === BrushMode.Smooth ? { clear: !alt } : {}) });
      },
      view: viewOptions,
      stepsPerFrame: () => s.stepsPerFrame,
      cell: cellScale,
      use: (values) => {
        const bg: Record<string, number> = {};
        for (const [k, v] of Object.entries(values)) {
          if (rule.paintable.includes(k)) bg[k] = v;
          else {
            globals[k] = v;
            sim.setGlobal(k, v);
          }
        }
        if (Object.keys(bg).length) setBackground(bg);
        ui.rebuildRule();
      },
      save: (values) => void saveRuleAs(values),
      onClose: () => {
        s.running = wasRunning;
        ui.sync();
      },
    });
  }

  async function saveRuleAs(values?: Record<string, number>) {
    const name = prompt('Name for the new rule', `${rule.name.replace(/ \(saved.*\)$/, '')} (saved)`);
    if (!name) return;
    const u = userRules.add(ruleSnapshot(name, values));
    if (userRules.saveError) alert(userRules.saveError);
    await selectRule(`user:${u.id}`);
  }

  // (wall distance fields, and params ticked off in Paint Values, get -1e38: the Params brush and Fill all leave them alone)
  const paintValues = () => rule.paintable.map((n) => (rule.params.find((p) => p.name === n)?.distance || s.paintSkip?.[n] ? -1e38 : s.paint[n] ?? globals[n]));
  const restOf = (name: string) => rule.rest[rule.reagents.indexOf(name)] ?? 0;
  const paramFallback = (name: string) => (name === 'wall' ? 0 : s.paint[name] ?? globals[name] ?? 0);

  /** Remap field data from any layout into the current rule's layout. */
  function remapField(d: FieldData, cells: number) {
    const L = sim.layout;
    return {
      state: remapCells(d.state, d.reagents, d.S, L.reagents, L.S, cells, restOf),
      params: remapCells(d.params, d.paramNames, d.P, L.paramNames, L.P, cells, paramFallback),
    };
  }

  function initialData(w: number, h: number, image?: Float32Array[]) {
    const f = initialField(rule, w, h, globals, 'zero', cellScale);
    if (image) {
      const S4 = layoutOf(rule).S * 4;
      image.forEach((img, r) => img.forEach((v, i) => (f.state[i * S4 + r] = v)));
    }
    return f;
  }

  /** Switch to a (possibly modified) rule, rebuilding the simulation. */
  async function applyRule(nextRule: RuleDef, o: ApplyOptions) {
    let next = nextRule;
    let nextCompiled: CompiledRule;
    try {
      nextCompiled = compileRule(next);
    } catch (e) {
      alert(`Can't use rule "${next.name}": ${e instanceof RuleError ? e.message : e}`);
      return false;
    }
    // a loaded field or imported image comes at its own resolution: run it as given
    const fixed = (o.field !== 'initial' && o.field !== 'carry') || !!o.image || !!o.exact;
    if (o.size) full = fixed ? { width: o.size.width / s.resScale, height: o.size.height / s.resScale } : o.size;
    const scale = o.field === 'carry' ? sim.width / full.width : s.resScale;
    let width = Math.max(8, Math.round(full.width * scale));
    let height = Math.max(8, Math.round(full.height * scale));
    // (a rule doing part of its work by Fourier transform needs power-of-two sides up to 512: a grid left at another size
    // (the Gallery's Coral sparks at 384², then a rule with no size of its own: Dan, "couldn't load builtin:92") taken down
    // to the power of two under it)
    const pow2 = (n: number) => n > 0 && (n & (n - 1)) === 0;
    if (nextCompiled.spectral && !fixed && (!pow2(width) || !pow2(height) || width > 512 || height > 512)) {
      const fit = (n: number) => Math.min(512, 2 ** Math.floor(Math.log2(n)));
      width = fit(width); height = fit(height);
      full = { width: width / scale, height: height / scale };
    }
    let carried: FieldData | null = null;
    if (o.field === 'carry') {
      const { state, params } = await sim.readRegion(0, 0, sim.width, sim.height);
      carried = { state, params, ...sim.layout };
    } else if (o.field !== 'initial') {
      carried = o.field;
    }

    if (!next.restRelaxed) {
      const g = { ...defaultGlobals(next), ...(o.globals ?? {}) };
      const rest = await Simulation.relaxRest(device, nextCompiled, g, next.rest);
      if (rest) {
        next = { ...next, rest, restRelaxed: true };
        nextCompiled = { ...nextCompiled, rule: next };
      }
      else console.warn(`${next.name}: no steady state found from`, next.rest);
    }

    const sizeChanged = width !== sim.width || height !== sim.height;
    sim.destroy();
    rule = next;
    compiled = nextCompiled;
    const otherRule = !!o.id && o.id !== ruleId;
    if (o.id) ruleId = o.id;
    warnings = o.warnings ?? [];
    if (!o.keepView) note = '';
    globals = { ...defaultGlobals(rule), ...(o.globals ?? globals) };
    for (const k of Object.keys(globals)) if (!rule.params.some((p) => p.name === k)) delete globals[k];
    sim = new Simulation(device, format, width, height, compiled);
    cellScale = 1 / s.featureSize;
    sim.setCellScale(cellScale);
    for (const [k, v] of Object.entries(globals)) sim.setGlobal(k, v);

    if (!o.keepView) s.paint = {};
    for (const n of rule.paintable) s.paint[n] ??= globals[n];
    // the Seed tool starts out painting the rule's seed, and the other tools all of it, unless other ticks are kept for it
    if (!o.keepView) loadPaintCfg(s, rule, ruleId);
    rule.reagents.forEach((r, i) => (s.seedPaint[r] ??= seedDefault(rule, i)));

    trapsDrawn = false;
    if (carried) {
      const f = remapField(carried, width * height);
      sim.load(f.state, f.params);
      const ts = sim.layout.paramNames.indexOf('trap_d'), P4 = sim.layout.P * 4;
      if (ts >= 0) for (let i = ts; i < f.params.length; i += P4) if (f.params[i] < 100) { trapsDrawn = true; break; }
    } else {
      const f = initialData(width, height, o.image);
      sim.load(f.state, f.params);
    }

    if (!o.keepView) {
      s.reagent = Math.max(0, rule.reagents.indexOf(rule.view.reagent));
      s.low = rule.view.low;
      s.high = rule.view.high;
      s.tint = rule.view.tint ? rule.reagents.indexOf(rule.view.tint) : -1;
      s.tintLow = 0;
      s.tintHigh = s.tint >= 0 ? 0.4 : 1;
      if (rule.view.stepsPerFrame && s.ruleSpeed) s.stepsPerFrame = rule.view.stepsPerFrame;
      // (a Ready preset kept to its cap even with the rule's speed not taken: 166 carried over looked stuck (Dan))
      else if (rule.view.stepsPerFrame && ruleId.startsWith('vti:')) s.stepsPerFrame = Math.min(s.stepsPerFrame, rule.view.stepsPerFrame);
      const wasCustom = s.palette === 7;
      // a rule may ask for a palette; leaving one that only it suits goes back to the default (custom)
      if (rule.view.palette !== undefined) s.palette = rule.view.palette;
      else if (s.palette === 5 || s.palette === 6) s.palette = 7;
      s.hueShape = rule.view.hueShape ?? HUE_DEFAULTS.shape;
      s.hueOffset = rule.view.hueOffset ?? hueOffsetFor(s.palette);
      // the fleck range: a rule's own, else 0 to 1 for rules made for the fleck palettes (their
      // look as it was), else the rule's display range (Ready patterns' values go well past 0 to 1)
      s.fleckLow = rule.view.fleckLow ?? (rule.view.palette === 5 || rule.view.palette === 6 ? 0 : Math.min(rule.view.low, 0));
      s.fleckHigh = rule.view.fleckHigh ?? (rule.view.palette === 5 || rule.view.palette === 6 ? 1 : Math.max(rule.view.high, s.fleckLow + 1e-3));
      s.fleckGain = rule.view.fleckGain ?? fleckGainFor(s.palette);
      // the custom palette is set up afresh only for a new rule or scene: reloading the same one (a resize,
      // a reset) keeps its colours
      // (Dan: from custom colours to a rule that has none of its own, the colours you had stay, reagent by reagent in
      // order, and their grading; only the ranges are fitted to the new field. Not the first rule at startup: it picks)
      const keepColours = customFor !== '' && ruleId !== customFor && wasCustom && s.palette === 7 && !rule.view.custom && s.custom.length > 0;
      if (keepColours) {
        const was = s.custom;
        s.custom = defaultCustom(rule.reagents, rule.view.customOff, rule.view.customAuto, rule.view.customCyclic)
          .map((c, r) => (was[r] ? { ...c, color: [...was[r].color] as [number, number, number], power: was[r].power, reverse: was[r].reverse } : c));
        customAutoRandomise = false;
        startAutoBright();
        startSettling();
        if (rule.view.customStyle) s.customStyle = rule.view.customStyle;
      } else if (ruleId !== customFor) {
        s.custom = rule.view.custom ? structuredClone(rule.view.custom) : defaultCustom(rule.reagents, rule.view.customOff, rule.view.customAuto, rule.view.customCyclic);
        // (a rule's own colours stay: no random pick once the ranges are fitted, nor the fit of a settling still running
        // from the rule before, e.g. the default one loaded at startup)
        customAutoRandomise = !rule.view.custom;
        startAutoBright();
        if (!rule.view.custom) startSettling();
        else { settle = null; fits = []; }
        s.customContrast = rule.view.customContrast ?? 1.2;
        s.customSaturation = rule.view.customSaturation ?? 1;
        s.customGamma = rule.view.customGamma ?? 2;
        s.customHeadroom = rule.view.customHeadroom ?? HEADROOM;
        if (rule.view.customStyle) s.customStyle = rule.view.customStyle;
      }
      s.viewMode = rule.view.mode ?? 'reagent';
    }
    s.reagent = Math.min(s.reagent, rule.reagents.length - 1);
    if (s.custom.length !== Math.min(rule.reagents.length, MAX_REAGENTS)) { s.custom = defaultCustom(rule.reagents, rule.view.customOff, rule.view.customAuto, rule.view.customCyclic); startSettling(); customAutoRandomise = true; }
    if (s.tint >= rule.reagents.length) s.tint = -1;
    customFor = ruleId;
    if (full.width === full.height) s.gridSize = full.width;

    // Probe rects stay valid on the same grid (a reset, a resize back); another rule starting afresh has none of the last
    // one's (Dan: they stayed up after picking a rule without any); a scene or saved field loads its own after this.
    // Their histories restart either way.
    if (sizeChanged || (otherRule && o.field === 'initial')) probes.clear();
    else probes.load(probes.toJSON());
    ghostCache = null;
    probePanel.render();
    stampPanel.render();
    ui.rebuildRule();
    fit();
    queueAutoAfap();
    return true;
  }

  async function loadScene(id: string, sc: Scene, size?: { width: number; height: number }) {
    settingUp = true;
    try {
      await setUpScene(id, sc, size);
    } finally {
      settingUp = false;
    }
  }

  /** Set up a scene, at its own size or (unless it's laid out cell by cell) at `want`, its layout scaled to fit. */
  async function setUpScene(id: string, sc: Scene, want?: { width: number; height: number }) {
    let r: RuleDef;
    let imp: Awaited<ReturnType<typeof loadBundled>> | null = null;
    if (sc.rule.startsWith('builtin:')) r = clone(BUILTIN_RULES[Number(sc.rule.slice(8))]);
    else {
      imp = await loadBundled(sc.rule.slice(8));
      r = imp.rule;
    }
    // a scene's paintable list keeps the rule's wall distance fields (drawn with the Wall tool)
    if (sc.paintable) {
      const base = r;
      r = { ...r, paintable: [...sc.paintable, ...base.paintable.filter((n) => base.params.find((p) => p.name === n)?.distance && !sc.paintable!.includes(n))] };
    }
    if (sc.initial) r = { ...r, initial: sc.initial };
    const own = sc.size ? { width: sc.size, height: sc.size } : r.size;
    // (the size its layout is in: its own, else the default grid's)
    const laid = own ?? { width: 512, height: 512 };
    // stamps and eaters sit at exact cells (and a soliton stamp is a set number of cells across), so such
    // a scene runs at its own size whatever the resolution or grid
    const exact = !!(sc.stamps?.length || sc.sdf?.length);
    const resized = !!want && (want.width !== laid.width || want.height !== laid.height);
    const size = want && !exact ? want : own;
    const warn = [...(imp?.warnings ?? []), ...(exact && (s.resScale !== 1 || resized) ? [`This scene runs at its own size (${laid.width}², full resolution): it is laid out cell by cell.`] : [])];
    const ok = await applyRule(r, { field: 'initial', id, globals: { ...defaultGlobals(r), ...sc.globals }, size, image: imp?.image, warnings: warn, exact });
    if (!ok) return;
    // the scene's layout (in its own size's cells) scaled to the cells the sim has (another grid size, or resolution)
    const kx = sim.width / laid.width, ky = sim.height / laid.height, kr = Math.sqrt(kx * ky);
    const box = ([x, y, w, h]: number[]) => [Math.round(x * kx), Math.round(y * ky), Math.max(1, Math.round(w * kx)), Math.max(1, Math.round(h * ky))];
    if (sc.start === 'rest') sim.clearChemistry();
    // Each rect changes only the params it lists, so rects can be layered.
    for (const p of sc.paint ?? []) {
      const [x, y, w, h] = box(p.rect);
      const { params } = await sim.readRegion(x, y, w, h);
      const P4 = sim.layout.P * 4;
      for (const [n, v] of Object.entries(p.values)) {
        const slot = sim.layout.paramNames.indexOf(n);
        if (slot < 1) {
          warnings.push(`scene paints "${n}", which isn't paintable here`);
          continue;
        }
        for (let i = 0; i < w * h; i++) params[i * P4 + slot] = v;
      }
      sim.writeRegion(x, y, w, h, params);
    }
    for (const [x, y, w, h] of (sc.walls ?? []).map(box)) {
      sim.brush({ ax: x, ay: y + h / 2, bx: x + w, by: y + h / 2, radius: h / 2, mode: BrushMode.Wall, strength: 1, hardness: 1, paint: paintValues() });
    }
    for (const w of sc.sdf ?? []) {
      const slot = sim.layout.paramNames.indexOf(w.field);
      if (slot < 0) {
        warnings.push(`scene wall field "${w.field}" isn't in this rule`);
        continue;
      }
      if (w.field === 'trap_d' && !w.cut) trapsDrawn = true;
      sim.brush({ ax: w.x * kx, ay: w.y * ky, bx: (w.x2 ?? w.x) * kx, by: (w.y2 ?? w.y) * ky, radius: w.r * kr, mode: BrushMode.Sdf, strength: 1, hardness: 1, paint: paintValues(), slot, clear: false, base: w.cut ? -1 : 1 });
    }
    for (const p of sc.stamps ?? []) {
      const base = stamps.get(p.stamp) ?? STARTER_STAMPS.find((st) => st.id === p.stamp);
      if (!base) {
        warnings.push(`scene stamp "${p.stamp}" not found`);
        continue;
      }
      let st = transformStamp(base, { rot: p.rot ?? 0, flip: p.flip ?? false });
      if (p.boost) st = boostStamp(st, p.boost.phase ?? 0, p.boost.kx, p.boost.ky, st.id, st.name);
      const f = remapField(st, st.w * st.h);
      const [ox, oy] = stampOrigin(st, Math.round(p.x * kx), Math.round(p.y * ky));
      await compositeStamp(ox, oy, st.w, st.h, f.state, p.params ? f.params : undefined);
    }
    probes.load((sc.probes ?? []).map((q) => { const [x, y, w, h] = box([q.x, q.y, q.w, q.h]); return { ...q, x, y, w, h }; }));
    probePanel.render();
    const v = sc.view ?? {};
    if (v.reagent) s.reagent = Math.max(0, rule.reagents.indexOf(v.reagent));
    if (v.low !== undefined) s.low = v.low;
    if (v.high !== undefined) s.high = v.high;
    if (v.tint !== undefined) s.tint = rule.reagents.indexOf(v.tint);
    if (v.tintLow !== undefined) s.tintLow = v.tintLow;
    if (v.tintHigh !== undefined) s.tintHigh = v.tintHigh;
    if (sc.stepsPerFrame && s.ruleSpeed) s.stepsPerFrame = sc.stepsPerFrame;
    note = sc.description ?? '';
    ui.rebuildRule();
  }

  async function selectRule(id: string) {
    // (the device gone, nothing loads on it: the page restarts on the rule asked for)
    if (deviceLost && id !== 'collection') { splash('restarting the GPU…'); restartOn(id); return; }
    if (id === 'collection') {
      // (not a rule: the menus go back to the one running)
      ui.rebuildRule();
      void openCollectionPanel();
      return;
    }
    // a rule with just one scene opens as that scene (most only start properly as their scene sets them up)
    const only = id.startsWith('builtin:') ? SCENES.filter((x) => x.scene.rule === id) : [];
    // (and one with several, when its own start is nothing but plain fills: as its first scene, rather than blank (Dan:
    // Phase-field Bubbles 2 started black))
    const plain = (r: RuleDef) => r.initial.every((o) => o.shape.type === 'everywhere' && o.fill.type === 'constant');
    if (only.length === 1 || (only.length > 1 && plain(BUILTIN_RULES[Number(id.slice(8))]))) id = `scene:${only[0].id}`;
    await checkpoint(true);
    const done = loading(ruleChoices().find((c) => c.id === id)?.label);
    try {
      if (id.startsWith('scene:')) {
        const sc = SCENES.find((x) => x.id === id.slice(6));
        // (unticked 'rules set res': at the field's size, as a rule is (Dan: ⟲ on Mud cracks took 1024 back to 256))
        if (sc) await loadScene(id, sc.scene, s.ruleSize ? undefined : { width: sim.width, height: sim.height });
      } else if (id.startsWith('builtin:') || id.startsWith('find:')) {
        const r = clone(id.startsWith('find:') ? FUZZ_FINDS.find((f) => f.id === id.slice(5))!.rule : BUILTIN_RULES[Number(id.slice(8))]);
        await applyRule(r, { field: 'initial', id, globals: defaultGlobals(r), size: s.ruleSize ? r.size : undefined });
      } else if (id.startsWith('user:')) {
        const u = userRules.get(id.slice(5));
        if (!u) throw new Error('not in My rules any more');
        const r = clone(u.rule);
        await applyRule(r, { field: 'initial', id, globals: defaultGlobals(r), size: s.ruleSize ? r.size : undefined });
      } else if (id.startsWith('saved:')) {
        await loadSavedScene(id);
      } else if (id.startsWith('vti:')) {
        const [, fam, md5] = id.split(':');
        // (unticked 'rules set res': at the field's size, its seed grown to it; a start image comes as cells, the rest as the grid)
        const here = s.ruleSize ? undefined : { width: sim.width, height: sim.height };
        const imp = await presetImport(fam, md5, undefined, here);
        const pickSize = FAMILY_PICKS.find((p) => p.id === id)?.size;
        if (pickSize && !imp.image && s.ruleSize) imp.rule.size = { width: pickSize, height: pickSize };
        const size = s.ruleSize ? imp.rule.size : imp.image ? here : undefined;
        await applyRule(imp.rule, { field: 'initial', id, globals: defaultGlobals(imp.rule), size, image: imp.image, warnings: imp.warnings });
      } else if (id.startsWith('pattern:')) {
        const imp = await loadBundled(id.slice(8));
        await applyRule(imp.rule, { field: 'initial', id, globals: defaultGlobals(imp.rule), size: imp.rule.size, image: imp.image, warnings: imp.warnings });
      }
      history.replaceState(history.state, '', `#rule=${encodeURIComponent(id)}`);
      try {
        localStorage.setItem(LAST_RULE_KEY, id);
      } catch {
        // storage blocked: the app just opens on the default next time
      }
    } catch (e) {
      done();
      // (not when the device went: the page is restarting)
      if (!deviceLost) alert(`Couldn't load ${id}: ${(e as Error).message}`);
      ui.rebuildRule();
    } finally {
      done();
    }
  }

  // a spinner over the view from picking a rule till it shows (Dan: wondering what's happening meanwhile): after 120 ms,
  // so a quick one doesn't flash it, and gone once the new field has been drawn (two frames on)
  const spinner = el('div', { class: 'loading' }, el('div', { class: 'spin' }), el('div', { class: 'loading-name' }));
  let loads = 0;
  function loading(name?: string) {
    const n = ++loads;
    const show = setTimeout(() => {
      spinner.lastElementChild!.textContent = name ? `${name}…` : '';
      stage.append(spinner);
    }, 120);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      clearTimeout(show);
      requestAnimationFrame(() => requestAnimationFrame(() => { if (n === loads) spinner.remove(); }));
    };
  }

  // --- side panel
  const stampPanel = stampSection(stamps, s, (id) => {
    s.stampId = id;
    s.tool = 'stamp';
    stampPanel.render();
    ui.sync();
  }, {
    export: () => download(new Blob([stamps.export()], { type: 'application/json' }), 'rdui-stamps.json'),
    import: async () => {
      const f = await pickFile('.json,application/json');
      if (!f) return;
      try {
        stamps.import(await f.text());
      } catch (e) {
        alert(`Could not import stamps: ${(e as Error).message}`);
      }
    },
  }, () => rule.reagents[s.reagent], () => rule);
  stamps.onChange = () => {
    stampPanel.render(); // also moves the selection off deleted or unlisted stamps
  };

  // recording: the recorder steps the sim itself, so the main loop holds still meanwhile
  let heldRunning = false;
  // (dev: set through window.rdui.eachFrame, e.g. lab/record-app.mjs's erase strokes)
  let recordEachFrame: ((frame: number, total: number) => void | Promise<void>) | null = null;
  const recordPanel = recordSection({
    device, sim: () => sim, view: viewOptions, stepsPerFrame: () => {
      // (as many as possible: the steps it's actually been taking a frame, in whole cycles, rather than the 100000 cap (Dan))
      if (s.stepsPerFrame < UNLIMITED_STEPS) return s.stepsPerFrame;
      const c = rule.stepCycle ?? 1;
      return Math.max(c, Math.round(takenPerFrame / c) * c);
    }, name: () => rule.name, reagents: () => rule.reagents, cycle: () => rule.stepCycle ?? 1,
    eachFrame: (i, n) => recordEachFrame?.(i, n),
    hold: (on) => {
      if (on) {
        heldRunning = s.running;
        s.running = false;
      } else if (heldRunning) s.running = true;
      ui.sync();
    },
  });
  const probePanel = probeSection(probes, () => ({ index: s.reagent, name: rule.reagents[s.reagent] }));
  probes.onSample = probePanel.update;

  /** Start the rule or scene over (and look out for a blow-up afresh). */
  function restart() {
    blowSim = null;
    probes.resetHolds();
    if (/^(scene|saved|builtin|user|pattern):/.test(ruleId)) void selectRule(ruleId);
    else void startOver();
  }
  /** The field started again at its size: a Ready preset from its own seed, grown to fit (Dan: KSE flame puffs came
   *  back as the rule's plain white noise after a restart or a new size, not its hot clusters); else the rule's start. */
  async function startOver() {
    const [, fam, md5] = ruleId.match(/^vti:(\w+):([0-9a-f]{32})$/) ?? [];
    const was = sim, image = fam ? await presetStart(fam, md5, rule.reagents, sim.width, sim.height).catch(() => undefined) : undefined;
    if (sim !== was) return; // (another rule or size meanwhile)
    const f = initialData(sim.width, sim.height, image);
    sim.load(f.state, f.params);
  }
  // the field blowing up (Inf or NaN anywhere), or a pattern dying out (the field gone the same everywhere, having had
  // one: Dan, Big Coral and the cavity trap die at 256²): checked twice a second while running, and a note over the sim
  // offers a restart (once each: it stays away for that field once answered)
  const blowNote = el('div', { class: 'blow-note', hidden: '' });
  stage.append(blowNote);
  let blowSim: Simulation | null = null; // the sim the note was shown (or answered) for
  let patternSim: Simulation | null = null; // the sim last seen with a pattern (not the same everywhere)
  // (and one painted or stamped on: then it dying out is likely meant, e.g. ripples poked that calm down)
  let touchedSim: Simulation | null = null;
  const hideBlow = () => (blowNote.hidden = true);
  // (something that answers for itself instead, the Gallery: it moves on, rather than the show sitting stuck on the note)
  let troubleHook: ((kind: 'blown' | 'flat') => void) | null = null;
  function showBlow(kind: 'blown' | 'flat') {
    blowSim = sim;
    if (troubleHook) { troubleHook(kind); return; }
    const btn = (label: string, f: () => void) => {
      const b = el('button', {}, label);
      b.addEventListener('click', () => { hideBlow(); f(); });
      return b;
    };
    const bigger = sim.width * 2 <= 2048 && sim.width < 1024 ? sim.width * 2 : 0;
    blowNote.replaceChildren(
      el('div', {}, kind === 'blown'
        ? 'The field has blown up (Inf or NaN): a parameter or brush has taken it past what the rule can hold. Step back and restart?'
        : `The pattern has died out: the field is the same everywhere now, so nothing more will happen. Some rules need room to get going and die out on a small grid (this one is ${sim.width}×${sim.height})${bigger ? ': try a bigger one' : ''}.`),
      el('div', { class: 'buttons' },
        btn('Restart', restart),
        ...(kind === 'flat' && bigger ? [btn(`Restart at ${bigger}²`, () => { s.gridSize = bigger; void resizeTo(bigger); })] : []),
        ...(kind === 'blown' ? [btn('Pause', () => { s.running = false; ui.sync(); })] : []),
        btn('Keep going', () => {}),
      ),
    );
    blowNote.hidden = false;
  }
  const ui = buildPanel(panel, s, {
    fillParams: () => fillAll(),
    configurePaint: () => openPaintMenu(s, rule, ruleId, () => ui.sync()),
    savePaint: () => savePaintCfg(s, ruleId),
    shapeWindow: () => void shapeWindow(),
    deleteWindow: () => void deleteWindow(),
    reset: () => {
      blowSim = null;
      const f = initialData(sim.width, sim.height);
      sim.load(f.state, f.params);
    },
    restart,
    // (a field cleared on purpose isn't a pattern dying out)
    clearChemistry: () => { patternSim = null; sim.clearChemistry(); },
    clearAll: () => {
      patternSim = null;
      // a blank field: rest chemistry, no walls, every param at its global value
      const f = initialField({ ...rule, initial: [] }, sim.width, sim.height, globals, 'rest', cellScale);
      sim.load(f.state, f.params);
    },
    // a scene is loaded again (its stamps, walls and probes too); anything else restarts from the rule's pattern
    resize: (size) => void resizeTo(size),
    stepOnce: () => {
      s.running = false;
      pendingSteps++;
      ui.sync();
    },
    saveField,
    saveScene: () => void saveScene(),
    deleteSavedScene: () => void deleteSavedScene(),
    loadField,
    selectRule,
    importRule: async () => {
      const f = await pickFile('.vti,.json,application/json');
      if (!f) return;
      try {
        if (f.name.endsWith('.json')) {
          const added = userRules.import(await f.text());
          await selectRule(`user:${added[0].id}`);
          return;
        }
        const imp = await importReady(await f.text(), f.name);
        await applyRule(imp.rule, { field: 'initial', id: `file:${f.name}`, globals: defaultGlobals(imp.rule), size: imp.rule.size, image: imp.image, warnings: imp.warnings });
      } catch (e) {
        alert(`Couldn't import ${f.name}: ${(e as Error).message}`);
      }
    },
    saveRule: () => void saveRuleAs(),
    deleteRule: () => {
      const id = ruleId.slice(5);
      if (!ruleId.startsWith('user:') || !confirm(`Delete "${rule.name}" from My rules?`)) return;
      userRules.remove(id);
      void selectRule('builtin:0');
    },
    exportRule: () => {
      const u = userRules.get(ruleId.slice(5));
      if (u) download(new Blob([JSON.stringify(u.rule, null, 2)], { type: 'application/json' }), `${u.rule.name.replace(/[^\w-]+/g, '_')}.rdui-rule.json`);
    },
    explore: () => void openExplorer(),
    collection: () => void openCollectionPanel(),
    browse: (query) => openBrowse(query),
    brightnessChanged: () => { autoBrightRun++; },
    thumbnail: () => void makeThumb(),
    fitView: () => void (async () => {
      await checkpoint();
      const v = await reagentSamples((r) => r === s.reagent || r === s.tint);
      const pct = (x: Float32Array): [number, number] | null => x.length ? [x[Math.floor(x.length * 0.01)], x[Math.floor(x.length * 0.99)]] : null;
      const a = pct(v[s.reagent]), t = s.tint >= 0 ? pct(v[s.tint]) : null;
      if (a && a[1] - a[0] > 1e-9) [s.low, s.high] = a;
      if (t && t[1] - t[0] > 1e-9) [s.tintLow, s.tintHigh] = t;
      ui.sync();
    })(),
    customColours: () => void (async () => { await checkpoint(); await fitCustom(); await randomiseCustom(false); })(),
    undo: () => undo(),
    redo: () => redo(),
    canUndo: () => [undos.length > 0, redos.length > 0],
    dice: (menu) => (menu ? openDiceMenu((o) => void rollDice(o)) : void rollDice(diceOptions())),
    autoBrightChanged: () => { if (s.autoBright) startAutoBright(); else autoBrightRun++; },
    fitFleckRange: () => void fitFleckRange(),
    fitCustom: (only?: number) => void fitCustom(only),
    randomiseCustom: () => void randomiseCustom(),
    customStyleChanged: () => {
      if (s.customStyle === 'soft') {
        s.customContrast = rule.view.customContrast ?? 1.2;
        s.customSaturation = rule.view.customSaturation ?? 1;
        s.customGamma = rule.view.customGamma ?? 2;
        s.customHeadroom = rule.view.customHeadroom ?? HEADROOM;
      }
      if (s.palette === 7) void randomiseCustom();
    },
    setGlobal: (name, v) => {
      globals[name] = v;
      sim.setGlobal(name, v);
    },
    setBackground,
    setFeatureSize: () => {
      cellScale = 1 / s.featureSize;
      sim.setCellScale(cellScale);
    },
    toggleUI: (mode?: 'whole' | 'fill' | 'split') => toggleUI(mode),
    // (the Gallery's: painted parameters along a line (pct: the brush, a percent of the width) and over the whole field,
    // whatever tool's in hand; unnamed ones at the Params tool's values)
    paramStroke: (x0: number, y0: number, x1: number, y1: number, pct: number, v: Record<string, number>) => {
      strokes.push({ ax: x0 * sim.width, ay: y0 * sim.height, bx: x1 * sim.width, by: y1 * sim.height, mode: BrushMode.Params, radius: (pct / 100) * sim.width, strength: 1, hardness: 1, paint: rule.paintable.map((n) => v[n] ?? s.paint[n] ?? globals[n]) });
    },
    fillWith: (v: Record<string, number>) => sim.fillParams(rule.paintable.map((n) => v[n] ?? s.paint[n] ?? globals[n])),
    // (the Gallery's own steps a frame for a show: kept, an Auto AFAP queued for the load called off (Dan: CGL defect
    // turbulence still way too fast at 5: Auto AFAP, 2 s on, had put it back up))
    holdSteps: (n: number) => { autoAfapRun++; s.stepsPerFrame = n; },
    windowDemo: (op: 'new' | 'move' | 'shape' | 'off') => windowDemo(op),
    // (the Gallery's: custom colours on only these reagents, rolled in the dice's clip style, those named in dim then
    // turned down by their factor (Dan: Lightning so bright: some fields not drawn, the rest dimmed, to bring out the forks))
    customLook: async (on: string[], dim: Record<string, number>) => {
      s.custom.forEach((c, r) => (c.on = on.includes(rule.reagents[r]) || rule.reagents[r] in dim));
      await rollDice({ ...diceOptions(), rule: false, params: false, palette: false, colours: true, style: 'clip' });
      s.custom.forEach((c, r) => { const k = dim[rule.reagents[r]]; if (k !== undefined) c.color = c.color.map((x) => x * k) as typeof c.color; });
      ui.sync();
    },
    demoStroke: (x0: number, y0: number, x1: number, y1: number, erase = false) => { strokes.push(...toBrush(x0 * sim.width, y0 * sim.height, x1 * sim.width, y1 * sim.height, erase)); },
    currentRule: () => ruleId,
    // (the tool's brush swapped in at once, not at the next frame: the Tour and Gallery set a size straight after, which
    // the swap then filed under the old tool, bringing back the new one's own (Dan: the box's seed ring came out a 20%
    // blob that filled the box and died))
    useTool: (id: string) => { s.tool = id as typeof s.tool; if (s.tool !== brushTool) swapBrush(); },
    onTrouble: (f: ((kind: 'blown' | 'flat') => void) | null) => { troubleHook = f; },
    useSize: (size: number) => resizeTo(size),
    // (the Gallery's everything: every rule, pick, find, bundled pattern and scene; not the collection's browser)
    // (every rule, family pick, find, pattern and scene, once each (Dan: all didn't seem to be all: the scenes had gone in
    // twice, and the family picks, being Ready presets (vti:), not at all); not the Collection's browser, nor a preset
    // from it that's only listed while it runs)
    everything: () => [...new Map(ruleChoices().filter((c) => c.id !== 'collection' && (!c.id.startsWith('vti:') || FAMILY_PICKS.some((p) => p.id === c.id))).map((c) => [c.id, { ...c, description: describeChoice(c.id) }])).values()],
    useRule: (id: string) => selectRule(id),
    // (the Tour and Gallery: everything as it is now, field and all, and a way back to it)
    keep: async () => {
      const c = snapshot();
      await withField(c);
      // (and the tools and brushes as they were: the Gallery's 1000% erase, kept by the Erase tool, had come back after it
      // as a huge brush (Dan: heaps of things load with a radius like 718))
      const tools = structuredClone({ tool: s.tool, toolBrush: s.toolBrush, brushPct: s.brushPct, strength: s.strength, hardness: s.hardness, brushShape: s.brushShape, wallsFeed: s.wallsFeed, customStyle: s.customStyle });
      return async () => {
        undoing = true;
        try { await applyCheckpoint(c); } finally { undoing = false; }
        Object.assign(s, structuredClone(tools));
        brushTool = s.tool;
        ui.sync();
      };
    },
    diceWith: (o: Partial<DiceOptions>) => void rollDice({ ...diceOptions(), ...o }),
    afap,
    afapStatus,
    togglePaintable: (name) => {
      const paintable = rule.paintable.includes(name) ? rule.paintable.filter((n) => n !== name) : [...rule.paintable, name];
      if (paintable.length > 7) {
        alert('At most 7 parameters can be paintable.');
        return;
      }
      applyRule({ ...rule, paintable }, { field: 'carry', keepView: true });
    },
  }, {
    rule: () => rule,
    globals: () => globals,
    choices: ruleChoices,
    isUserRule: () => ruleId.startsWith('user:'),
    currentId: () => ruleId,
    warnings: () => warnings,
    note: () => note,
    bigFeatures: () => stableAtAnySpacing(compiled),
  }, [stampPanel.node, probePanel.node, recordPanel.node]);
  // (a software WebGPU, on the CPU: a note at the top of the panel on getting the GPU going)
  // (or, where the browser doesn't say (Firefox), told by speed: while the splash plays, the simulation held a moment so
  // its frames don't count, a fixed piece of GPU work timed)
  const GPU_SLOW_MS = 80;
  let timingGpu = false; // (said in the status line, and on the splash while it's up)
  async function timeGpu() {
    timingGpu = true;
    splash('timing the GPU…');
    const wasRunning = s.running;
    s.running = false;
    for (let i = 0; i < 50 && inFlight > 0; i++) await new Promise((r) => setTimeout(r, 20));
    try {
      return await gpuSpeedTest(device);
    } finally {
      s.running = wasRunning;
      timingGpu = false;
    }
  }
  const sw = softwareAdapter(adapter);
  {
    const note = sw && softwareGpuNote(sw);
    if (note) panel.querySelector('header')?.after(note);
  }
  const checkSpeed = () => void (sw ? Promise.resolve() : timeGpu().then((ms) => {
    const slow = ms > GPU_SLOW_MS && softwareGpuNote('', ms);
    if (slow) panel.querySelector('header')?.after(slow);
  })).catch(() => { /* the device went: nothing to tell */ });

  if (import.meta.env.DEV) {
    Object.assign(window, {
      rdui: {
        get sim() { return sim; }, get rule() { return rule; }, get globals() { return globals; },
        settings: s, probes, stamps, applyRule, selectRule, randomiseCustom, get ruleId() { return ruleId; }, get hover() { return hover; }, sync: () => ui.sync(),
        get pace() { return { throttle, gpuUse, stepsDone, frameNo }; },
        BrushMode, set eachFrame(f: typeof recordEachFrame) { recordEachFrame = f; },
      },
    });
  }
  // The installed app (a production build) runs offline from the service worker's cache.
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('service worker not registered', e));
  }

  /**
   * The background (unpainted) values of paintable params are their globals: the
   * initial field is filled from them. Changing them retunes every non-wall cell
   * still holding all the old values, read back and rewritten on the CPU; while a
   * rewrite is in flight, further changes (a drag on the F/k map) just queue up.
   */
  let bgBusy = false;
  let bgQueued: Record<string, number> | null = null;
  function setBackground(values: Record<string, number>) {
    bgQueued = { ...bgQueued, ...values };
    if (!bgBusy) void flushBackground();
  }
  async function flushBackground() {
    bgBusy = true;
    while (bgQueued) {
      const values = bgQueued;
      bgQueued = null;
      const target = sim;
      const names = Object.keys(values).filter((n) => rule.paintable.includes(n));
      const old = names.map((n) => Math.fround(globals[n]));
      for (const n of names) {
        globals[n] = values[n];
        sim.setGlobal(n, values[n]);
      }
      const { params } = await target.readRegion(0, 0, target.width, target.height);
      if (target !== sim) continue; // the rule changed meanwhile
      const P4 = target.layout.P * 4;
      const slots = names.map((n) => target.layout.paramNames.indexOf(n));
      let changed = 0;
      for (let i = 0; i < params.length; i += P4) {
        if (params[i] !== 0 || !slots.every((sl, j) => params[i + sl] === old[j])) continue;
        slots.forEach((sl, j) => (params[i + sl] = values[names[j]]));
        changed++;
      }
      if (changed) target.writeRegion(0, 0, target.width, target.height, params);
    }
    bgBusy = false;
    ui.sync();
  }

  async function saveField() {
    const { params, state } = await sim.readRegion(0, 0, sim.width, sim.height);
    const L = sim.layout;
    const blob = encodeSnapshot({
      header: {
        width: sim.width, height: sim.height, probes: probes.toJSON(), rule, globals,
        reagents: L.reagents, paramNames: L.paramNames, S: L.S, P: L.P,
      },
      params, state,
    });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    download(blob, `rdui-${rule.name.replace(/\W+/g, '_')}-${sim.width}x${sim.height}-${stamp}.rdui`);
  }

  async function loadField() {
    const f = await pickFile('.rdui');
    if (!f) return;
    try {
      const snap = decodeSnapshot(await f.arrayBuffer());
      const h = snap.header;
      const r = h.rule ?? clone(GRAY_SCOTT);
      const ok = await applyRule(r, {
        field: { state: snap.state, params: snap.params, reagents: h.reagents, paramNames: h.paramNames, S: h.S, P: h.P },
        size: { width: h.width, height: h.height },
        globals: h.globals ?? defaultGlobals(r),
        id: `file:${f.name}`,
      });
      if (!ok) return;
      probes.load(h.probes ?? []);
      probePanel.render();
      ui.sync();
    } catch (e) {
      alert(`Could not load field: ${(e as Error).message}`);
    }
  }

  // the view: how many cells it spans (the field, or more when tiled fullscreen) and where it starts (pan: ctrl+drag,
  // or two fingers; the field wraps, so it can go any way)
  let tiled = false, tileSpan: [number, number] = [1, 1];
  let pan: [number, number] = [0, 0];
  const viewSpan = (): [number, number] => (tiled ? tileSpan : [sim.width, sim.height]);

  // --- canvas sizing: keep the grid's aspect, as large as the stage allows, at device resolution;
  // filling (the narrow ⛶), as large as covers the stage, the rest cropped
  function fit() {
    const r = stage.getBoundingClientRect();
    const filling = app.classList.contains('fill');
    // fullscreen (the wide ⛶): the whole stage, the field at the size that fits it whole, tiled round it
    tiled = app.classList.contains('ui-hidden') && !filling && !app.classList.contains('split');
    if (tiled) {
      const dpr = window.devicePixelRatio || 1, k = Math.min(1, 4096 / (dpr * Math.max(r.width, r.height)));
      const sc = Math.min(r.width / sim.width, r.height / sim.height);
      tileSpan = [r.width / sc, r.height / sc];
      for (const c of [canvas, overlayCanvas]) {
        c.style.width = `${Math.floor(r.width)}px`;
        c.style.height = `${Math.floor(r.height)}px`;
        c.width = Math.floor(r.width * dpr * k);
        c.height = Math.floor(r.height * dpr * k);
      }
      return;
    }
    // split: the sim gets the first 55% of the stage's longer side (the analysis the rest)
    const split = app.classList.contains('split');
    const bw = split && r.width > r.height ? r.width * 0.55 : r.width, bh = split && r.width <= r.height ? r.height * 0.55 : r.height;
    const scale = filling
      ? Math.min(Math.max(r.width / sim.width, r.height / sim.height), 4096 / (window.devicePixelRatio || 1) / Math.max(sim.width, sim.height))
      : Math.min((bw - (split ? 8 : 24)) / sim.width, (bh - (split ? 8 : 24)) / sim.height);
    const w = Math.max(1, Math.floor(sim.width * scale));
    const h = Math.max(1, Math.floor(sim.height * scale));
    const dpr = window.devicePixelRatio || 1;
    for (const c of [canvas, overlayCanvas]) {
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
      c.width = Math.floor(w * dpr);
      c.height = Math.floor(h * dpr);
    }
  }
  new ResizeObserver(fit).observe(stage);
  fit();

  // hide/show the panel (H, or the ⛶ buttons): the sim alone, fullscreen where allowed; centred
  // whole, filling the screen (cropped), or split with live analysis (analysis.ts). Back (or Esc,
  // leaving fullscreen) brings the panel back: a history entry catches Back where fullscreen isn't granted.
  const analysisCanvas = document.createElement('canvas');
  analysisCanvas.className = 'analysis';
  stage.append(analysisCanvas);
  let analysis: ReturnType<typeof startAnalysis> | null = null;
  function toggleUI(mode: 'whole' | 'fill' | 'split' = 'whole') {
    const hide = !app.classList.contains('ui-hidden');
    app.classList.toggle('ui-hidden', hide);
    app.classList.toggle('fill', hide && mode === 'fill');
    app.classList.toggle('split', hide && mode === 'split');
    analysis?.stop();
    analysis = hide && mode === 'split' ? startAnalysis(analysisCanvas, {
      sim: () => sim, reagents: () => rule.reagents, shown: () => s.reagent,
      colour: (val) => (s.viewMode === 'params' ? null : viewColour({ palette: s.palette, reagent: s.reagent, low: s.low, high: s.high, custom: shownCustom, grade: shownGrade }, val)),
    }) : null;
    if (hide) {
      history.pushState({ rduiHidden: true }, '');
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      if (history.state?.rduiHidden) history.back();
    }
    fit();
  }
  window.addEventListener('popstate', () => app.classList.contains('ui-hidden') && toggleUI());
  document.addEventListener('fullscreenchange', () => !document.fullscreenElement && app.classList.contains('ui-hidden') && toggleUI());

  // --- stamp placement helpers: transform, then remap into the current layout by name
  // A small note by the cursor while the colours blend in or their ranges ease to a new fit (Dan: hard to tell what's
  // going on otherwise): by the pointer while it's over the field, else in the view's lower left corner. It stays a
  // moment after, so a blend that stops and starts doesn't flicker it.
  const easeTip = el('div', { class: 'ease-tip' });
  let pointerAt: [number, number] | null = null, easeSeen = 0;
  function showEasing(now: number) {
    // (only while a range moves enough to see: Auto channels and settling keep a target all the time (Dan: it stuck))
    const fitting = s.palette === 7 && rangesMoving;
    const blending = s.palette === 7 && colourEasing;
    if (blending || fitting) easeSeen = now;
    if (now - easeSeen > 300) { easeTip.remove(); return; }
    if (blending || fitting) easeTip.textContent = blending && fitting ? 'blending colours · fitting' : blending ? 'blending colours' : 'fitting colours to the field';
    if (!easeTip.isConnected) stage.append(easeTip);
    const box = stage.getBoundingClientRect();
    const [x, y] = hover && pointerAt ? [pointerAt[0] - box.left + 16, pointerAt[1] - box.top + 18] : [10, box.height - 30];
    easeTip.style.left = `${Math.min(x, box.width - easeTip.offsetWidth - 6)}px`;
    easeTip.style.top = `${Math.min(y, box.height - easeTip.offsetHeight - 6)}px`;
  }

  let ghostCache: { key: string; stamp: Stamp; image: HTMLCanvasElement; state: Float32Array; params: Float32Array } | null = null;
  // (the soliton maker's, when it's on and its solitons fit the rule: made to order, its heading its own turn)
  const makerOn = () => s.solitonMaker && solitonSizes().some((z) => z.stamp.reagents.join() === rule.reagents.join());
  function placedStamp() {
    const maker = makerOn();
    const base = maker ? null : stamps.get(s.stampId);
    if (!maker && !base) return null;
    const key = maker ? `maker:${s.solKind}:${s.solSize}:${s.solSpeed}:${s.solPhase}:${s.solHeading}:${s.solBreathe}:${s.solBreatheWith}:${s.solGap}:${s.solPairPhase}:${s.solMotion}:${s.reagent}` : `${base!.id}:${s.stampRot}:${s.stampFlip}:${s.reagent}`;
    if (ghostCache?.key !== key) {
      const made = !maker ? null
        : s.solKind === 'pair' ? makeSolitonPair(s.solSize, s.solSpeed, s.solPhase, s.solHeading, s.solGap, s.solPairPhase, s.solMotion)
        : s.solKind === 'breather' ? makeBreather(s.solSize, s.solSpeed, s.solPhase, s.solHeading, s.solBreathe, s.solBreatheWith)
        : makeSoliton(s.solSize, s.solSpeed, s.solPhase, s.solHeading);
      if (maker && !made) return null;
      const stamp = made ?? transformStamp(base!, { rot: s.stampRot, flip: s.stampFlip });
      const f = remapField(stamp, stamp.w * stamp.h);
      ghostCache = { key, stamp, image: stampThumbnail(stamp, Math.max(stamp.w, stamp.h), rule.reagents[s.reagent]), ...f };
    }
    return ghostCache;
  }
  const stampOrigin = (st: Stamp, x: number, y: number) => [Math.round(x - st.w / 2), Math.round(y - st.h / 2)];

  function placeStamp(x: number, y: number) {
    const g = placedStamp();
    if (!g || (!s.placeParams && !s.placeChem)) return;
    touchedSim = sim;
    const [ox, oy] = stampOrigin(g.stamp, x, y);
    if (s.placeChem) void compositeStamp(ox, oy, g.stamp.w, g.stamp.h, g.state, s.placeParams ? g.params : undefined);
    else sim.writeRegion(ox, oy, g.stamp.w, g.stamp.h, g.params);
  }

  /**
   * Add a stamp's chemistry as a deviation from its background (current + stamp − background),
   * so overlapping stamps superpose instead of cutting square seams.
   */
  async function compositeStamp(x: number, y: number, w: number, h: number, state: Float32Array, params?: Float32Array) {
    const W = sim.width, H = sim.height;
    const ox = ((x % W) + W) % W, oy = ((y % H) + H) % H;
    const target = sim;
    const cur = await target.readRegion(ox, oy, w, h);
    if (target !== sim) return; // the rule changed while reading
    sim.writeRegion(ox, oy, w, h, params, compositeOnto(cur.state, state, stampBackground(state, w, h, sim.layout.S, rule.rest.length), sim.layout.S, w * h));
  }

  async function captureStamp(r: Rect) {
    const { params, state } = await sim.readRegion(r.x, r.y, r.w, r.h);
    const L = sim.layout;
    const stamp: Stamp = {
      id: newStampId(), name: `stamp ${stamps.stamps.length + 1}`, w: r.w, h: r.h,
      rule: rule.name, formula: rule.formula, reagents: L.reagents, paramNames: L.paramNames, S: L.S, P: L.P, params, state,
    };
    s.stampRot = 0;
    s.stampFlip = false;
    s.stampId = stamp.id;
    stamps.add(stamp);
    s.tool = 'stamp';
    ui.sync();
  }

  // --- pointer → grid coordinates
  // (through the view's span and pan, wrapped into the field)
  const wrapTo = (v: number, n: number) => v - Math.floor(v / n) * n;
  const toGrid = (e: PointerEvent): [number, number] => {
    const r = canvas.getBoundingClientRect(), [sw, sh] = viewSpan();
    return [wrapTo(((e.clientX - r.left) / r.width) * sw + pan[0], sim.width), wrapTo(((e.clientY - r.top) / r.height) * sh + pan[1], sim.height)];
  };
  const clampToGrid = (x: number, y: number): [number, number] => [
    Math.min(Math.max(x, 0), sim.width),
    Math.min(Math.max(y, 0), sim.height),
  ];

  // (x0, y0: where it started)
  // (pts: the path's last few points, which the spline runs through, drawn one point behind)
  let drag: { x: number; y: number; alt: boolean; x0: number; y0: number; pts: [number, number, number][] } | null = null;

  /**
   * The piece of a centripetal Catmull-Rom spline from p1 to p2 (p0 before, p3 after), as brush strokes: as many
   * straight bits as keep it within ~0.2 cells of the curve (1 where it's straight). Centripetal, so it never
   * overshoots into loops at sharp turns.
   */
  function splineStrokes(p0: number[], p1: number[], p2: number[], p3: number[], alt: boolean): BrushStroke[] {
    const knot = (a: number[], b: number[]) => Math.max(Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])), 1e-3);
    const t1 = knot(p0, p1), t2 = t1 + knot(p1, p2), t3 = t2 + knot(p2, p3);
    const lerp = (a: number[], b: number[], ta: number, tb: number, t: number): [number, number] =>
      [a[0] + ((b[0] - a[0]) * (t - ta)) / (tb - ta), a[1] + ((b[1] - a[1]) * (t - ta)) / (tb - ta)];
    // Barry and Goldman's pyramid
    const at = (u: number): [number, number] => {
      const t = t1 + (t2 - t1) * u;
      const a1 = lerp(p0, p1, 0, t1, t), a2 = lerp(p1, p2, t1, t2, t), a3 = lerp(p2, p3, t2, t3, t);
      return lerp(lerp(a1, a2, 0, t2, t), lerp(a2, a3, t1, t3, t), t1, t2, t);
    };
    const m = at(0.5), dev = Math.hypot(m[0] - (p1[0] + p2[0]) / 2, m[1] - (p1[1] + p2[1]) / 2);
    const n = Math.min(16, Math.max(1, Math.ceil(Math.sqrt(dev / 0.2))));
    // the finger's speed over this piece (cells per ms), for a fluid's push to go with it, as a paddle does
    const ms = p2[2] - p1[2], speed = ms > 0 ? Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / ms : undefined;
    const out: BrushStroke[] = [];
    let a = p1;
    for (let k = 1; k <= n; k++) {
      const b = k === n ? p2 : at(k / n);
      // (in the sim's own time: cells per ms over sim time per ms; paused, the rule's own speed)
      const pushSpeed = speed !== undefined && simPerMs > 1e-6 ? speed / simPerMs : undefined;
      out.push(...toBrush(a[0], a[1], b[0], b[1], alt).map((st) => ((st.mode === BrushMode.Stir || st.mode === BrushMode.Jet) && pushSpeed !== undefined ? { ...st, pushSpeed } : st)));
      a = b;
    }
    return out;
  }
  /** A new point on a freehand drag: draws the spline's piece up to the point before it. */
  function dragTo(x: number, y: number, t: number) {
    const d = drag!, pts = d.pts, last = pts[pts.length - 1];
    if (Math.hypot(x - last[0], y - last[1]) < 0.5) return; // (closer than half a cell: wait for more)
    // (across the field's edge, panned or tiled: the stroke starts again on the other side)
    if (Math.abs(x - last[0]) > sim.width / 2 || Math.abs(y - last[1]) > sim.height / 2) {
      d.pts = [[x, y, t]];
      d.x = x;
      d.y = y;
      return;
    }
    pts.push([x, y, t]);
    if (pts.length > 4) pts.shift();
    if (pts.length >= 3) {
      const n = pts.length;
      strokes.push(...splineStrokes(pts[Math.max(0, n - 4)], pts[n - 3], pts[n - 2], pts[n - 1], d.alt));
    }
    d.x = x;
    d.y = y;
  }
  /** The drag's last piece (up to where it ended), on letting go. */
  function dragEnd() {
    const d = drag;
    if (!d || d.pts.length < 2) return;
    const n = d.pts.length;
    strokes.push(...splineStrokes(d.pts[Math.max(0, n - 3)], d.pts[n - 2], d.pts[n - 1], d.pts[n - 1], d.alt));
  }
  let rectDrag: { x0: number; y0: number; x1: number; y1: number } | null = null;
  /** A line or circle being dragged out (brushShape), painted on release. */
  let shapeDrag: { kind: 'line' | 'circle'; x0: number; y0: number; x1: number; y1: number; alt: boolean } | null = null;
  let hover: [number, number] | null = null;
  // Window (Dan: Move and Shape as one tool, with handles): press on a window to pick it (its cells: those remembering
  // the same centre as where it was pressed, so none of a neighbour pressed against it). Its remembered shape shows as a
  // dashed outline where it's going, with handles, and its size, aspect, angle and squareness go on the sliders. Drag
  // it to move it (its ghost follows; let go, its target moves by the drag, and it crawls there); drag the round handle
  // at the end of its long side to stretch and turn it, the one on its short side to widen it, the square one at its
  // corner to round or square it; or move the sliders. Each writes its memory, and it regrows into it.
  interface Picked { x: number; y: number; cx: number; cy: number; x0: number; kx: number; y0: number; ky: number }
  type Handle = 'long' | 'short' | 'corner';
  let picked: Picked | null = null, picking: Promise<void> | null = null;
  let winDrag: { kind: 'move' | 'new' | Handle; x0: number; y0: number; x: number; y: number; ax?: ReturnType<typeof axes>; units?: ReturnType<typeof memUnits>; cells?: number[]; box?: [number, number, number, number]; image?: HTMLCanvasElement } | null = null;
  let shaping = false, shapeAgain = false;
  function windowAt(state: Float32Array, gx: number, gy: number) {
    const win = rule.windows!, W = sim.width, H = sim.height, S4 = sim.layout.S * 4, ix = (n: string) => rule.reagents.indexOf(n);
    const one = ix(win.carrier), ox = ix(win.ox), oy = ix(win.oy);
    const at = (((Math.floor(gy) % H) + H) % H) * W + (((Math.floor(gx) % W) + W) % W);
    if (!(state[at * S4 + one] > 1e-6)) return null;
    const cx = state[at * S4 + ox] / state[at * S4 + one], cy = state[at * S4 + oy] / state[at * S4 + one];
    const same = (i: number) => {
      const o = state[i * S4 + one];
      if (!(o > 1e-6)) return false;
      let dx = state[i * S4 + ox] / o - cx, dy = state[i * S4 + oy] / o - cy;
      dx -= W * Math.round(dx / W); dy -= H * Math.round(dy / H);
      return dx * dx + dy * dy < 9;
    };
    const seen = new Uint8Array(W * H), cells: number[] = [], q = [at];
    seen[at] = 1;
    while (q.length) {
      const i = q.pop()!, x = i % W, y = (i / W) | 0;
      cells.push(i);
      for (const j of [y * W + (x + 1) % W, y * W + (x + W - 1) % W, ((y + 1) % H) * W + x, ((y + H - 1) % H) * W + x]) {
        if (!seen[j] && same(j)) { seen[j] = 1; q.push(j); }
      }
    }
    // (and where it's going: its target, if it remembers one, else where it is)
    const tq = win.tx ? ix(win.tx) : -1, tcx = tq >= 0 ? state[at * S4 + tq] / state[at * S4 + one] : cx, tcy = tq >= 0 ? state[at * S4 + ix(win.ty)] / state[at * S4 + one] : cy;
    return { at, cells, cx, cy, tcx, tcy };
  }
  // the template's half-axes (in the memory's units): a along its angle, b across, and its power
  const axes = () => { const ra = Math.sqrt(s.winAspect); return { th: (s.winAngle * Math.PI) / 180, a: s.winSize * ra, b: s.winSize / ra, pw: s.winSquare }; };
  // its outline and handles in grid cells, where it's going (moved along by a drag under way)
  function windowOverlay() {
    if (!rule.windows || s.tool !== 'window') return null;
    if (winDrag?.kind === 'new') return newOutline(winDrag);
    if (!picked) return null;
    const p = picked, { th, a, b, pw } = axes(), c = Math.cos(th), sn = Math.sin(th);
    const mv = winDrag?.kind === 'move', cx = p.cx + (mv ? (winDrag!.x - winDrag!.x0) * p.kx : 0), cy = p.cy + (mv ? (winDrag!.y - winDrag!.y0) * p.ky : 0);
    const at = (u: number, v: number): [number, number] => [(cx + c * u - sn * v - p.x0) / p.kx, (cy + sn * u + c * v - p.y0) / p.ky];
    const pts: [number, number][] = [];
    for (let k = 0; k < 120; k++) {
      const t = (2 * Math.PI * k) / 120, ct = Math.cos(t), st = Math.sin(t);
      pts.push(at(Math.sign(ct) * Math.abs(ct) ** (2 / pw) * a, Math.sign(st) * Math.abs(st) ** (2 / pw) * b));
    }
    // (and the × that deletes it, just outside the corner across from the square handle)
    const k = 2 ** (-1 / pw), out = 1 + 14 / Math.hypot(k * a, k * b);
    return { pts, handles: [[...at(a, 0), 'round'], [...at(0, b), 'round'], [...at(k * a, k * b), 'square'], [...at(out * k * a, -out * k * b), 'cross']] as [number, number, 'round' | 'square' | 'cross'][] };
  }
  // a new window being dragged out (Dan: a way to make new ones): from where it was pressed, the drag its long half-axis
  // and its angle, the sliders' aspect and squareness; its outline (null till it's dragged a few cells)
  function newShape(d: NonNullable<typeof winDrag>) {
    const u = d.units!, least = (rule.windows?.min && globals[rule.windows.min]) || 16;
    let dx = d.x - d.x0, dy = d.y - d.y0;
    dx -= sim.width * Math.round(dx / sim.width); dy -= sim.height * Math.round(dy / sim.height);
    if (Math.hypot(dx, dy) < 3) return null;
    const A = Math.max(least * s.winAspect, Math.hypot(dx * u.kx, dy * u.ky)), B = Math.max(least, A / s.winAspect);
    return { cx: u.x0 + u.kx * d.x0, cy: u.y0 + u.ky * d.y0, A, B, th: Math.atan2(dy * u.ky, dx * u.kx) };
  }
  function newOutline(d: NonNullable<typeof winDrag>) {
    const n = d.units && newShape(d);
    if (!n) return null;
    const u = d.units!, c = Math.cos(n.th), sn = Math.sin(n.th), pw = s.winSquare, pts: [number, number][] = [];
    for (let k = 0; k < 120; k++) {
      const t = (2 * Math.PI * k) / 120, ct = Math.cos(t), st = Math.sin(t);
      const a = Math.sign(ct) * Math.abs(ct) ** (2 / pw) * n.A, b = Math.sign(st) * Math.abs(st) ** (2 / pw) * n.B;
      pts.push([(n.cx + c * a - sn * b - u.x0) / u.kx, (n.cy + sn * a + c * b - u.y0) / u.ky]);
    }
    return { pts, handles: [] as [number, number, 'round' | 'square' | 'cross'][] };
  }
  // let go: the new window seeded where it was pressed (none over another window), its memory the shape dragged out,
  // its target where it is; then picked
  async function makeWindow(d: NonNullable<typeof winDrag>) {
    const win = rule.windows, n = d.units && newShape(d);
    if (!win?.seed || !n) return;
    const W = sim.width, H = sim.height, S4 = sim.layout.S * 4, ix = (r: string) => rule.reagents.indexOf(r), one = ix(win.carrier);
    const was = s.running;
    s.running = false;
    try {
      const { state } = await sim.readRegion(0, 0, W, H);
      const L = Math.log(n.A / n.B), size = Math.sqrt(n.A * n.B);
      const mem: [string, number][] = [[win.carrier, 1], [win.ox, n.cx], [win.oy, n.cy], [win.tx, n.cx], [win.ty, n.cy], [win.size, size],
        [win.ea, L * Math.cos(2 * n.th)], [win.eb, L * Math.sin(2 * n.th)], [win.power, s.winSquare]];
      const R = win.seed.r * W, gx = Math.floor(d.x0), gy = Math.floor(d.y0);
      for (let v = -Math.ceil(R); v <= R; v++) for (let u = -Math.ceil(R); u <= R; u++) {
        if (u * u + v * v > R * R) continue;
        const i = (((gy + v) % H + H) % H) * W + (((gx + u) % W + W) % W);
        if (state[i * S4 + one] > 1e-6) continue;
        rule.reagents.forEach((r, k) => { if (!rule.fixed?.includes(r)) state[i * S4 + k] = rule.rest[k] ?? 0; });
        for (const [r, val] of win.seed.set) state[i * S4 + ix(r)] = typeof val === 'number' ? val : val[0] + Math.random() * (val[1] - val[0]);
        for (const [r, val] of mem) state[i * S4 + ix(r)] = val;
      }
      sim.writeRegion(0, 0, W, H, undefined, state);
      const deg = (n.th * 180) / Math.PI;
      s.winSize = Math.round(size); s.winAspect = Math.round((100 * n.A) / n.B) / 100; s.winAngle = Math.round((((deg + 90) % 180) + 180) % 180 - 90);
      picked = { x: d.x0, y: d.y0, cx: n.cx, cy: n.cy, ...d.units! };
      ui.sync();
    } finally {
      s.running = was;
    }
  }
  // the picked window looked up afresh now and then, so its outline follows it (pushed, or its target given way: Dan,
  // an outline left where it had been)
  let refreshing = false;
  async function refreshPicked() {
    if (refreshing || shaping || !picked || !rule.windows) return;
    refreshing = true;
    try {
      const { state } = await sim.readRegion(0, 0, sim.width, sim.height);
      if (!picked || winDrag) return;
      const w = findPicked(state);
      if (!w) { picked = null; return; }
      const u = memUnits(state), W = sim.width, H = sim.height;
      picked = { ...u, x: (((w.cx - u.x0) / u.kx) % W + W) % W, y: (((w.cy - u.y0) / u.ky) % H + H) % H, cx: w.tcx, cy: w.tcy };
    } finally {
      refreshing = false;
    }
  }
  const memUnits = (state: Float32Array) => {
    const win = rule.windows!, S4 = sim.layout.S * 4, ix = (n: string) => rule.reagents.indexOf(n);
    // (with no reagents for where each cell is, the rule's own: span across the field from its corner)
    if (!win.x || !win.y) return { x0: 0, kx: (win.span ?? 1) / sim.width, y0: 0, ky: (win.span ?? 1) / sim.height };
    const x0 = state[ix(win.x)], y0 = state[ix(win.y)];
    return { x0, kx: state[S4 + ix(win.x)] - x0, y0, ky: state[sim.width * S4 + ix(win.y)] - y0 };
  };
  // pressed on a window: picked (its shape onto the sliders), its cells ready to move
  async function pickAt(gx: number, gy: number) {
    const win = rule.windows;
    if (!win) return;
    const { state } = await sim.readRegion(0, 0, sim.width, sim.height);
    const w = windowAt(state, gx, gy);
    if (!w) {
      // empty sea: a new window, dragged out from here (where there's a seed for one)
      picked = null;
      if (winDrag?.kind === 'move' && win.seed) Object.assign(winDrag, { kind: 'new', units: memUnits(state) });
      else winDrag = null;
      return;
    }
    const S4 = sim.layout.S * 4, W = sim.width, m = (n: string) => state[w.at * S4 + rule.reagents.indexOf(n)] / state[w.at * S4 + rule.reagents.indexOf(win.carrier)];
    const e1 = m(win.ea), e2 = m(win.eb);
    s.winSize = Math.round(m(win.size));
    s.winAspect = Math.round(100 * Math.exp(Math.hypot(e1, e2))) / 100;
    s.winAngle = Math.round((0.5 * Math.atan2(e2, e1) * 180) / Math.PI);
    s.winSquare = Math.round(10 * m(win.power)) / 10;
    picked = { x: gx, y: gy, cx: w.tcx, cy: w.tcy, ...memUnits(state) };
    ui.sync();
    if (winDrag?.kind === 'move') {
      // its ghost: the window's cells, faintly
      let x0 = W, y0 = sim.height, x1 = 0, y1 = 0;
      for (const i of w.cells) { const x = i % W, y = (i / W) | 0; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1, image = document.createElement('canvas');
      image.width = bw; image.height = bh;
      const ctx = image.getContext('2d')!, img = ctx.createImageData(bw, bh);
      for (const i of w.cells) img.data.set([102, 217, 255, 90], 4 * ((((i / W) | 0) - y0) * bw + (i % W) - x0));
      ctx.putImageData(img, 0, 0);
      Object.assign(winDrag, { cells: w.cells, box: [x0, y0, bw, bh], image });
    }
  }
  // a handle dragged to (gx, gy): the sliders from where it is (relative to the centre, the short way round)
  // (measured against the axes it had when the drag began, so it never swaps which side it's on part way; the side
  // handle only on its own side: past the centre it stays at the least, rather than flipping over through a sliver
  // (Dan: it popped to the other side and went really thin))
  // (with Shift, a round handle scales it whole, its aspect kept (Dan))
  function dragHandle(kind: Handle, gx: number, gy: number, ax: ReturnType<typeof axes>, keep = false) {
    const p = picked!, { th, a, b, pw } = ax, c = Math.cos(th), sn = Math.sin(th);
    let dx = p.x0 + p.kx * gx - p.cx, dy = p.y0 + p.ky * gy - p.cy;
    dx -= sim.width * p.kx * Math.round(dx / (sim.width * p.kx)); dy -= sim.height * p.ky * Math.round(dy / (sim.height * p.ky));
    // (no half-axis under the rule's least: the window would shrink to nothing and vanish)
    const least = (rule.windows?.min && globals[rule.windows.min]) || 16;
    let A = a, B = b, T = th, P = pw;
    if (kind === 'long') { A = Math.max(least, Math.hypot(dx, dy)); T = Math.atan2(dy, dx); if (keep) B = Math.max(least, (A * b) / a); }
    else if (kind === 'short') { B = Math.max(least, -sn * dx + c * dy); if (keep) A = Math.max(least, (B * a) / b); }
    else {
      const k = Math.min(0.97, Math.max(0.5, 0.5 * ((c * dx + sn * dy) / a + (-sn * dx + c * dy) / b)));
      P = Math.min(12, Math.max(1, -Math.LN2 / Math.log(k)));
    }
    // (the long side kept the long one: past square, it turns a quarter)
    if (B > A) { [A, B] = [B, A]; T += Math.PI / 2; }
    const deg = (T * 180) / Math.PI;
    s.winSize = Math.round(Math.sqrt(A * B));
    s.winAspect = Math.min(4, Math.round((100 * A) / B) / 100);
    s.winAngle = Math.round((((deg + 90) % 180) + 180) % 180 - 90);
    s.winSquare = Math.round(10 * P) / 10;
    ui.sync();
    void shapeWindow();
  }
  // the picked window as it is now: from where it was last seen, if that's still it (it remembers the same target), else
  // from any cell remembering that target (it's crawled off from there towards it; Dan: track it as it changes)
  function findPicked(state: Float32Array) {
    const win = rule.windows!, p = picked!, W = sim.width, H = sim.height, S4 = sim.layout.S * 4, ix = (n: string) => rule.reagents.indexOf(n);
    const one = ix(win.carrier), tx = ix(win.tx), ty = ix(win.ty), span = [W * p.kx, H * p.ky];
    const ours = (i: number) => {
      const o = state[i * S4 + one];
      if (!(o > 1e-6) || state[i * S4 + ix(win.body)] < (win.core ?? 0.2)) return false;
      let dx = state[i * S4 + tx] / o - p.cx, dy = state[i * S4 + ty] / o - p.cy;
      dx -= span[0] * Math.round(dx / span[0]); dy -= span[1] * Math.round(dy / span[1]);
      return dx * dx + dy * dy < 9;
    };
    // (where it was last seen, if a window's there still: kept up to date, so it's this one, whatever its target)
    const at = ((Math.floor(p.y) % H + H) % H) * W + ((Math.floor(p.x) % W + W) % W);
    if (state[at * S4 + one] > 1e-6 && state[at * S4 + ix(win.body)] >= (win.core ?? 0.2)) return windowAt(state, at % W, (at / W) | 0);
    for (let i = 0; i < W * H; i++) if (ours(i)) return windowAt(state, i % W, (i / W) | 0);
    return null;
  }
  // (the Gallery's: the Window tool used as a hand would, on a window chosen at random (Dan: Windows could stay on longer
  // if it used the Window tool): a new one dragged out on empty sea, one moved, one reshaped, one sent off)
  async function windowDemo(op: 'new' | 'move' | 'shape' | 'off') {
    const win = rule.windows;
    if (!win) return;
    const W = sim.width, H = sim.height, S4 = sim.layout.S * 4, ix = (n: string) => rule.reagents.indexOf(n), one = ix(win.carrier), body = ix(win.body);
    const { state } = await sim.readRegion(0, 0, W, H);
    const at = (x: number, y: number) => (((Math.round(y) % H) + H) % H) * W + (((Math.round(x) % W) + W) % W);
    const rnd = (a: number, b: number) => a + Math.random() * (b - a), pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
    if (op === 'new') {
      // empty sea for a good way round (no window within a fifth of the field)
      const R = 0.2 * W;
      for (let tries = 0; tries < 300; tries++) {
        const x = rnd(0, W), y = rnd(0, H);
        let clear = true;
        for (let k = 0; k < 24 && clear; k++) for (const r of [0, R / 3, (2 * R) / 3, R]) if (state[at(x + r * Math.cos((2 * Math.PI * k) / 24), y + r * Math.sin((2 * Math.PI * k) / 24)) * S4 + one] > 1e-6) { clear = false; break; }
        if (!clear) continue;
        const th = rnd(0, Math.PI), len = rnd(0.07, 0.11) * W;
        s.winAspect = Math.round(rnd(1, 2.2) * 100) / 100; s.winSquare = pick([2, 2, 4, 8]);
        await makeWindow({ kind: 'new', x0: x, y0: y, x: x + len * Math.cos(th), y: y + len * Math.sin(th), units: memUnits(state) });
        return;
      }
      return;
    }
    const cores: number[] = [];
    for (let i = 0; i < W * H; i += 7) if (state[i * S4 + one] > 1e-6 && state[i * S4 + body] >= (win.core ?? 0.2)) cores.push(i);
    if (!cores.length) return;
    const i = cores[Math.floor(Math.random() * cores.length)], gx = i % W, gy = (i / W) | 0;
    winDrag = { kind: 'move', x0: gx, y0: gy, x: gx, y: gy };
    await pickAt(gx, gy);
    const d = winDrag as NonNullable<typeof winDrag> | null;
    winDrag = null;
    if (!picked) return;
    if (op === 'move' && d?.cells) {
      const th = rnd(0, 2 * Math.PI), len = rnd(0.12, 0.25) * W;
      await dropWindow({ ...d, x: gx + len * Math.cos(th), y: gy + len * Math.sin(th) });
    } else if (op === 'shape') {
      s.winAspect = Math.round(rnd(1, 2.5) * 100) / 100; s.winAngle = Math.round(rnd(-90, 90)); s.winSquare = pick([2, 3, 5, 8, 12]);
      ui.sync();
      await shapeWindow();
    } else if (op === 'off') await deleteWindow();
  }
  // × (or the panel's Delete): the picked window sent off: where the rule has a dying, set going in its memory (it
  // shrinks away and pops, Dan: a final fanfare); else its cells and a few round them (none another window's) cleared
  // back to rest, memory and all
  async function deleteWindow() {
    const win = rule.windows;
    if (!win || !picked) return;
    const W = sim.width, H = sim.height, S4 = sim.layout.S * 4, one = rule.reagents.indexOf(win.carrier);
    const was = s.running;
    s.running = false;
    try {
      const { state } = await sim.readRegion(0, 0, W, H);
      const w = findPicked(state);
      if (!w) return;
      if (win.die) {
        const die = rule.reagents.indexOf(win.die);
        for (const i of w.cells) state[i * S4 + die] = state[i * S4 + one] * 0.001;
        sim.writeRegion(0, 0, W, H, undefined, state);
        picked = null;
        return;
      }
      const mine = new Uint8Array(W * H);
      w.cells.forEach((i) => (mine[i] = 1));
      const clear = new Uint8Array(W * H), R = 5;
      for (const i of w.cells) {
        const x = i % W, y = (i / W) | 0;
        for (let v = -R; v <= R; v++) for (let u = -R; u <= R; u++) {
          if (u * u + v * v > R * R) continue;
          const j = ((y + v + H) % H) * W + ((x + u + W) % W);
          if (mine[j] || !(state[j * S4 + one] > 1e-6)) clear[j] = 1;
        }
      }
      for (let j = 0; j < W * H; j++) if (clear[j]) rule.reagents.forEach((r, k) => { if (!rule.fixed?.includes(r)) state[j * S4 + k] = rule.rest[k] ?? 0; });
      sim.writeRegion(0, 0, W, H, undefined, state);
      picked = null;
    } finally {
      s.running = was;
    }
  }
  // the sliders (or a handle) moved: the picked window's shape memory rewritten (amounts: × its carrier), in each of its
  // cells; paused between the read and the write, and one at a time (a drag sends many)
  async function shapeWindow() {
    const win = rule.windows;
    if (!win || !picked) return;
    if (shaping) { shapeAgain = true; return; }
    shaping = true;
    const was = s.running;
    s.running = false;
    try {
      do {
        shapeAgain = false;
        const { state } = await sim.readRegion(0, 0, sim.width, sim.height);
        const w = findPicked(state);
        if (!w) { picked = null; break; }
        const S4 = sim.layout.S * 4, ix = (n: string) => rule.reagents.indexOf(n), one = ix(win.carrier), L = Math.log(s.winAspect), th = (s.winAngle * Math.PI) / 180;
        const vals: [number, number][] = [[ix(win.size), s.winSize], [ix(win.ea), L * Math.cos(2 * th)], [ix(win.eb), L * Math.sin(2 * th)], [ix(win.power), s.winSquare]];
        for (const i of w.cells) for (const [r, v] of vals) state[i * S4 + r] = state[i * S4 + one] * v;
        sim.writeRegion(0, 0, sim.width, sim.height, undefined, state);
        // (picked again where it is now: as it reshapes or moves, where it was pressed may fall outside it)
        const u = memUnits(state), W = sim.width, H = sim.height;
        picked = { ...u, x: (((w.cx - u.x0) / u.kx) % W + W) % W, y: (((w.cy - u.y0) / u.ky) % H + H) % H, cx: w.tcx, cy: w.tcy };
      } while (shapeAgain);
    } finally {
      s.running = was;
      shaping = false;
    }
  }
  // let go after dragging it: its target moved by the drag (in its own units, the X, Y it measures where it is with),
  // written into each of its cells' memory (amounts: over the carrier); paused between the read and the write
  async function dropWindow(d: NonNullable<typeof winDrag>) {
    const win = rule.windows;
    if (!win || !d.cells || !picked || Math.hypot(d.x - d.x0, d.y - d.y0) < 0.5) return;
    const W = sim.width, H = sim.height, S4 = sim.layout.S * 4, ix = (n: string) => rule.reagents.indexOf(n);
    const was = s.running;
    s.running = false;
    try {
      const { state } = await sim.readRegion(0, 0, W, H);
      const dx = (d.x - d.x0) * picked.kx, dy = (d.y - d.y0) * picked.ky, one = ix(win.carrier), tx = ix(win.tx), ty = ix(win.ty);
      for (const i of d.cells) { state[i * S4 + tx] += state[i * S4 + one] * dx; state[i * S4 + ty] += state[i * S4 + one] * dy; }
      sim.writeRegion(0, 0, W, H, undefined, state);
      picked = { ...picked, cx: picked.cx + dx, cy: picked.cy + dy };
    } finally {
      s.running = was;
    }
  }
  // Join (Dan: merging not the default, but on purpose, a bridge): two windows made one. Their memories rewritten to one
  // shape: its template's area theirs added, its aspect and angle the spread of their cells together, its squareness
  // theirs weighted by area, centred on them both (and its target there, still); the wall between them (and, apart, a
  // strip from one to the other) filled with the window's state, so the two run together rather than meeting in a wall
  let joinDrag: { x0: number; y0: number; x1: number; y1: number } | null = null;
  async function joinWindows(d: NonNullable<typeof joinDrag>) {
    const win = rule.windows;
    if (!win) return;
    const W = sim.width, H = sim.height, S4 = sim.layout.S * 4, ix = (n: string) => rule.reagents.indexOf(n);
    const was = s.running;
    s.running = false;
    try {
      const { state } = await sim.readRegion(0, 0, W, H);
      const A = windowAt(state, d.x0, d.y0), B = windowAt(state, d.x1, d.y1);
      if (!A || !B || A.cells.includes(B.at)) return;
      const one = ix(win.carrier), m = (i: number, n: string) => state[i * S4 + ix(n)] / state[i * S4 + one];
      const { x0, kx, y0, ky } = memUnits(state);
      // a unit superellipse's area (power p): 4 ∫₀¹ (1 − uᵖ)^(1/p) du
      const unit = (p: number) => { let a = 0; for (let k = 0; k < 400; k++) a += (1 - ((k + 0.5) / 400) ** p) ** (1 / p) / 100; return a; };
      const tmpl = (w: typeof A) => { const sz = m(w.at, win.size), p = m(w.at, win.power); return { area: sz * sz * unit(p), p }; };
      const ta = tmpl(A), tb = tmpl(B), area = ta.area + tb.area, p = (ta.p * ta.area + tb.p * tb.area) / area;
      // their cells' spread, about A's centre (the short way round), in the memory's units
      let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      for (const i of [...A.cells, ...B.cells]) {
        let dx = x0 + kx * (i % W) - A.cx, dy = y0 + ky * ((i / W) | 0) - A.cy;
        dx -= W * kx * Math.round(dx / (W * kx)); dy -= H * ky * Math.round(dy / (H * ky));
        n++; sx += dx; sy += dy; sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      }
      const mx = sx / n, my = sy / n, cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
      const tr = (cxx + cyy) / 2, dd = Math.hypot((cxx - cyy) / 2, cxy);
      const L = 0.5 * Math.log((tr + dd) / Math.max(tr - dd, 1e-9)), th = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
      const cx = A.cx + mx, cy = A.cy + my, size = Math.sqrt(area / unit(p));
      const mem: [string, number][] = [[win.ox, cx], [win.oy, cy], [win.tx, cx], [win.ty, cy], [win.size, size], [win.ea, L * Math.cos(2 * th)], [win.eb, L * Math.sin(2 * th)], [win.power, p]];
      for (const i of [...A.cells, ...B.cells]) for (const [r, v] of mem) state[i * S4 + ix(r)] = state[i * S4 + one] * v;
      // the bridge: cells outside both, near both (the wall where they touch), or on the way from one to the other
      const near = (cells: number[], r: number) => {
        const out = new Uint8Array(W * H);
        for (const i of cells) {
          const x = i % W, y = (i / W) | 0;
          for (let v = -r; v <= r; v++) for (let u = -r; u <= r; u++) if (u * u + v * v <= r * r) out[((y + v + H) % H) * W + ((x + u + W) % W)] = 1;
        }
        return out;
      };
      const inA = new Uint8Array(W * H), inB = new Uint8Array(W * H);
      A.cells.forEach((i) => (inA[i] = 1)); B.cells.forEach((i) => (inB[i] = 1));
      const nA = near(A.cells, 6), nB = near(B.cells, 6), bridge: number[] = [];
      for (let i = 0; i < W * H; i++) if (nA[i] && nB[i] && !inA[i] && !inB[i]) bridge.push(i);
      let ddx = d.x1 - d.x0, ddy = d.y1 - d.y0;
      ddx -= W * Math.round(ddx / W); ddy -= H * Math.round(ddy / H);
      const len = Math.ceil(Math.hypot(ddx, ddy));
      for (let k = 0; k <= len; k++) {
        const px = Math.round(d.x0 + (ddx * k) / len), py = Math.round(d.y0 + (ddy * k) / len);
        for (let v = -3; v <= 3; v++) for (let u = -3; u <= 3; u++) {
          const i = (((py + v) % H + H) % H) * W + (((px + u) % W + W) % W);
          if (u * u + v * v <= 9 && !inA[i] && !inB[i]) bridge.push(i);
        }
      }
      // (the window's own state, as inside A, in what's even through a window; the rest at rest, its inside empty)
      const oneA = state[A.at * S4 + one], memIx = mem.map(([r]) => ix(r));
      const fill = rule.reagents.map((r, j) => [j, win.fill.includes(r) ? state[A.at * S4 + j] : rule.rest[j] ?? 0] as [number, number])
        .filter(([j]) => !rule.fixed?.includes(rule.reagents[j]) && j !== one && !memIx.includes(j));
      for (const i of bridge) {
        for (const [j, v] of fill) state[i * S4 + j] = v;
        state[i * S4 + one] = oneA;
        for (const [r, v] of mem) state[i * S4 + ix(r)] = oneA * v;
      }
      sim.writeRegion(0, 0, W, H, undefined, state);
    } finally {
      s.running = was;
    }
  }
  let ringRadius = s.brushPct, ringUntil = 0; // the radius last shown, and until when

  const dragRect = (): Rect | null => {
    if (!rectDrag) return null;
    const x = Math.floor(Math.min(rectDrag.x0, rectDrag.x1));
    const y = Math.floor(Math.min(rectDrag.y0, rectDrag.y1));
    const x2 = Math.ceil(Math.max(rectDrag.x0, rectDrag.x1));
    const y2 = Math.ceil(Math.max(rectDrag.y0, rectDrag.y1));
    return { x, y, w: Math.max(1, x2 - x), h: Math.max(1, y2 - y) };
  };

  // panning the view: ctrl+drag (mouse or pen), or two fingers (a stroke the first finger began is dropped); one finger
  // left after two carries on panning until it's lifted. Ctrl+double-click puts it back.
  const touches = new Map<number, [number, number]>();
  let panFrom: [number, number] | null = null, touchPan = false;
  const centroid = (): [number, number] => {
    let x = 0, y = 0;
    for (const [tx, ty] of touches.values()) { x += tx; y += ty; }
    return [x / touches.size, y / touches.size];
  };
  function panTo(p: [number, number]) {
    const r = canvas.getBoundingClientRect(), [sw, sh] = viewSpan();
    if (panFrom) pan = [wrapTo(pan[0] - ((p[0] - panFrom[0]) / r.width) * sw, sim.width), wrapTo(pan[1] - ((p[1] - panFrom[1]) / r.height) * sh, sim.height)];
    panFrom = p;
  }
  canvas.addEventListener('dblclick', (e) => { if (e.ctrlKey) pan = [0, 0]; });

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  // Shift-drag sizing the brush: where it started, and the size then
  let sizeFrom: [number, number] | null = null;
  const SIZED_TOOLS = ['seed', 'erase', 'params', 'smooth', 'push', 'wall', 'unwall'];
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      if (touches.size >= 2 || touchPan) {
        drag = null;
        shapeDrag = null;
        rectDrag = null;
        touchPan = true;
        panFrom = centroid();
        return;
      }
    } else if (e.ctrlKey) {
      panFrom = [e.clientX, e.clientY];
      return;
    } else if (e.shiftKey && SIZED_TOOLS.includes(s.tool)) {
      // (Dan: Shift-drag on a painting tool sizes the brush, right bigger, left smaller, its ring where it was pressed)
      sizeFrom = [e.clientX, s.brushPct];
      return;
    }
    const [x, y] = toGrid(e);
    const alt = e.button === 2;
    if (alt && s.tool === 'params') {
      eyedrop(x, y);
      return;
    }
    if (s.tool === 'probe' && alt) {
      const p = probes.hit(x, y);
      if (p) {
        probes.remove(p.id);
        probePanel.render();
      }
      return;
    }
    if (s.tool === 'window') {
      if (alt) return;
      // a handle of the window picked (within ~12 pixels), else a window to pick and maybe drag
      const o = windowOverlay(), tol = 12 / (canvas.clientWidth / viewSpan()[0]), kinds: Handle[] = ['long', 'short', 'corner'];
      const hit = o?.handles.findIndex(([hx, hy]) => Math.hypot(hx - x, hy - y) < tol) ?? -1;
      if (hit === 3) { void deleteWindow(); return; }
      if (hit >= 0) { winDrag = { kind: kinds[hit], x0: x, y0: y, x, y, ax: axes() }; return; }
      winDrag = { kind: 'move', x0: x, y0: y, x, y };
      picking = pickAt(x, y);
      return;
    }
    if (s.tool === 'join') {
      if (!alt) joinDrag = { x0: x, y0: y, x1: x, y1: y };
      return;
    }
    if (s.tool === 'stamp') {
      if (alt) {
        s.tool = 'seed';
        ui.sync();
      } else {
        placeStamp(x, y);
      }
      return;
    }
    if (RECT_TOOLS.has(s.tool)) {
      if (alt) return;
      const [cx, cy] = clampToGrid(x, y);
      rectDrag = { x0: cx, y0: cy, x1: cx, y1: cy };
      return;
    }
    if (s.brushShape !== 'free') {
      shapeDrag = { kind: s.brushShape, x0: x, y0: y, x1: x, y1: y, alt };
      return;
    }
    drag = { x, y, alt, x0: x, y0: y, pts: [[x, y, e.timeStamp]] };
    strokes.push(...toBrush(x, y, x, y, alt));
  });
  canvas.addEventListener('pointermove', (e) => {
    pointerAt = [e.clientX, e.clientY];
    if (e.pointerType === 'touch' && touches.has(e.pointerId)) touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touchPan) {
      if (touches.size) panTo(centroid());
      return;
    }
    if (sizeFrom) {
      s.brushPct = +Math.min(1000, Math.max(0.05, sizeFrom[1] * Math.exp((e.clientX - sizeFrom[0]) / 120))).toPrecision(3);
      ui.sync();
      return;
    }
    if (panFrom) {
      panTo([e.clientX, e.clientY]);
      return;
    }
    canvas.style.cursor = e.ctrlKey ? 'grab' : '';
    const [x, y] = toGrid(e);
    hover = [x, y];
    if (winDrag) {
      winDrag.x = x;
      winDrag.y = y;
      if (winDrag.kind !== 'move' && winDrag.kind !== 'new') dragHandle(winDrag.kind, x, y, winDrag.ax!, e.shiftKey);
      return;
    }
    if (joinDrag) {
      joinDrag.x1 = x;
      joinDrag.y1 = y;
      return;
    }
    if (rectDrag) {
      [rectDrag.x1, rectDrag.y1] = clampToGrid(x, y);
      return;
    }
    if (shapeDrag) {
      shapeDrag.x1 = x;
      shapeDrag.y1 = y;
      return;
    }
    if (!drag) return;
    // every sample the pointer took since the last event (phones take 120-240 a second; events come once a frame)
    const evs = e.getCoalescedEvents?.() ?? [];
    for (const ev of evs.length ? evs : [e]) dragTo(...toGrid(ev), ev.timeStamp);
  });
  // (a finger lifted: pan on from the rest, from where they are)
  function liftTouch(e: PointerEvent) {
    touches.delete(e.pointerId);
    panFrom = touches.size ? centroid() : null;
    if (!touches.size) touchPan = false;
  }
  canvas.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch' && touchPan) { liftTouch(e); return; }
    if (e.pointerType === 'touch') touches.delete(e.pointerId);
    if (panFrom) { panFrom = null; return; }
    if (sizeFrom) { sizeFrom = null; return; }
    if (winDrag) {
      const d = winDrag, p = picking;
      winDrag = null;
      if (d.kind === 'move') void (async () => { await p; await (d.kind === 'new' ? makeWindow(d) : dropWindow(d)); })();
      else if (d.kind === 'new') void makeWindow(d);
      return;
    }
    if (joinDrag) {
      const d = joinDrag;
      joinDrag = null;
      void joinWindows(d);
      return;
    }
    if (drag) dragEnd();
    drag = null;
    if (shapeDrag) {
      const d = shapeDrag;
      shapeDrag = null;
      if (d.kind === 'line') strokes.push(...toBrush(d.x0, d.y0, d.x1, d.y1, d.alt));
      else {
        // a ring of short segments round the centre, about 2 cells each
        const R = Math.hypot(d.x1 - d.x0, d.y1 - d.y0);
        const n = Math.max(12, Math.ceil((2 * Math.PI * R) / 2));
        for (let i = 0; i < n; i++) {
          const a0 = (2 * Math.PI * i) / n, a1 = (2 * Math.PI * (i + 1)) / n;
          strokes.push(...toBrush(d.x0 + R * Math.cos(a0), d.y0 + R * Math.sin(a0), d.x0 + R * Math.cos(a1), d.y0 + R * Math.sin(a1), d.alt));
        }
      }
      return;
    }
    const r = dragRect();
    rectDrag = null;
    if (!r) return;
    if (s.tool === 'probe') {
      // with the circle shape, a round probe (the disc inscribed in the dragged rect)
      if (probes.add(r, undefined, false, s.brushShape === 'circle')) probePanel.render();
    } else if (s.tool === 'capture' && r.w >= 2 && r.h >= 2) {
      captureStamp(r);
    }
  });
  canvas.addEventListener('pointercancel', (e) => {
    if (e.pointerType === 'touch') liftTouch(e);
    else panFrom = null;
    drag = null;
    shapeDrag = null;
    rectDrag = null;
    winDrag = null;
    joinDrag = null;
  });
  canvas.addEventListener('pointerleave', () => (hover = null));
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    s.brushPct = brushStep(e.deltaY < 0 ? 1.15 : 1 / 1.15);
    ui.sync();
  }, { passive: false });

  async function eyedrop(x: number, y: number) {
    const c = await sim.probe(Math.floor(x), Math.floor(y));
    if (!c || c.wall) return;
    rule.paintable.forEach((n, i) => (s.paint[n] = c.params[i + 1]));
    ui.sync();
  }

  /** The brush strokes for a segment of the current tool (cutting walls makes one per wall distance field). */
  /** Fill all: the paint values over the whole field; with Wall or Unwall, that tool's stroke over all of it, at full
   *  strength (Dan: on Unwall it should take every wall away). */
  function fillAll() {
    if (s.tool !== 'wall' && s.tool !== 'unwall') { sim.fillParams(paintValues()); return; }
    const w = sim.width, h = sim.height;
    sim.brushAll(toBrush(0, h / 2, w, h / 2, false).map((b) => ({ ...b, radius: Math.hypot(w, h), strength: 1, hardness: 1 })));
  }

  function toBrush(ax: number, ay: number, bx: number, by: number, alt: boolean): BrushStroke[] {
    let mode: BrushMode;
    switch (s.tool) {
      case 'erase': mode = BrushMode.Erase; break;
      case 'params': mode = BrushMode.Params; break;
      case 'wall': mode = alt ? BrushMode.Unwall : BrushMode.Wall; break;
      case 'unwall': mode = alt ? BrushMode.Wall : BrushMode.Unwall; break;
      case 'smooth': mode = BrushMode.Smooth; break;
      // (a wavefunction fluid: a drag shoves it, a line launches a vortex pair along it)
      case 'push': mode = rule.momentum ? BrushMode.Push : rule.stir ? BrushMode.Stir : rule.vortexPush ? (s.brushShape === 'line' ? BrushMode.Pair : BrushMode.Jet) : rule.doze ? BrushMode.Doze : BrushMode.Seed; break;
      default: mode = alt ? BrushMode.Erase : BrushMode.Seed; break;
    }
    // wave media: the Wall tool draws reflecting or absorbing walls into the rule's wall distance fields
    // (SDF union; Unwall or right-drag cuts them out); the rule turns distance into potential or damping
    const names = layoutOf(rule).paramNames;
    const field = s.wallsReflect && names.includes('reflect_d') ? 'reflect_d' : s.wallsAbsorb && names.includes('absorb_d') ? 'absorb_d'
      : s.wallsTrap && names.includes('trap_d') ? 'trap_d' : null;
    if ((s.tool === 'wall' || s.tool === 'unwall') && field) {
      const up = (s.tool === 'wall') !== alt;
      const sdf = (f: string): BrushStroke => ({
        ax, ay, bx, by, mode: BrushMode.Sdf, radius: brushCells(), strength: 1, hardness: 1, paint: paintValues(),
        slot: names.indexOf(f), clear: up && f === 'reflect_d', base: up ? 1 : -1,
      });
      // drawing adds the ticked kind of wall; cutting removes both kinds, and painted absorption too (Dan: Unwall did
      // nothing to Soliton collisions' borders, which are gamma painted as sponges, not walls)
      if (up && field === 'trap_d') trapsDrawn = true;
      const sponge: BrushStroke[] = !up && rule.paintable.includes('gamma') ? [{
        ax, ay, bx, by, mode: BrushMode.Params, radius: brushCells(), strength: 1, hardness: s.hardness,
        paint: rule.paintable.map((n) => (n === 'gamma' ? globals.gamma ?? 0 : -1e38)),
      }] : [];
      return up ? [sdf(field)] : [...['reflect_d', 'absorb_d', 'trap_d'].filter((f) => names.includes(f)).map(sdf), ...sponge];
    }
    // ordinary walls: sealed, or feeding (FFT rules' walls always feed: see isSealed in rule.ts)
    const fft = rule.laplacian === 'spectral' || rule.laplacian === 'spectral-exact';
    // Erase's right-drag erases everything: the reagents, and every painted parameter (dots, tracks, painted walls) back
    // to its global value (wall distance fields left alone: Unwall cuts those)
    const all: BrushStroke[] = s.tool === 'erase' && alt ? [{
      ax, ay, bx, by, mode: BrushMode.Params, radius: brushCells(), strength: s.strength, hardness: s.hardness,
      paint: rule.paintable.map((n) => (rule.params.find((p) => p.name === n)?.distance ? -1e38 : globals[n])),
    }] : [];
    return [...all, {
      ax, ay, bx, by, mode,
      radius: brushCells(), strength: s.strength, hardness: s.hardness,
      paint: paintValues(),
      seed: rule.reagents.map((r, i) => { const sp = s.seedPaint[r]; return sp ? (sp.on ? sp.value : null) : rule.seed[i] ?? null; }),
      ...(mode === BrushMode.Wall ? { base: s.wallsFeed || fft ? 2 : 1 } : {}),
      // (Smooth: the left-drag blurs the pattern, which people try first; the right, walls and painted params only (Dan))
      ...(mode === BrushMode.Smooth ? { clear: !alt } : mode === BrushMode.Push || mode === BrushMode.Stir ? { clear: alt } : {}),
      // (what Erase and Smooth touch, as Configure paint has them; Erase's right-drag erases everything)
      // (a rule's fixed fields, such as where each cell is, never: erased, they'd be lost)
      ...(mode === BrushMode.Erase ? { mask: rule.reagents.map((r) => !rule.fixed?.includes(r) && ((s.tool === 'erase' && alt) || !s.eraseSkip[r])) } : {}),
      ...(mode === BrushMode.Smooth ? { mask: rule.reagents.map((r) => !rule.fixed?.includes(r) && !s.smoothSkip[r]), skipParams: rule.paintable.filter((n) => s.smoothParamSkip[n]) } : {}),
    }];
  }

  // (dev only, for lab/thumbs.mjs: the choice ids, and a still of the field as shown, as a WebP data URL)
  if (import.meta.env.DEV) Object.assign(window, {
    __rduiChoices: () => ruleChoices().map((c) => c.id),
    // (a parameter's value at a cell, for lab checks of painting)
    __rduiParamAt: async (name: string, x: number, y: number) => {
      const slot = sim.layout.paramNames.indexOf(name), { params } = await sim.readRegion(x, y, 1, 1);
      return slot < 0 ? null : params[slot];
    },
    // (a reagent's value at a cell, for lab checks of the tools)
    __rduiAt: async (name: string, x: number, y: number) => {
      const r = rule.reagents.indexOf(name), { state } = await sim.readRegion(x, y, 1, 1);
      return r < 0 ? null : state[r];
    },
    // (lab: gpuhelp's speed test, as the startup check runs it)
    __rduiGpuSpeed: () => timeGpu(),
    // (the custom palette's light-to-dark spread on the field now, as randomiseCustom judges it)
    __rduiContrast: async () => paletteContrast(await fieldCells()),
    __rduiStill: async (size = 160) => {
      const b = await renderStill(device, sim, viewOptions(), size);
      return await new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.readAsDataURL(b); });
    },
  });

  // --- auto-brightness (Dan: things often come up too dark): a few seconds after a new rule or scene starts, and again as
  // it grows, the field is drawn small at brightness 1 and the brightness set so its brightest parts (the top 0.3%)
  // come near full: never under 1 (unless the middle of the picture is already bright, past 0.55: then down till it's
  // 0.55, to 0.4 at the least), and not so far that the middle of the picture passes half (a few bright spots on a
  // dark ground stay on a dark ground). Moving the slider, or another rule, ends the run (autoBrightRun moves on).
  let autoBrightRun = 0, brightFade = 0;
  function startAutoBright() {
    const run = ++autoBrightRun;
    if (!s.autoBright) return;
    s.brightness = 1;
    // (on through the first minute: a pattern that grows from nearly nothing, as KSE's does, came up blown out when
    // judged only while it was nearly empty; every 3 s, so it follows the growth)
    for (let ms = 2500; ms <= 60000; ms += 3000) setTimeout(() => void measureBright(run), ms);
  }
  async function measureBright(run: number) {
    if (run !== autoBrightRun || !s.autoBright) return;
    // (the fleck palettes stay at 1: their intensity sets how bright they are (Dan))
    if (s.palette === 5 || s.palette === 6) { s.brightness = 1; return; }
    let px: ImageData;
    try {
      px = await stillPixels(device, sim, { ...viewOptions(), brightness: 1 }, 96);
    } catch {
      return;
    }
    if (run !== autoBrightRun) return;
    const l: number[] = [];
    for (let i = 0; i < px.data.length; i += 4) l.push((0.2126 * px.data[i] + 0.7152 * px.data[i + 1] + 0.0722 * px.data[i + 2]) / 255);
    l.sort((a, b) => a - b);
    const top = l[Math.floor(l.length * 0.997)], mid = l[Math.floor(l.length / 2)];
    // (nothing much there yet: nothing to judge by)
    if (top < 0.04) return;
    // (and down, from 1 to 0.4, when the middle of the picture is bright: Dan, KSE plain came up far too bright)
    const up = Math.max(1, Math.min(3, 0.9 / Math.max(top, 0.01), mid > 0.01 ? 0.5 / mid : 3));
    const b = mid > 0.55 ? Math.max(0.4, 0.55 / mid) : up;
    // (Dan: faded over most of a second rather than snapped; moving the slider or another rule stops it where it is)
    const from = s.brightness, t0 = performance.now(), fade = ++brightFade;
    const tick = (now: number) => {
      if (run !== autoBrightRun || fade !== brightFade) return;
      const u = Math.min(1, (now - t0) / 800), e = u * u * (3 - 2 * u);
      s.brightness = Math.round((from + (b - from) * e) * 100) / 100;
      ui.sync();
      if (u < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // --- undo and redo (Dan: undo a roll, and more generally): a checkpoint is the rule, its parameters and the view's
  // settings, taken before a roll, a rule or scene picked, a resize, or any change made in the panel (a gesture's first
  // input). Those that start the field over keep the field too, so undoing them brings back what was showing; only the
  // newest few keep theirs (fields are big). Painting on the field isn't undone (yet).
  const snapshot = (): Checkpoint => ({
    ruleId, globals: { ...globals },
    settings: JSON.stringify(Object.fromEntries(Object.entries(s).filter(([k]) => !NOT_UNDONE.has(k)))),
  });
  const same = (a: Checkpoint, b: Checkpoint) => a.ruleId === b.ruleId && a.settings === b.settings && JSON.stringify(a.globals) === JSON.stringify(b.globals);
  async function withField(c: Checkpoint) {
    const mb = (sim.width * sim.height * (sim.layout.S + sim.layout.P) * 16) / 2 ** 20;
    if (mb > UNDO_FIELD_MB) return;
    try {
      const { state, params } = await sim.readRegion(0, 0, sim.width, sim.height);
      c.field = { state, params, width: sim.width, height: sim.height };
    } catch {
      // (the field went while it was read: a rule change)
    }
  }
  function push(stack: Checkpoint[], c: Checkpoint) {
    const top = stack[stack.length - 1];
    // (the same as the last: just its field, if it hadn't one)
    if (top && same(top, c)) { top.field ??= c.field; return; }
    stack.push(c);
    if (stack.length > UNDO_MAX) stack.shift();
    stack.slice(0, -UNDO_FIELDS).forEach((x) => delete x.field);
    // (and no more than UNDO_ALL_MB of fields across both stacks, newest kept)
    let total = 0;
    for (const x of [...undos, ...redos].reverse()) {
      if (!x.field) continue;
      total += (x.field.state.byteLength + x.field.params.byteLength) / 2 ** 20;
      if (total > UNDO_ALL_MB) delete x.field;
    }
  }
  /** Remember how things are, before a change (`field`: the field too, for a change that starts it over). */
  async function checkpoint(field = false, c = snapshot()) {
    if (undoing) return;
    if (field) await withField(c);
    push(undos, c);
    redos.length = 0;
    // (the undo buttons, after the change's own handlers: syncing at once, from inside the change's event, put the
    // control back to its old value before its handler read it — every checkbox and menu in the panel stopped working)
    setTimeout(() => ui.sync());
  }
  // any change made in the panel or the header: the state as the gesture began (a press, a key), taken at its first input
  let before: Checkpoint | null = null;
  const inPanel = (t: EventTarget | null) => t instanceof Element && !!t.closest('#panel') && !t.closest('.undo-btns');
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, (e) => { if (inPanel(e.target)) before = snapshot(); }, true);
  for (const type of ['input', 'change']) document.addEventListener(type, (e) => {
    if (!before || !inPanel(e.target)) return;
    const c = before;
    before = null;
    void checkpoint(false, c);
  }, true);
  // a checkpoint put back: its rule, settings, globals, and its field if it kept one
  async function applyCheckpoint(c: Checkpoint) {
    const was = JSON.parse(c.settings) as Partial<Settings>;
    if (c.ruleId !== ruleId) await selectRule(c.ruleId);
    // (its size: the field's, else the grid it was set to)
    const size = c.field ? (c.field.width === c.field.height ? c.field.width : 0) : was.gridSize ?? 0;
    const resize = c.field ? c.field.width !== sim.width || c.field.height !== sim.height : size !== full.width;
    if (size && resize) await resizeTo(size);
    if (c.field && c.field.width === sim.width && c.field.height === sim.height) sim.load(c.field.state, c.field.params);
    Object.assign(s, structuredClone(was));
    globals = { ...c.globals };
    for (const [k, v] of Object.entries(globals)) sim.setGlobal(k, v);
    cellScale = 1 / s.featureSize;
    sim.setCellScale(cellScale);
    // (what loading the rule set going is undone too: its random colours, its fit, its brightness)
    settle = null; fits = []; customAutoRandomise = false; autoBrightRun++;
    ui.rebuildRule();
    ui.sync();
  }
  async function stepHistory(from: Checkpoint[], to: Checkpoint[]) {
    const now = snapshot();
    // (skip any that are how things are now)
    while (from.length && same(from[from.length - 1], now) && !from[from.length - 1].field) from.pop();
    const c = from.pop();
    if (!c || undoing) return;
    undoing = true;
    try {
      // where we are, to come back to (with the field, if going there starts it over)
      if (c.field || c.ruleId !== ruleId) await withField(now);
      push(to, now);
      await applyCheckpoint(c);
    } finally {
      undoing = false;
    }
  }
  const undo = () => void stepHistory(undos, redos);
  const redo = () => void stepHistory(redos, undos);

  // --- 🎲: what the dice's menu ticks (dice.ts), in order: a rule or scene, its parameters, the palette, colours, grading
  async function rollDice(o: DiceOptions) {
    await checkpoint(true);
    const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    let fresh = false;
    if (o.rule) {
      const all = ruleChoices().filter((c) => c.id !== 'collection' && c.id !== ruleId);
      const fam = all.find((c) => c.id === ruleId)?.group ?? ruleChoices().find((c) => c.id === ruleId)?.group;
      const pool = o.ruleScope === 'family' ? all.filter((c) => c.group === fam) : all;
      const next = pick(pool.length ? pool : all);
      if (next) { await selectRule(next.id); fresh = true; }
    }
    if (o.params) {
      for (const p of rule.params) {
        if (p.distance || p.name === 'timestep' || !(p.name in globals)) continue;
        const v = Math.min(p.max, Math.max(p.min, globals[p.name] + (Math.random() * 2 - 1) * o.amount * (p.max - p.min)));
        globals[p.name] = v;
        sim.setGlobal(p.name, v);
      }
      ui.rebuildRule();
    }
    // (not the fleck palettes: they want three particular reagents)
    if (o.palette) s.palette = pick(PALETTES.filter((p) => p.id !== 5 && p.id !== 6)).id;
    if (o.grade) { s.customGamma = rnd(0.6, 2.6); s.customContrast = rnd(0.9, 1.6); s.customSaturation = rnd(0.7, 1.6); }
    if (o.colours) {
      if (!o.palette) s.palette = 7;
      const style = o.style === 'either' ? pick(['soft', 'clip'] as const) : o.style;
      if (style !== 'keep' && style !== s.customStyle) {
        s.customStyle = style;
        // (back to the rule's grading for soft, as the View tab's style menu does; clip sets its own)
        if (style === 'soft') {
          s.customContrast = rule.view.customContrast ?? 1.2;
          s.customSaturation = rule.view.customSaturation ?? 1;
          s.customGamma = rule.view.customGamma ?? 2;
          s.customHeadroom = rule.view.customHeadroom ?? HEADROOM;
        }
      }
      if (s.palette === 7) await randomiseCustom();
    }
    if (o.restart && !fresh) restart();
    ui.sync();
  }

  // --- 📷: the view now as the picker's thumbnail for what's running (Dan: to make thumbs for some things), kept in this
  // browser (the picker shows it over the bundled one) and downloaded, named for public/thumbs
  const THUMB_KEY = 'rdui-thumb:';
  async function makeThumb() {
    const id = ruleId;
    try {
      const blob = await renderStill(device, sim, viewOptions(), 176);
      const url = await new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.readAsDataURL(blob); });
      try { localStorage.setItem(THUMB_KEY + id, url); } catch { /* full, or no storage: the download still has it */ }
      download(blob, thumbName(id));
    } catch (e) {
      alert(`Couldn't make the thumbnail: ${(e as Error).message}`);
    }
  }

  /** Every rule and scene as thumbnails, with a find box (picker.ts): the 🔍 button, or `/`. */
  // a choice's description, as the picker and the Gallery show it
  function describeChoice(id: string): string | undefined {
    const kind = id.slice(0, id.indexOf(':')), rest = id.slice(id.indexOf(':') + 1);
    if (kind === 'builtin') return BUILTIN_RULES[+rest]?.description;
    if (kind === 'find') return FUZZ_FINDS.find((f) => f.id === rest)?.rule.description;
    if (kind === 'scene') return SCENES.find((x) => x.id === rest)?.scene.description;
    if (kind === 'user') return userRules.get(rest)?.rule.description;
    if (kind === 'vti') return FAMILY_PICKS.find((p) => p.id === id)?.note;
    if (id === 'collection') return 'Dan\'s whole Ready collection (163 families, 1551 presets) as a tree with live previews, drag to blend. Its presets turn up here too when you type';
    return undefined;
  }
  function openBrowse(query?: string) {
    openPicker({
      choices: ruleChoices, current: ruleId, query, select: (id) => void selectRule(id),
      // (my rules and saved scenes, not in git, as newest; collection presets as oldest)
      localThumb: (id) => { try { return localStorage.getItem(THUMB_KEY + id) ?? undefined; } catch { return undefined; } },
      added: (id) => (ADDED as Record<string, number>)[id] ?? (/^(user|saved):/.test(id) ? Infinity : 0),
      describe: describeChoice,
      // the collection's presets (lab/vti-search.py), found by name, family or folder
      more: async () => {
        const rows: [string, string, string, string, number, string][] = await (await fetch(`${import.meta.env.BASE_URL}vti/search.json`)).json();
        return rows.map(([fam, famName, name, md5, thumb, folder]) => ({
          id: `vti:${fam}:${md5}`, label: name, group: 'Ready collection', sub: `collection · ${famName}`, extra: `${famName} ${folder}`,
          thumb: thumb ? `${import.meta.env.BASE_URL}vti/thumbs/${md5}.webp` : null,
        }));
      },
    });
  }

  // --- keyboard
  // A menu keeps focus after a choice, which would swallow the tool and view keys: let it go.
  document.addEventListener('change', (e) => { if (e.target instanceof HTMLSelectElement) e.target.blur(); });
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    if (e.ctrlKey || e.metaKey) {
      if (e.key === 'z' && !e.shiftKey) undo();
      else if (e.key === 'Z' || e.key === 'y' || (e.key === 'z' && e.shiftKey)) redo();
      else if (e.key === 's') saveField();
      else if (e.key === 'o') loadField();
      else return;
      e.preventDefault();
      return;
    }
    const n = rule.reagents.length;
    const tool = TOOLS.find((t) => t.key === e.key);
    if (tool) s.tool = tool.id;
    else if (e.key === ' ') { s.running = !s.running; e.preventDefault(); }
    else if (e.key === '.') { s.running = false; pendingSteps++; }
    // a step of 15% (at least a cell), so big brushes don't take a hundred presses
    else if (e.key === '[') s.brushPct = brushStep(1 / 1.15);
    else if (e.key === ']') s.brushPct = brushStep(1.15);
    else if (e.key === 'f') fillAll();
    else if (e.key === 'r') { const f = initialData(sim.width, sim.height); sim.load(f.state, f.params); }
    else if (e.key === 'c') sim.clearChemistry();
    else if (e.key === 'v') s.reagent = (s.reagent + 1) % n;
    else if (e.key === 't') s.tint = s.tint + 1 >= n ? -1 : s.tint + 1;
    else if (e.key === 'q' && makerOn()) s.solHeading = (s.solHeading + 15) % 360;
    else if (e.key === 'e' && makerOn()) s.solHeading = (s.solHeading + 345) % 360;
    else if (e.key === 'q') s.stampRot = (s.stampRot + 3) % 4;
    else if (e.key === 'e') s.stampRot = (s.stampRot + 1) % 4;
    else if (e.key === 'x') s.stampFlip = !s.stampFlip;
    else if (e.key === 'h') toggleUI();
    else if (e.key === '/') { e.preventDefault(); openBrowse(); return; }
    else if (e.key === 'Escape') { drag = null; rectDrag = null; }
    else return;
    ui.sync();
    if (e.key === 'v') { probePanel.update(); stampPanel.render(); }
    if (e.key === 'q' || e.key === 'e' || e.key === 'x') stampPanel.render();
  });

  const colourRank = (n: string) => (trapsDrawn ? ['absorb_d', 'reflect_d', 'V', 'trap_d'] : ['absorb_d', 'reflect_d', 'V', 'gamma']).indexOf(n) >>> 0;

  function viewOptions(): ViewOptions {
    return {
      mode: s.viewMode,
      palette: s.palette,
      reagent: s.reagent,
      low: s.low,
      high: s.high,
      tint: s.tint,
      tintLow: s.tintLow,
      tintHigh: s.tintHigh,
      tintStrength: s.tintStrength,
      hueShape: s.hueShape,
      hueOffset: s.hueOffset,
      fleckLow: s.fleckLow,
      fleckHigh: s.fleckHigh,
      fleckGain: s.fleckGain,
      ...blendedCustom(),
      showWalls: s.showWalls,
      brightness: s.brightness,
      span: viewSpan(),
      offset: pan,
      paramMix: s.showParamMix ? (rule.view.paramMix ?? []).map((m) => ({ slot: layoutOf(rule).paramNames.indexOf(m.param), low: m.low ?? 0, high: m.high, color: m.color })).filter((m) => m.slot >= 0) : [],
      // param map / outline colours go red, green, blue, orange in this order: absorbing walls red, reflecting
      // walls green, potential V blue, damping gamma (or traps, once drawn) orange, whatever order a scene lists them in
      paramSlots: [...rule.paintable].sort((a, b) => colourRank(a) - colourRank(b)).slice(0, 4).map((n) => {
        const spec = rule.params.find((p) => p.name === n)!;
        return { slot: layoutOf(rule).paramNames.indexOf(n), min: spec.min, max: spec.max, distance: !!spec.distance, base: spec.distance ? globals.wall_grow ?? 0 : globals[n] };
      }),
    };
  }

  // --- frame loop
  let frames = 0;
  let frameNo = 0;
  let stepsDone = 0, stepsTotal = 0; // (stepsTotal: never reset, for AFAP)
  // (the steps a frame actually taken lately: what 'as many as possible' comes to, for the recorder)
  let takenPerFrame = 0;
  // how fast sim time goes, per ms of real time (eased): to turn a drag's speed into the sim's own
  let simPerMs = 0;
  let lastStat = performance.now();
  let stats = '';
  // (the frame rate in the panel's header too)
  let fpsEl: HTMLElement | null = null;

  /**
   * The custom palette eased toward its settings (colours, fits, powers and grading), so new colours
   * blend in over about s.colourBlend seconds rather than jumping; a reagent switched on or off fades
   * in or out. A change of reagents snaps.
   */
  function blendedCustom() {
    const t = performance.now(), dt = (t - blendT) / 1000;
    blendT = t;
    const k = s.colourBlend > 0 ? 1 - Math.exp((-3 * dt) / s.colourBlend) : 1;
    if (shownCustom.length !== s.custom.length) shownCustom = structuredClone(s.custom);
    const ease = (a: number, b: number) => a + (b - a) * k;
    shownCustom = shownCustom.map((c, r) => {
      const to = s.custom[r];
      // a channel switched off keeps its fit and fades its colour to black
      const col = to.color.map((x) => (to.on ? x : 0));
      const flip = ease(c.flip ?? (c.reverse ? 1 : 0), to.reverse ? 1 : 0);
      return { on: c.on || to.on, low: to.low, high: to.high, power: ease(c.power, to.power), flip, cyclic: to.cyclic, color: c.color.map((x, i) => ease(c.on ? x : 0, col[i])) as [number, number, number] };
    }).map((c, r) => (!s.custom[r].on && Math.max(...c.color) < 1e-3 ? { ...c, on: false } : c));
    shownGrade = [s.customContrast, s.customSaturation, s.customGamma].map((x, i) => ease(shownGrade[i], x));
    // (still on its way: for the note by the cursor)
    const grade = [s.customContrast, s.customSaturation, s.customGamma];
    colourEasing = shownCustom.some((c, r) => { const to = s.custom[r]; return Math.abs(c.power - to.power) > 1e-3 || Math.abs((c.flip ?? 0) - (to.reverse ? 1 : 0)) > 1e-3 || c.color.some((x, i) => Math.abs(x - (to.on ? to.color[i] : 0)) > 2e-3); })
      || shownGrade.some((g, i) => Math.abs(g - grade[i]) > 1e-3);
    // solo: only the soloed channels, at once and at their own colours (switched on or not); the blend carries on beneath
    const solo = s.custom.some((c) => c.solo);
    const custom = solo ? shownCustom.map((c, r) => { const to = s.custom[r]; return to.solo ? { on: true, low: to.low, high: to.high, power: to.power, reverse: to.reverse, cyclic: to.cyclic, color: to.color } : { ...c, on: false }; }) : shownCustom;
    return { custom, customContrast: shownGrade[0], customSaturation: shownGrade[1], customGamma: shownGrade[2] };
  }

  let brushTool = s.tool; // the tool the brush settings belong to
  function swapBrush() {
    s.toolBrush[brushTool] = { brushPct: s.brushPct, strength: s.strength, hardness: s.hardness, brushShape: s.brushShape };
    Object.assign(s, s.toolBrush[s.tool] ?? {});
    brushTool = s.tool;
  }
  function frame() {
    // two frames' work in flight at most: wait, rather than queue more behind them. (Two, not one: a browser whose
    // done-signal comes late (Firefox: ~60 ms after) held every frame for it, so ~10 fps at most whatever the work (Dan))
    // (unless the oldest's done-signal is 5 s late: one that never comes (a lost device, or a browser's WebGPU dropping it)
    // had held every frame since, looking paused (Dan: meta-GS timeworms, Firefox))
    if (inFlight >= 2 && performance.now() - busySince < 5000) { requestAnimationFrame(frame); return; }
    if (inFlight >= 2) { console.warn('a frame\'s GPU work never said it was done: carrying on'); inFlight = 0; }
    // each tool keeps its own brush (radius, strength, hardness, shape): changing tool (button, key or stamp) puts the
    // old one's away and brings the new one's back, so a small seed and a big erase are a tool switch apart
    if (s.tool !== brushTool) { swapBrush(); ui.sync(); }
    // wander: a randomise every wanderEvery seconds, while the custom palette shows
    if (!s.customWander || s.palette !== 7 || customAutoRandomise) wanderT = performance.now();
    else if (performance.now() - wanderT > s.wanderEvery * 1000) {
      wanderT = performance.now();
      void randomiseCustom(false, 1); // new colours and powers; the ranges stay
    }
    if (strokes.length) touchedSim = sim;
    sim.brushAll(strokes.splice(0));

    const enc = device.createCommandEncoder();
    // steps per frame means per 1/60 s: phones raise the refresh rate (to 120 Hz) while touched,
    // which made painting run the sim faster. Never more per frame than set, so slow frames don't pile up.
    const t = performance.now();
    const elapsed = Math.max(0, t - lastFrameT);
    lastFrameT = t;
    if (t - busyT > 250) {
      gpuUse = busyMs / (t - busyT);
      // ease the steps down when over the share, back up (to all of steps/frame) when under
      // (at a tenth, steps that were the GPU's time would have brought it under its share: still over, they weren't)
      if (throttle <= 0.1 && gpuUse > s.gpuShare) easeHelps = false;
      // (the steps did matter: back to where it was, rather than climbing from a tenth)
      if (easeProbe === 'probing' && t - easeT >= 500) { easeProbe = 'done'; if (easeHelps) throttle = easeWas; }
      if (easeProbe === 'wait' && t - easeT > 1000 && s.gpuShare < 1 && gpuUse > s.gpuShare) { easeProbe = 'probing'; easeT = t; easeWas = throttle; throttle = 0.1; }
      else if (easeProbe !== 'probing') throttle = s.gpuShare >= 1 || !easeHelps ? 1 : Math.min(1, Math.max(0.01, throttle * Math.min(1.25, Math.max(0.5, s.gpuShare / Math.max(gpuUse, 1e-3)))));
      busyMs = 0;
      busyT = t;
    }
    // (where frames are slow for want of drawing them, not the steps (easeHelps off), a frame makes up the time it took,
    // to 6 frames' worth: Firefox's ~10 fps ran the field at a sixth of its pace)
    const most = s.stepsPerFrame * (easeHelps ? 1 : 6);
    const due = s.running ? Math.min(most, s.stepsPerFrame * throttle * elapsed / (1000 / 60) + stepCarry) : 0;
    // (whole cycles only, for a rule that takes turns at passes)
    const cycle = rule.stepCycle ?? 1;
    // no frame's steps over ~400 ms of GPU work, by what a step has taken (a phone's GPU driver kills a batch that runs
    // for seconds, and the page with it: Dan's, on Mud cracks' 200 a frame, more when catching up, even at 256²); a new
    // field's cost unknown, a few cycles till it's measured
    if (stepMsSim !== sim) { stepMs = 0; stepMsSim = sim; }
    // (on a phone ~50 ms: its GPU isn't shared out mid-batch, so a long one holds up the screen, every app's, till it's
    // done: Dan's phone went sluggish all over on Mud cracks)
    const budget = stepMs > 0 ? Math.max(cycle, Math.floor((phone ? 50 : 400) / stepMs / cycle) * cycle) : 4 * cycle;
    const run = Math.min(budget, Math.floor(due / cycle) * cycle);
    stepCarry = s.running ? Math.min(due - run, s.stepsPerFrame) : 0;
    const n = settingUp ? 0 : run + pendingSteps * cycle;
    pendingSteps = 0;
    sim.step(enc, n);
    stepsDone += n;
    stepsTotal += n;
    if (elapsed > 0 && elapsed < 250) simPerMs += ((n * (globals.timestep ?? 1)) / (rule.stepCycle ?? 1) / elapsed - simPerMs) * 0.1; // (a cycle of passes is one timestep)
    sim.render(enc, ctx.getCurrentTexture().createView(), canvas.width, canvas.height, viewOptions());
    device.queue.submit([enc.finish()]);
    const sent = performance.now();
    if (inFlight++ === 0) busySince = sent;
    // (the GPU's busy time as the union of the frames' spans, not their sum: two in flight overlap)
    const stepped = n, onSim = sim;
    void device.queue.onSubmittedWorkDone().then(() => {
      const done = performance.now();
      // (a step's cost, from frames with enough steps that the draw and the wait don't swamp it; high-side biased: an
      // over-estimate only slows things, an under-estimate can hang the GPU)
      if (stepped >= 4 * (rule.stepCycle ?? 1) && onSim === stepMsSim) {
        const per = (done - Math.max(sent, lastDone)) / stepped;
        stepMs = stepMs > 0 ? (per > stepMs ? per : stepMs + (per - stepMs) * 0.2) : per;
      }
      busyMs += done - Math.max(sent, lastDone);
      lastDone = done;
      inFlight = Math.max(0, inFlight - 1);
      if (inFlight) busySince = done;
    });

    if (++frameNo % PROBE_SAMPLE_EVERY === 0) probes.sample(sim);
    if (s.tool === 'window' && picked && !winDrag && frameNo % 10 === 0) void refreshPicked();

    let ghost: Ghost | null = null;
    if (winDrag?.image) {
      const [bx, by, bw, bh] = winDrag.box!;
      ghost = { x: bx + winDrag.x - winDrag.x0, y: by + winDrag.y - winDrag.y0, w: bw, h: bh, image: winDrag.image };
    }
    if (s.tool === 'stamp' && hover) {
      const g = placedStamp();
      if (g) {
        const [x, y] = stampOrigin(g.stamp, hover[0], hover[1]);
        ghost = { x, y, w: g.stamp.w, h: g.stamp.h, image: g.image };
      }
    }
    const shape = shapeDrag ? { ...shapeDrag, r: brushCells() } : joinDrag ? { kind: 'line' as const, ...joinDrag, r: 2 } : null;
    // the brush's size, for a moment after its radius changes (at the pointer, or the field's middle), fading out
    const tNow = performance.now();
    if (s.brushPct !== ringRadius) { ringRadius = s.brushPct; ringUntil = tNow + 1500; }
    const ring = tNow < ringUntil && !shapeDrag
      ? { x: hover ? hover[0] : sim.width / 2, y: hover ? hover[1] : sim.height / 2, r: brushCells(), a: Math.min(1, (ringUntil - tNow) / 500) } : null;
    overlay.draw(sim.width, sim.height, probes.probes, s.reagent, dragRect(), s.tool === 'probe' ? '#ffcc66' : '#66d9ff', ghost, shape, ring, { span: viewSpan(), offset: pan },
      windowOverlay());

    frames++;
    const now = performance.now();
    if (now - lastStat > 500) {
      const dt = (now - lastStat) / 1000;
      fpsEl ??= document.querySelector<HTMLElement>('#panel header .fps');
      // (and the simulation's own rate, steps a second: much of a frame can be drawing (Dan: fps hard to read))
      const sps = stepsDone / dt, short = sps >= 1e6 ? `${(sps / 1e6).toFixed(1)}M` : sps >= 1e3 ? `${(sps / 1e3).toFixed(sps >= 1e4 ? 0 : 1)}k` : sps.toFixed(0);
      if (fpsEl) { fpsEl.textContent = `${(frames / dt).toFixed(0)} fps · ${short} steps/s`; fpsEl.title = 'frames drawn a second · simulation steps a second'; }
      stats = `${timingGpu ? 'timing the GPU… · ' : ''}${(frames / dt).toFixed(0)} fps · ${(stepsDone / dt).toFixed(0)} steps/s · GPU ${(gpuUse * 100).toFixed(0)}%${throttle < 0.99 ? ` (eased to ${(throttle * 100).toFixed(0)}% of steps/frame)` : ''} · ${sim.width}×${sim.height} · ${rule.name}`;
      if (s.running && blowSim !== sim) {
        const checked = sim;
        void checked.fieldCheck().then((r) => {
          if (!r || checked !== sim || blowSim === sim) return;
          if (r.blown) showBlow('blown');
          else if (!r.uniform) patternSim = sim;
          else if (patternSim === sim && touchedSim !== sim) showBlow('flat');
        });
      }
      if (blowSim !== sim) hideBlow(); // a new field (restart, rule change, resize) clears the note
      const fi = fitInfo();
      if (fi) stats += `\n${fi}`;
      if (frames && s.running) takenPerFrame = stepsDone / frames;
      frames = stepsDone = 0;
      lastStat = now;
    }
    if (s.palette === 7) {
      easeRanges();
      if (now - fitT > FIT_EVERY && ((settle && !settle.end) || s.custom.some((c) => c.auto))) { fitT = now; void fitTick(); }
    }
    showEasing(now);
    readout.hidden = !s.showStats;
    if (hover && frameNo % 4 === 0) {
      sim.probe(Math.floor(hover[0]), Math.floor(hover[1])).then((c) => {
        if (!c) return;
        const chem = rule.reagents.map((r, i) => `${r} ${fmt(c.state[i])}`).join('  ');
        const prm = rule.paintable.map((p, i) => `${p} ${fmt(c.params[i + 1])}`).join('  ');
        readout.textContent = `${stats}\n(${c.x}, ${c.y})  ${chem}` + (c.wall ? '  wall' : prm ? `\n${prm}` : '');
      });
    } else if (!hover) {
      readout.textContent = stats;
    }
    if (now - sessionT > 1000) { sessionT = now; saveSession(); }
    requestAnimationFrame(frame);
  }

  // the address's rule, else the one picked last time (the installed app always opens at its start address)
  let last = '';
  try {
    // (on unless it's been turned off: '' kept for off)
    { const v = localStorage.getItem('rdui.autoAfap'); s.autoAfap = v === null ? true : v === '1'; }
    last = localStorage.getItem(LAST_RULE_KEY) ?? '';
  } catch {
    // storage blocked
  }
  const wanted = [decodeURIComponent(location.hash.match(/rule=([^&]+)/)?.[1] ?? ''), last].find((id) => id && (/^vti:\w+:[0-9a-f]{32}$/.test(id) || ruleChoices().some((c) => c.id === id)));
  // (a Ready preset's link works too, menu or not: the picker page's links)
  if (wanted) await selectRule(wanted);
  else await applyRule(rule, { field: 'initial', id: ruleId });
  // the same rule as last time: its view, colours, brush and parameters as they were (loading it set the rule's own)
  if (session && session.ruleId === ruleId) {
    // the grid as it was set (Dan: 1024² before a reload came back running at the rule's own 512² with the menu saying
    // 1024²), before the rest is put back over what setting it up resets
    const size = session.settings?.gridSize;
    if (typeof size === 'number' && full.width === full.height && size !== full.width && !ruleId.startsWith('saved:')) await resizeTo(size);
    const defs = defaultSettings();
    for (const [k, v] of Object.entries(session.settings ?? {})) if (k in defs && k !== 'running' && typeof v === typeof (defs as unknown as Record<string, unknown>)[k]) (s as unknown as Record<string, unknown>)[k] = v;
    // (a Ready preset's steps a frame no more than its cap: a session saved before the cap came back at 166, stuck-slow
    // (Dan: Sparse moving solitons still stuck on the web))
    if (ruleId.startsWith('vti:') && rule.view.stepsPerFrame) s.stepsPerFrame = Math.min(s.stepsPerFrame, rule.view.stepsPerFrame);
    s.reagent = Math.min(s.reagent, rule.reagents.length - 1);
    if (s.tint >= rule.reagents.length) s.tint = -1;
    if (s.custom.length !== Math.min(rule.reagents.length, MAX_REAGENTS)) s.custom = defaultCustom(rule.reagents, rule.view.customOff, rule.view.customAuto, rule.view.customCyclic);
    else { settle = null; fits = []; customAutoRandomise = false; }
    shownCustom = structuredClone(s.custom);
    shownGrade = [s.customContrast, s.customSaturation, s.customGamma];
    // (not a value whose default has changed since: that was the old default, or a tweak of it)
    const defs0 = defaultGlobals(rule);
    const saved = Object.entries(session.globals ?? {}).filter(([k, v]) => rule.params.some((p) => p.name === k) && typeof v === 'number' && v !== globals[k]
      && (!session.defaults || session.defaults[k] === defs0[k]));
    const painted = Object.fromEntries(saved.filter(([k]) => rule.paintable.includes(k)));
    for (const [k, v] of saved) if (!(k in painted)) { globals[k] = v; sim.setGlobal(k, v); }
    if (Object.keys(painted).length) setBackground(painted);
    cellScale = 1 / s.featureSize;
    sim.setCellScale(cellScale);
    ui.rebuildRule();
    ui.sync();
  }
  // (loading at startup isn't a change to undo)
  undos.length = 0;
  redos.length = 0;
  ui.sync();
  requestAnimationFrame(frame);
  // (gone once the first frames are up and the splash's clip has come to its three dots; the speed check meanwhile, and
  // the GPU share finding its level, under the splash rather than after it)
  requestAnimationFrame(() => requestAnimationFrame(() => {
    checkSpeed();
    // (Dan: say so just before it swaps to the simulation)
    const clip = (window as Window & { splashClip?: Promise<void> }).splashClip ?? Promise.resolve();
    void clip.then(() => { splash('showing the RD sim…'); setTimeout(() => splash(null), 500); });
  }));
}

/** The splash's message (index.html), or the splash faded away (`null`). */
function splash(msg: string | null) {
  const el = document.getElementById('splash');
  if (!el) return;
  if (msg !== null) { el.querySelector('.msg')!.textContent = msg; return; }
  el.classList.add('gone');
  setTimeout(() => el.remove(), 700);
}

init().catch((e) => {
  // (a failure while starting: said on the splash, rather than a splash gliding for ever)
  console.error(e);
  splash(`couldn't start: ${(e as Error)?.message ?? e} — try reloading`);
  document.querySelector('#splash .skate')?.setAttribute('style', 'opacity:.35');
});
