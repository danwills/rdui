import { FAR } from './rule';
/**
 * Stamps: captured rectangles of field (params + walls + chemistry) that can be
 * transformed and placed elsewhere — the unit of reusable contraption.
 */

export interface Stamp {
  id: string;
  name: string;
  w: number;
  h: number;
  /** Rule it was captured from (informational; placement matches by name). */
  rule: string;
  /** The rule's formula at capture (stamps made before this was recorded lack it). */
  formula?: string;
  reagents: string[];
  /** Per-cell param names, [0] = 'wall'. */
  paramNames: string[];
  /** vec4s per cell in `state` / `params`. */
  S: number;
  P: number;
  params: Float32Array;
  state: Float32Array;
}

export interface Transform {
  /** Quarter turns clockwise, 0–3. */
  rot: number;
  /** Mirror horizontally (applied before rotation). */
  flip: boolean;
}

export function newStampId() {
  return Math.random().toString(36).slice(2, 10);
}

/** Return a copy of the stamp with the transform baked in. */
export function transformStamp(s: Stamp, t: Transform): Stamp {
  const rot = ((t.rot % 4) + 4) % 4;
  if (rot === 0 && !t.flip) return s;
  const W = rot % 2 ? s.h : s.w;
  const H = rot % 2 ? s.w : s.h;
  const params = new Float32Array(W * H * s.P * 4);
  const state = new Float32Array(W * H * s.S * 4);
  for (let y = 0; y < s.h; y++) {
    for (let x = 0; x < s.w; x++) {
      const sx = t.flip ? s.w - 1 - x : x;
      let dx: number, dy: number;
      switch (rot) {
        case 0: dx = x; dy = y; break;
        case 1: dx = s.h - 1 - y; dy = x; break;
        case 2: dx = s.w - 1 - x; dy = s.h - 1 - y; break;
        default: dx = y; dy = s.w - 1 - x; break;
      }
      const src = y * s.w + sx;
      const dst = dy * W + dx;
      const ps = s.P * 4, ss = s.S * 4;
      params.set(s.params.subarray(src * ps, src * ps + ps), dst * ps);
      state.set(s.state.subarray(src * ss, src * ss + ss), dst * ss);
    }
  }
  return { ...s, w: W, h: H, params, state };
}

/**
 * A stamp's background: the mean of its border cells per reagent. Usually the
 * rest state, but not for stamps cut from a non-rest background (e.g. U-skates,
 * which are holes in an excited field), so compositing uses this rather than
 * the rule's rest.
 */
export function stampBackground(stamp: Float32Array, w: number, h: number, S: number, n: number): number[] {
  const sum = new Array(n).fill(0);
  let count = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x > 0 && y > 0 && x < w - 1 && y < h - 1) continue;
    for (let r = 0; r < n; r++) sum[r] += stamp[(y * w + x) * S * 4 + r];
    count++;
  }
  return sum.map((v) => v / Math.max(1, count));
}

/**
 * Composite stamp chemistry onto existing chemistry by adding the stamp's
 * deviation from its background: out = current + (stamp − background). A stamp's
 * quiet border adds ~nothing, so overlapping stamps superpose smoothly instead
 * of cutting square seams into each other. `stamp` and `current` share the
 * destination layout (S vec4s per cell); `rest` (the background) is per reagent.
 */
export function compositeOnto(current: Float32Array, stamp: Float32Array, rest: number[], S: number, cells: number) {
  const out = new Float32Array(current);
  for (let i = 0; i < cells; i++) {
    for (let r = 0; r < rest.length; r++) {
      const j = i * S * 4 + r;
      out[j] = current[j] + stamp[j] - rest[r];
    }
  }
  return out;
}

/**
 * Rotate a stamp by any angle (degrees, clockwise on screen), resampling its
 * chemistry bilinearly into a larger square that holds the rotated content.
 * Params and walls use nearest-neighbour; cells that fall outside the source
 * take the nearest edge cell, so a stamp with a quiet border stays quiet.
 * Used to aim gliders: their heading turns with the stamp.
 */
export function rotateStampBy(s: Stamp, degrees: number): Stamp {
  const a = (degrees * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a);
  const side = Math.ceil(Math.abs(s.w * c) + Math.abs(s.h * sn)) | 1;
  const W = Math.max(side, Math.ceil(Math.abs(s.w * sn) + Math.abs(s.h * c)) | 1);
  const ss = s.S * 4, ps = s.P * 4;
  const state = new Float32Array(W * W * ss), params = new Float32Array(W * W * ps);
  const cx = (s.w - 1) / 2, cy = (s.h - 1) / 2, oc = (W - 1) / 2;
  const at = (x: number, y: number) => Math.min(s.h - 1, Math.max(0, y)) * s.w + Math.min(s.w - 1, Math.max(0, x));
  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      // inverse-rotate the destination cell into source coordinates
      const dx = x - oc, dy = y - oc;
      const sx = cx + c * dx + sn * dy, sy = cy - sn * dx + c * dy;
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      const i00 = at(x0, y0), i10 = at(x0 + 1, y0), i01 = at(x0, y0 + 1), i11 = at(x0 + 1, y0 + 1);
      const dst = y * W + x;
      for (let k = 0; k < ss; k++) {
        state[dst * ss + k] =
          (s.state[i00 * ss + k] * (1 - fx) + s.state[i10 * ss + k] * fx) * (1 - fy) +
          (s.state[i01 * ss + k] * (1 - fx) + s.state[i11 * ss + k] * fx) * fy;
      }
      params.set(s.params.subarray(at(Math.round(sx), Math.round(sy)) * ps, at(Math.round(sx), Math.round(sy)) * ps + ps), dst * ps);
    }
  }
  return { ...s, w: W, h: W, params, state };
}

/**
 * Small preview image: one reagent (by name, else the second) auto-ranged to
 * the stamp's own min/max, walls hatched grey.
 */
export function stampThumbnail(s: Stamp, maxSide = 72, reagent = 'b'): HTMLCanvasElement {
  const img = new ImageData(s.w, s.h);
  let r = s.reagents.indexOf(reagent);
  if (r < 0) r = Math.min(1, s.reagents.length - 1);
  const ss = s.S * 4, ps = s.P * 4, wallSlot = s.paramNames.indexOf('wall');
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < s.w * s.h; i++) {
    const v = s.state[i * ss + r];
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const span = hi - lo > 1e-6 ? hi - lo : 1;
  // a complex field ψ = p + iq (Schrödinger): hue shows the phase, brightness |ψ|
  const pr = s.reagents.indexOf('p'), qr = s.reagents.indexOf('q');
  const complex = pr >= 0 && qr >= 0 && s.reagents.includes('n');
  let amax = 1e-9;
  if (complex) for (let i = 0; i < s.w * s.h; i++) amax = Math.max(amax, Math.hypot(s.state[i * ss + pr], s.state[i * ss + qr]));
  for (let i = 0; i < s.w * s.h; i++) {
    const wall = wallSlot >= 0 && s.params[i * ps + wallSlot] > 0.5;
    const v = (s.state[i * ss + r] - lo) / span;
    let cr: number, cg: number, cb: number;
    if (complex && !wall) {
      const re = s.state[i * ss + pr], im = s.state[i * ss + qr];
      const h = ((Math.atan2(im, re) / (2 * Math.PI)) % 1 + 1) % 1, a = Math.min(1, Math.hypot(re, im) / amax);
      [cr, cg, cb] = [0, 1 / 3, 2 / 3].map((o) => 255 * a * (0.5 + 0.5 * Math.cos(2 * Math.PI * (h - o))));
    } else if (wall) {
      const stripe = ((i % s.w) + Math.floor(i / s.w)) % 4 < 2;
      cr = cg = cb = stripe ? 90 : 110;
    } else {
      cr = 10 + v * 200;
      cg = 14 + v * 220;
      cb = 30 + v * 225;
    }
    img.data.set([cr, cg, cb, 255], i * 4);
  }
  const src = document.createElement('canvas');
  src.width = s.w;
  src.height = s.h;
  src.getContext('2d')!.putImageData(img, 0, 0);

  const scale = maxSide / Math.max(s.w, s.h);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(s.w * scale));
  c.height = Math.max(1, Math.round(s.h * scale));
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = scale < 1;
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

// --- serialization

function f32ToB64(a: Float32Array) {
  const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function b64ToF32(s: string) {
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

interface StampJSON {
  id: string;
  name: string;
  /** 'soliton': a still soliton (ψ = p + iq, intensity n) to expand into every phase and heading (solitonVariants). */
  variants?: 'soliton';
  /** Prefix for the variants' names (e.g. 'weak'); such a set has no fast ones. */
  label?: string;
  /**
   * A round Saturable Schrödinger soliton given by its radial profile instead of state: |ψ| at
   * r = 0, 1, 2… cells from the centre (lab/nls-family.py); the stamp is twice that across.
   */
  profile?: number[];
  w: number;
  h: number;
  params: string;
  state: string;
  // absent in v1 stamps (Gray-Scott u,v / feed,kill,diffusion,wall)
  rule?: string;
  formula?: string;
  reagents?: string[];
  paramNames?: string[];
  S?: number;
  P?: number;
}

export function stampToJSON(s: Stamp): StampJSON {
  return {
    id: s.id, name: s.name, w: s.w, h: s.h, rule: s.rule, formula: s.formula, reagents: s.reagents, paramNames: s.paramNames, S: s.S, P: s.P,
    params: f32ToB64(s.params), state: f32ToB64(s.state),
  };
}

export function stampFromJSON(j: StampJSON): Stamp {
  const cells = j.w * j.h;
  let state = b64ToF32(j.state);
  if (!j.reagents) {
    // v1: 2 floats per cell → one vec4
    const s4 = new Float32Array(cells * 4);
    for (let i = 0; i < cells; i++) s4.set(state.subarray(i * 2, i * 2 + 2), i * 4);
    state = s4;
  }
  const s: Stamp = {
    id: j.id || newStampId(), name: j.name, w: j.w, h: j.h,
    rule: j.rule ?? 'Gray-Scott',
    formula: j.formula,
    reagents: j.reagents ?? ['a', 'b'],
    paramNames: j.paramNames ?? ['F', 'k', 'D', 'wall'],
    S: j.S ?? 1,
    P: j.P ?? 1,
    params: b64ToF32(j.params),
    state,
  };
  if (s.params.length !== cells * s.P * 4 || s.state.length !== cells * s.S * 4) throw new Error(`stamp ${j.name}: bad size`);
  return s;
}

// --- library

const STORAGE_KEY = 'rdui.stamps.v1';

const bundledPacks = import.meta.glob('../stamps/*.json', { eager: true, import: 'default' }) as Record<string, StampJSON[]>;

/** Stamps shipped with rdui (stamps/*.json), by id. */
export const STARTER_STAMPS: Stamp[] = Object.values(bundledPacks).flat().flatMap((j) => {
  const s = j.profile ? radialSoliton(j) : stampFromJSON(j);
  return j.variants === 'soliton' ? solitonVariants(s, j.label) : [s];
});

/** A round soliton stamp for the Saturable Schrödinger rule from its radial profile (phase 0, still). */
function radialSoliton(j: StampJSON): Stamp {
  const prof = j.profile!, W = 2 * prof.length;
  const paramNames = ['wall', 'gamma', 'V', 'reflect_d', 'absorb_d'], P = 2;
  const state = new Float32Array(W * W * 4), params = new Float32Array(W * W * P * 4);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const r = Math.hypot(x + 0.5 - W / 2, y + 0.5 - W / 2), i = Math.floor(r), f = r - i;
    const a = i + 1 < prof.length ? prof[i] * (1 - f) + prof[i + 1] * f : 0;
    const c = y * W + x;
    state[c * 4] = a;
    state[c * 4 + 2] = a * a;
    params[c * P * 4 + 3] = FAR;
    params[c * P * 4 + 4] = FAR;
  }
  return { id: j.id, name: j.name, w: W, h: W, rule: 'Saturable Schrödinger (NLS)', reagents: ['p', 'q', 'n'], paramNames, S: 1, P, params, state };
}

/**
 * Multiply a stamp's ψ = p + iq by e^{i(φ + k·x)} (k in radians per cell, x from
 * the stamp's centre): turns its phase by φ and, for a soliton, sets it moving
 * along k at 0.8·|k| cells per step in the Saturable Schrödinger rule. Exact.
 */
export function boostStamp(s: Stamp, phase: number, kx: number, ky: number, id: string, name: string): Stamp {
  const S4 = s.S * 4, p = s.reagents.indexOf('p'), q = s.reagents.indexOf('q'), n = s.reagents.indexOf('n');
  const state = new Float32Array(s.state);
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
    const j = (y * s.w + x) * S4, re = s.state[j + p], im = s.state[j + q];
    const th = phase + kx * (x - s.w / 2) + ky * (y - s.h / 2);
    state[j + p] = re * Math.cos(th) - im * Math.sin(th);
    state[j + q] = re * Math.sin(th) + im * Math.cos(th);
    if (n >= 0) state[j + n] = re * re + im * im;
  }
  return { ...s, id, name, state };
}

/**
 * A still soliton (phase 0) as named stamps: phase 0, π/2 and π, each still, slow, fast, faster and fastest, heading
 * east (rotate to aim). A labelled set (weak, faint…) gets the label in its names.
 */
function solitonVariants(base: Stamp, prefix?: string): Stamp[] {
  const PHASES: [number, string][] = [[0, '0'], [Math.PI / 2, 'π/2'], [Math.PI, 'π']];
  // (Dan: faster ones too. The rule's dispersion is an exact FFT step, so a boosted soliton is the same soliton moving:
  // lab/nls-speeds.ts measured 0.288·k cells/step with power and shape kept, every size, to k 1)
  const speeds = [['still', 0], ['slow', 0.05], ['fast', 0.15], ['faster', 0.35], ['fastest', 0.7]] as const;
  const out: Stamp[] = [];
  for (const [ph, label] of PHASES) {
    const id = `${base.id}-${label.replace('/', '_')}`;
    for (const [speed, k] of speeds) {
      out.push(boostStamp(base, ph, k, 0, `${id}-${speed}`, `${prefix ? `${prefix} ` : ''}${speed}${k ? ' east' : ''} · phase ${label}`));
    }
  }
  return out;
}

/** Built-in stamp ids already put in the library once. */
const OFFERED_KEY = 'rdui.stampsOffered';

interface StoredRef {
  ref: string;
  name: string;
}

/** Ordered collection of stamps, persisted to localStorage when possible. */
export class StampLibrary {
  stamps: Stamp[] = [];
  onChange?: () => void;
  /** Set when the last save failed (e.g. quota). */
  saveError: string | null = null;

  constructor() {
    let stored = false;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        // built-in stamps are kept by reference (their id and name: see changed)
        const byId = new Map(STARTER_STAMPS.map((s) => [s.id, s]));
        this.stamps = (JSON.parse(raw) as (StampJSON | StoredRef)[]).flatMap((j) => {
          if (!('ref' in j)) return [stampFromJSON(j)];
          const s = byId.get(j.ref);
          return s ? [{ ...s, name: j.name }] : [];
        });
        stored = true;
      }
    } catch (e) {
      console.warn('could not load stamp library', e);
    }
    if (!stored) this.stamps = STARTER_STAMPS.map((s) => ({ ...s }));
    // drop saved copies of soliton stamps from earlier, larger sets
    const starters = new Set(STARTER_STAMPS.map((s) => s.id));
    const n = this.stamps.length;
    this.stamps = this.stamps.filter((s) => !s.id.startsWith('nls-soliton') || starters.has(s.id));
    // and bring in soliton stamps added since (weak, faint…)
    const have = new Set(this.stamps.map((s) => s.id));
    // (once each: a deleted one stays deleted)
    let offered = new Set<string>();
    try {
      offered = new Set(JSON.parse(localStorage.getItem(OFFERED_KEY) ?? '[]'));
    } catch {
      // storage blocked
    }
    const fresh = stored ? STARTER_STAMPS.filter((s) => s.id.startsWith('nls-soliton') && !have.has(s.id) && !offered.has(s.id)) : [];
    this.stamps.push(...fresh.map((s) => ({ ...s })));
    try {
      localStorage.setItem(OFFERED_KEY, JSON.stringify([...new Set([...offered, ...STARTER_STAMPS.map((s) => s.id)])]));
    } catch {
      // storage blocked
    }
    if (this.stamps.length !== n || fresh.length) this.changed();
  }

  get(id: string | null) {
    return this.stamps.find((s) => s.id === id);
  }

  /** Add any starter stamps not already in the library; returns how many were added. */
  addStarters() {
    const have = new Set(this.stamps.map((s) => s.id));
    const missing = STARTER_STAMPS.filter((s) => !have.has(s.id));
    this.stamps.push(...missing.map((s) => ({ ...s })));
    if (missing.length) this.changed();
    return missing.length;
  }

  add(s: Stamp) {
    this.stamps.push(s);
    this.changed();
  }

  remove(id: string) {
    this.stamps = this.stamps.filter((s) => s.id !== id);
    this.changed();
  }

  rename(id: string, name: string) {
    const s = this.get(id);
    if (!s) return;
    s.name = name;
    this.changed();
  }

  /** Merge stamps from an exported library file; returns how many were added. */
  import(json: string) {
    const list = (JSON.parse(json) as StampJSON[]).map(stampFromJSON);
    const have = new Set(this.stamps.map((s) => s.id));
    let added = 0;
    for (const s of list) {
      if (have.has(s.id)) s.id = newStampId();
      this.stamps.push(s);
      added++;
    }
    this.changed();
    return added;
  }

  export() {
    return JSON.stringify(this.stamps.map(stampToJSON));
  }

  private changed() {
    try {
      // a built-in stamp is stored as a reference: the app always has its data
      const starters = new Set(STARTER_STAMPS.map((s) => s.id));
      const list = this.stamps.map((s): StampJSON | StoredRef => (starters.has(s.id) ? { ref: s.id, name: s.name } : stampToJSON(s)));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
      this.saveError = null;
    } catch (e) {
      this.saveError = 'stamp library too large for browser storage — export it to keep it';
      console.warn(e);
    }
    this.onChange?.();
  }
}

// --- the soliton maker (Dan: the starters' speeds, sizes and phases are a big matrix: dial them instead): the Stamp tool's
// soliton mode builds a starter soliton at any size, speed, phase and heading as it's placed

let sizes: { label: string; stamp: Stamp; power: number }[] | null = null;
/** The starter solitons' still phase-0 stamps, lightest first, with a label each. */
export function solitonSizes() {
  sizes ??= STARTER_STAMPS.filter((s) => /^nls-soliton(-\w+)?-0-still$/.test(s.id)).map((stamp) => {
    const S4 = stamp.S * 4, p = stamp.reagents.indexOf('p'), q = stamp.reagents.indexOf('q');
    let power = 0;
    for (let i = 0; i < stamp.w * stamp.h; i++) power += stamp.state[i * S4 + p] ** 2 + stamp.state[i * S4 + q] ** 2;
    const label = stamp.id.match(/^nls-soliton-(\w+)-0-still$/)?.[1] ?? 'standard';
    return { label, stamp, power };
  }).sort((a, b) => a.power - b.power);
  return sizes;
}
/**
 * Schrödinger stamps added together, each at its offset (cells from the middle; +y up the screen) and amplitude scale:
 * fields superpose, so two solitons in one stamp are the two together, beating where they overlap. The box is just big
 * enough for all of them; the intensity n is made again from the sum.
 */
export function addStamps(parts: { stamp: Stamp; dx: number; dy: number; scale?: number }[], id: string, name: string): Stamp {
  const s0 = parts[0].stamp, S4 = s0.S * 4, P4 = s0.P * 4;
  const p = s0.reagents.indexOf('p'), q = s0.reagents.indexOf('q'), n = s0.reagents.indexOf('n');
  const half = (f: (t: (typeof parts)[number]) => number) => Math.ceil(Math.max(...parts.map(f)));
  const w = 2 * half((t) => Math.abs(Math.round(t.dx)) + t.stamp.w / 2), h = 2 * half((t) => Math.abs(Math.round(t.dy)) + t.stamp.h / 2);
  const state = new Float32Array(w * h * S4), params = new Float32Array(w * h * P4);
  // (the parameters, and any reagent besides the field, from the first stamp's corner: the background)
  for (let i = 0; i < w * h; i++) {
    state.set(s0.state.subarray(0, S4), i * S4);
    params.set(s0.params.subarray(0, P4), i * P4);
    state[i * S4 + p] = state[i * S4 + q] = 0;
  }
  for (const t of parts) {
    const ox = Math.round(w / 2 + t.dx - t.stamp.w / 2), oy = Math.round(h / 2 + t.dy - t.stamp.h / 2), k = t.scale ?? 1;
    for (let y = 0; y < t.stamp.h; y++) for (let x = 0; x < t.stamp.w; x++) {
      const i = ((oy + y) * w + ox + x) * S4, j = (y * t.stamp.w + x) * S4;
      state[i + p] += k * t.stamp.state[j + p];
      state[i + q] += k * t.stamp.state[j + q];
    }
  }
  if (n >= 0) for (let i = 0; i < w * h; i++) state[i * S4 + n] = state[i * S4 + p] ** 2 + state[i * S4 + q] ** 2;
  return { ...s0, id, name, w, h, state, params };
}

/** A starter soliton (size: index into solitonSizes) kicked k radians of phase per cell towards `heading` degrees
 * (0 east, 90 up the screen, anticlockwise), at `phase` (in π). */
export function makeSoliton(size: number, k: number, phase: number, heading: number): Stamp | null {
  const all = solitonSizes(), sz = all[Math.max(0, Math.min(all.length - 1, Math.round(size)))];
  if (!sz) return null;
  const a = (heading * Math.PI) / 180;
  // (a stamp's rows run up the screen, so +y is up)
  return boostStamp(sz.stamp, phase * Math.PI, k * Math.cos(a), k * Math.sin(a), 'soliton-maker', `${sz.label} soliton · k ${k.toFixed(2)} · ${heading.toFixed(0)}° · phase ${phase.toFixed(2)}π`);
}

/**
 * A breather (Dan: a soliton that oscillates in shape, really two): the maker's soliton with a second starter of another
 * size added on the same spot at `amount` of its amplitude, kicked and turned with it. The two beat, so the shape swells
 * and shrinks. lab/nls-breather.ts: on the standard soliton it keeps breathing (with the faint one at full strength the
 * peak swings by 90%, every ~340 steps, still after 12,000); lighter ones breathe slower but settle down.
 */
export function makeBreather(size: number, k: number, phase: number, heading: number, amount: number, withSize: number): Stamp | null {
  const all = solitonSizes(), pick = (i: number) => all[Math.max(0, Math.min(all.length - 1, Math.round(i)))];
  const sz = pick(size), other = pick(withSize);
  if (!sz || !other) return null;
  const a = (heading * Math.PI) / 180, kx = k * Math.cos(a), ky = k * Math.sin(a);
  return addStamps([
    { stamp: boostStamp(sz.stamp, phase * Math.PI, kx, ky, 'x', 'x'), dx: 0, dy: 0 },
    { stamp: boostStamp(other.stamp, phase * Math.PI, kx, ky, 'x', 'x'), dx: 0, dy: 0, scale: amount },
  ], 'soliton-breather', `${sz.label} + ${other.label} breather · ${amount.toFixed(2)} · k ${k.toFixed(2)} · ${heading.toFixed(0)}° · phase ${phase.toFixed(2)}π`);
}

export type PairMotion = 'still' | 'together' | 'headon' | 'spiral';
/**
 * Two of the maker's solitons (Dan: pairs in various configurations), `gap` cells apart, the second `dPhase` (in π)
 * after the first: in phase they pull together, half a turn out they push apart, in between power flows from one to the
 * other. Motion, at speed k: still or travelling together side by side across the heading; head-on, along the heading,
 * each towards the other; spiral, side by side with opposite kicks along the heading, swinging round each other (here
 * they spiral in and fuse, or with more kick fly apart: a lasting orbit is a knife edge, nls-pairs).
 */
export function makeSolitonPair(size: number, k: number, phase: number, heading: number, gap: number, dPhase: number, motion: PairMotion): Stamp | null {
  const all = solitonSizes(), sz = all[Math.max(0, Math.min(all.length - 1, Math.round(size)))];
  if (!sz) return null;
  const a = (heading * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a);
  // side by side: across the heading; head-on: along it
  const [ax, ay] = motion === 'headon' ? [ux, uy] : [-uy, ux];
  const kick = (sign: number): [number, number] =>
    motion === 'still' ? [0, 0] : motion === 'together' ? [k * ux, k * uy] : motion === 'headon' ? [-sign * k * ux, -sign * k * uy] : [sign * k * ux, sign * k * uy];
  const one = (sign: number, ph: number) => {
    const [kx, ky] = kick(sign);
    return { stamp: boostStamp(sz.stamp, ph * Math.PI, kx, ky, 'x', 'x'), dx: (sign * ax * gap) / 2, dy: (sign * ay * gap) / 2 };
  };
  const what = { still: 'still', together: 'travelling together', headon: 'head-on', spiral: 'spiralling' }[motion];
  return addStamps([one(1, phase), one(-1, phase + dPhase)], 'soliton-pair',
    `${sz.label} soliton pair · ${what} · gap ${gap.toFixed(0)} · Δphase ${dPhase.toFixed(2)}π · k ${k.toFixed(2)} · ${heading.toFixed(0)}°`);
}
