/**
 * Rules: named reagents + named parameters + an update formula in Ready's
 * formula language (OpenCL-flavoured), compiled to a WGSL step shader.
 *
 * Semantics follow Ready's formula rules: Laplacians are taken from the old
 * values, the formula runs (it may reassign reagents and set delta_<x>), then
 * x_out = x + timestep * delta_x. The Laplacian is Ready's 9-point
 * "Mehrstellen" stencil (1, 4, -20) / 6, so imported patterns behave the same.
 *
 * Layout on the GPU:
 *   state:  S vec4s per cell (reagents in order, up to 8)
 *   params: P vec4s per cell; flat slot 0 is the wall flag, slots 1.. are the
 *           paintable parameters in order (up to 7)
 *   globals: uniform array of vec4 holding every parameter's global value
 */
import type { CustomChannel } from './sim';
import type { Second } from './spectral';
import { BIO_MEMORY, BIO_PREPATTERN, BIO_ELECTROPHORESIS, BIO_EXCITABLE, BIO_MESSAGES, BIO_REGEN, BIO_EXCITABLE_PACE, BIO_EXCITABLE_PATCHY, BIO_REPAIR } from './bioelectric';

/** Most reagents a rule may have: the brush, smooth and render shaders' per-reagent arrays hold this many (in vec4s of 4). */
export const MAX_REAGENTS = 32;
export const MAX_PAINTABLE = 7;

export interface ParamSpec {
  name: string;
  value: number;
  min: number;
  max: number;
  /**
   * A per-cell signed distance (cells; negative inside) to walls the Wall tool draws, as an
   * SDF union of its strokes. Not painted by the Params brush or Fill all; the outline view
   * draws its zero contour, shifted by the rule's wall_grow.
   */
  distance?: boolean;
}

/** Tooltips for parameter names most rules share (Ready's patterns too), where a rule gives none of its own. */
export const PARAM_HINTS: Record<string, string> = {
  timestep: 'How far each step moves time on: higher runs faster, but too high and the sim blows up',
  dx: 'The grid spacing: smaller makes features more cells across (finer, and slower to evolve)',
  D_a: 'How fast a spreads (diffuses): higher makes bigger, softer features',
  D_b: 'How fast b spreads (diffuses): higher makes bigger, softer features',
  D_c: 'How fast c spreads (diffuses)',
  F: 'Feed rate: how fast fresh a flows in (and b drains away); with k it picks the pattern (spots, stripes, waves…)',
  k: 'Kill rate: how fast b dies off; with F it picks the pattern (spots, stripes, waves…)',
};

/** A parameter's tooltip: the rule's own hint, else the shared one, else its range. */
export function paramHint(rule: RuleDef, spec: ParamSpec): string {
  return rule.paramHints?.[spec.name] ?? PARAM_HINTS[spec.name] ?? `${spec.name} (${spec.min} to ${spec.max})`;
}

/** The value a wall distance field holds far from any wall (cells): "at least this far". */
export const FAR = 64;

/**
 * A noise fill's range and scale. sizeY: its features' size down the screen, if not `size` (stretched or squashed);
 * sizeParam / sizeYParam: take size / sizeY from those parameters' values instead (so a slider sets them, at Restart).
 */
export interface NoiseFill { low: number; high: number; size?: number; sizeY?: number; sizeParam?: string; sizeYParam?: string; octaves?: number; roughness?: number }

export type Fill =
  | { type: 'constant'; value: number }
  | { type: 'white_noise'; low: number; high: number }
  /**
   * Smooth noise between low and high: fractal value noise wrapping round the field's edges, its largest features
   * about `size` cells across (default 32), with `octaves` (default 4) finer layers on top, each `roughness` (default
   * 0.5) as strong as the one before: low-frequency but still rough.
   */
  | { type: 'smooth_noise' } & NoiseFill
  /** gradient (Perlin) noise: as smooth_noise, but without value noise's grid-aligned look */
  | { type: 'gradient_noise' } & NoiseFill
  /**
   * On a circle: value · ½(1 − tanh((d − r)/edge)), a flat top with a smooth rim `edge` cells wide (default 2). Elsewhere: value.
   * With wrap, distances wrap round the field's edges as the simulation does, so a bump near an edge carries on
   * across it rather than being cut off there.
   */
  | { type: 'bump'; value: number; edge?: number; wrap?: boolean }
  /**
   * On a circle: a Gaussian wave packet, amp·exp(−d²/2sigma²)·cos(kx·x + ky·y + phase)
   * (sigma in cells, k in radians per cell, relative to the centre), or its
   * sin part with part 'sin'. Covers the circle's r; elsewhere 0.
   */
  | { type: 'packet'; amp: number; sigma: number; kx?: number; ky?: number; phase?: number; part?: 'cos' | 'sin' }
  /** On a circle: value·(d/r)², a parabolic bowl (0 at the centre, value at the rim). */
  | { type: 'bowl'; value: number }
  /** Linear from `from` to `to` across the shape's extent along `axis` (a rectangle's, or the whole field's). */
  | { type: 'ramp'; from: number; to: number; axis?: 'x' | 'y' }
  /**
   * A uniform complex field amp·Π tanh(d_i/core)·e^{i·n_i·θ_i} with quantised
   * vortices at (cx, cy) (normalized) of charge n; its real part, or with part
   * 'sin' its imaginary part. Keep the net charge 0 on the wrapping field.
   * With box, the phase comes from mirror images across the field's edges
   * instead (opposite charge in each mirror), so the flow runs along walls
   * there rather than through them: for a fluid held in a box.
   */
  | { type: 'vortices'; amp: number; core: number; list: [number, number, number][]; part?: 'cos' | 'sin'; box?: boolean };
export type Shape =
  | { type: 'everywhere' }
  | { type: 'rectangle'; x0: number; y0: number; x1: number; y1: number } // normalized, y down
  | { type: 'circle'; cx: number; cy: number; r: number }
  // an ellipse (rx across, ry down, both as fractions of the grid's larger side, like a circle's r); with band, only the
  // cells whose signed distance to its outline (negative inside, also in those units) lies in [band[0], band[1]]: a
  // wall of even thickness along it, say
  | { type: 'ellipse'; cx: number; cy: number; rx: number; ry: number; band?: [number, number] }
  // a path: the cells within w of the line through these points (normalized, y down; w a fraction of the larger side,
  // like a circle's r), joined back to the first if closed: a track along a curve, say
  | { type: 'path'; points: [number, number][]; w: number; closed?: boolean }
  | { type: 'spots'; count: number; minSize: number; maxSize: number; seed: number; gap?: number }; // cells; same seed → same spots (gap: at least that far apart, fewer if they don't fit)

export interface Overlay {
  /** A reagent, or a paintable parameter or 'wall' (then the overlay paints its per-cell value). */
  chem: string;
  op: 'overwrite' | 'add' | 'subtract' | 'multiply';
  fill: Fill;
  shape: Shape;
}

export interface RuleDef {
  name: string;
  description: string;
  reagents: string[];
  params: ParamSpec[];
  /** Tooltips for the parameters, by name: what each does here (shared names fall back to PARAM_HINTS). */
  paramHints?: Record<string, string>;
  /** Parameter names stored per cell (paintable). Up to 7. */
  paintable: string[];
  /** Reagents that are fixed fields (where each cell is, say): Erase and Smooth leave them be. */
  fixed?: string[];
  /**
   * The custom palette's fit floors (fit v3), by reagent: the narrowest range a fit that follows the field will show,
   * about the span the reagent's values have once things get going, so near-flat noise before then isn't stretched to
   * full colour.
   */
  fitFloor?: Record<string, number>;
  /** Parameters the explorer varies by default (else the paintable ones). */
  explore?: string[];
  formula: string;
  /** Value each reagent relaxes to under Erase / in new walls. */
  rest: number[];
  /** True once `rest` has been replaced by the computed homogeneous steady state. */
  restRelaxed?: boolean;
  /** Seed brush target per reagent (null = leave alone) and noise amplitude. */
  seed: (number | null)[];
  seedNoise: number[];
  initial: Overlay[];
  /** Suggested view: reagent shown, its range, and steps per frame. */
  view: { reagent: string; low: number; high: number; tint?: string; stepsPerFrame?: number; palette?: number; hueShape?: number; hueOffset?: number; fleckLow?: number; fleckHigh?: number; fleckGain?: number; custom?: CustomChannel[]; customContrast?: number; customSaturation?: number; customGamma?: number; customHeadroom?: number; customOff?: string[]; customAuto?: boolean; customCyclic?: Record<string, [number, number]>; customStyle?: 'soft' | 'clip'; mode?: 'reagent' | 'params' | 'outlines';
    /** Custom palette: painted params to show in it too (tracks, sensors, sources), each fitted from low (default 0)
     *  to high and times its colour, added in; up to 8. The view's "show painted" box hides them. */
    paramMix?: { param: string; low?: number; high: number; color: [number, number, number] }[] };
  /**
   * Membranes: for the listed reagents, neighbours whose `param` value differs
   * (a painted compartment id) are treated as no-flux, like walls but only for
   * those reagents. Compartments then behave as well-mixed "cells".
   */
  membrane?: { param: string; reagents: string[] };
  /**
   * How laplacian (and bilaplacian) are computed: the 9-point and 21-point
   * stencils (default), or by FFT, perfectly isotropic: 'spectral' uses the
   * 9-point stencil's axis response in every direction (explicit-stable like
   * the stencil, so tuned media carry over), 'spectral-exact' uses −|k|²
   * (needs small timesteps). FFT modes need power-of-two grids ≤ 512 and
   * ignore walls and membranes.
   *
   * Spectral modes also offer `kernel_<reagent>`: the reagent convolved with
   * a difference of unit-mass Gaussians, exp(−r²/2σ1²)/2πσ1² − b·(same with σ2),
   * set by the params kernel_sigma, kernel_b (default 0) and kernel_sigma2, in
   * dx units. A σ wider than the field gives the field's mean. Instead of
   * kernel_sigma a rule can have lap_size, a flat disc's radius: σ = lap_size/2
   * (the Gaussian with the disc's spread). A rule can use bilaplacian_ or kernel_, not both.
   *
   * They also offer the exact free Schrödinger step for a complex field
   * ψ = p + iq: `wave_cos_<r>` and `wave_sin_<r>` are the reagent filtered by
   * cos and sin of ½|k|²·timestep, so p' = wave_cos_p + wave_sin_q and
   * q' = wave_cos_q − wave_sin_p is e^{−i|k|²dt/2}ψ̂ (unconditionally stable).
   * They use both spectral channels, so no other spectral operator can join them.
   *
   * And exact diffusion: `heat1_<r>` / `heat2_<r>` are the reagent after
   * diffusing for one timestep with diffusivity heat_D1 / heat_D2 times zoom²
   * (zoom optional, default 1): stable at any zoom, so features can be made
   * as wide as wanted at the same cost per step. Write the step as
   * delta_a = (heat1_a - a)/timestep + reaction(heat1_a, …). Like wave_, this
   * takes both channels.
   *
   * And `kse_<r>`: the reagent after one timestep of Kuramoto–Sivashinsky-like linear growth in kse_octaves octaves
   * (cells ~8.9 dx across, then kse_lacunarity times that, …; each finer octave's cells about kse_roughness as tall),
   * stepped exactly, so big cells cost no more than small ones; the field's mean decays at stabilize instead. Write
   * delta_u = (kse_u - u)/timestep + 0.5*gradient_mag_squared_u for multi-octave KSE. Takes the first channel.
   *
   * And `flow_x_<r>` / `flow_y_<r>`: the velocity (y up) that the reagent, taken as a 2D vorticity, drives
   * (Biot–Savart, exact by FFT: incompressible). Takes both channels.
   *
   * Any rule can also call `advect_<r>(ux, uy)`: the reagent a step upstream along the velocity (ux, uy) (y up, in dx
   * units per time), bilinear between cells (semi-Lagrangian). delta_r = (advect_r(ux, uy) - r)/timestep carries r along.
   * `advect_cubic_<r>(ux, uy)` is the same by clamped Catmull–Rom: far less blur, no overshoot.
   * `sample_<r>(di, dj)`: the reagent di cells east and dj north (y up) of this cell, bilinear between cells, wrapping
   * round the field however far (whole numbers read a cell exactly).
   *
   * And `poisson_<r>`: φ with ∇²φ = the reagent (the 9-point-matched Laplacian inverted, the mean dropped), as for a
   * pressure projection. It can share the FFT with wave_cos_/wave_sin_ as long as their reagents are in different groups
   * of 8 (the FFT treats each 8 alike).
   */
  laplacian?: 'stencil' | 'spectral' | 'spectral-exact';
  /** The formula is a whole step (a map, as Ready kernel rules are), so it is never split into substeps at small feature sizes. */
  /**
   * Steps that make one whole update (a rule taking turns at passes, as Schrödinger's Smoke's three): each frame runs
   * whole cycles only, so what's shown is never caught part-way through one.
   */
  stepCycle?: number;
  discrete?: boolean;
  /**
   * The reagents holding a momentum (x, y; y up, as the gradients) and, optionally, the mass it moves (velocity is
   * momentum over mass): the Push tool sets the momentum to mass × speed along a drag (right-drag brakes it to 0).
   */
  momentum?: { x: string; y: string; mass?: string; speed: number; /** a reagent holding the momentum's size, set with it */ size?: string };
  /**
   * Windows that remember where they're going, for the Move tool: a window is the cells where `body` is over `core`
   * (flood-filled from where it's picked up); let go, its target (`tx`, `ty`: amounts over its `carrier`, in the units
   * of `x`, `y`, where each cell is) moves by the drag.
   */
  windows?: { body: string; core: number; carrier: string; /** the param holding its least half-width */ min?: string;
    /** where each cell is: reagents holding it, or (with none) `span` units across the field from its corner, cell x
     * at x × span / width (as the rule works it out itself) */
    x?: string; y?: string; span?: number; tx: string; ty: string;
    /** and its shape, for the Shape tool (amounts too): its centre, size, ln aspect × (cos, sin) 2θ, superellipse power */
    /** (optional) its dying: an amount the ×'s send-off sets going, over the carrier 0 to 1 as it shrinks away */
    die?: string;
    /** (optional) a new window, for the Window tool to seed: a disc (r: a share of the field's width) of these values
     * (a pair: white noise between them); its memory's written by the tool */
    seed?: { r: number; set: [string, number | [number, number]][] };
    ox: string; oy: string; size: string; ea: string; eb: string; power: string;
    /** for Join: what's even through a window, copied from inside one into the bridge it lays (the rest set to rest) */
    fill: string[] };
  /**
   * Messengers, for the Messenger tool: a spot (`body`, in its `sub`strate) set going from where a drag starts along it
   * at `speed` cells a step (its velocity `vx`, `vy` in cells a step, y down), carrying `pay`: what it tells the window
   * it reaches (see the rule). `set`: the disc's values (r cells across).
   */
  messenger?: { body: string; sub: string; vx: string; vy: string; pay: string; r: number; set: [string, number][]; speed: number };
  /**
   * A vorticity fluid's spin reagent, for the Push tool without a momentum: a drag adds the spin of a flow along the
   * stroke at `speed` (cells per time), so the fluid itself is shoved, nothing painted in (right-drag stills it).
   */
  stir?: {
    omega: string; speed: number; /** the fastest a drag may shove (cells per time): 10 × speed if not given */ max?: number;
    /** the flow's reagents (y up), where the rule keeps them: Push then sets the flow under the brush to the drag's,
     *  rather than adding a shove to whatever's swirling there */
    ux?: string; uy?: string;
  };
  /**
   * A wavefunction fluid's (Schrödinger's Smoke) vortex part ψ1, as its real and imaginary reagents, for the Push tool:
   * its flow is the phase's gradient, so only vortices can move it, and a drag launches a vortex pair along the drag
   * (as wide as the brush, cores `core` cells), from where it started.
   */
  vortexPush?: { re: string; im: string; core: number; speed?: number; max?: number };
  /** Sand: the Push tool shoves the `height` reagent (and `also`, the ripples riding on it) along the drag, mass kept. */
  doze?: { height: string; also?: string };
  /**
   * A parameter (not paintable) setting how far the single neighbours (north_a …) reach: each becomes the mean of a
   * box of cells that far away, so a hand-written stencil acts on features that many times larger (1 = the cells next door).
   */
  reach?: string;
  /** Grid size the rule was authored for (imports). */
  size?: { width: number; height: number };
  /** Where it came from, e.g. a .vti file name. */
  source?: string;
}

export interface Layout {
  reagents: string[];
  /** Per-cell param slot names, slot 0 = 'wall'. */
  paramNames: string[];
  /** vec4s per cell. */
  S: number;
  P: number;
}

export function layoutOf(rule: RuleDef): Layout {
  const paramNames = ['wall', ...rule.paintable];
  return {
    reagents: rule.reagents,
    paramNames,
    S: Math.ceil(rule.reagents.length / 4),
    P: Math.ceil(paramNames.length / 4),
  };
}

const COMP = ['x', 'y', 'z', 'w'];
const slotRef = (arr: string, base: string, i: number) => `${arr}[${base} + ${i >> 2}u].${COMP[i & 3]}`;

// --- formula translation

const FUNCTIONS: Record<string, string> = {
  pow: 'rd_pow', fabs: 'abs', fmin: 'min', fmax: 'max', abs: 'abs', min: 'min', max: 'max',
  clamp: 'clamp', sign: 'sign', exp: 'exp', log: 'log', exp2: 'exp2', log2: 'log2', sqrt: 'sqrt',
  sin: 'sin', cos: 'cos', tan: 'tan', asin: 'asin', acos: 'acos', atan: 'atan', atan2: 'atan2',
  sinh: 'sinh', cosh: 'cosh', tanh: 'tanh', floor: 'floor', ceil: 'ceil', round: 'round',
  mix: 'mix', step: 'step', smoothstep: 'smoothstep', rsqrt: 'inverseSqrt', fmod: 'rd_fmod',
  powr: 'rd_pow', hypot: 'rd_hypot',
};
const TYPES = new Set(['float', 'float2', 'float4', 'double', 'double4', 'int']);

export class RuleError extends Error {}

/**
 * Translate a Ready formula to WGSL statements. Identifiers become `v_<name>`
 * so user names can't collide with WGSL keywords; `float4 x = ...` declares a
 * local; casts like `(float4)` are dropped.
 */
export function translateFormula(formula: string, known: Set<string>): { code: string; used: Set<string> } {
  let src = formula.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  src = src.replace(/\(\s*(?:float|float2|float4|double|double4|int)\s*\)/g, '');
  const locals = new Set<string>();
  const used = new Set<string>();
  const unknown = new Set<string>();
  const tokens = src.match(/[A-Za-z_][A-Za-z0-9_]*|\d+\.?\d*(?:[eE][-+]?\d+)?f?|\.\d+(?:[eE][-+]?\d+)?f?|\S|\s+/g) ?? [];
  let out = '';
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!/^[A-Za-z_]/.test(t)) {
      out += /^[\d.]/.test(t) ? t.replace(/f$/, '') + (/[.eE]/.test(t) ? '' : '.0') : t;
      continue;
    }
    let j = i + 1;
    while (j < tokens.length && /^\s+$/.test(tokens[j])) j++;
    const next = tokens[j];
    if (TYPES.has(t)) {
      // declaration: float4 name = ...
      const name = next;
      if (!name || !/^[A-Za-z_]/.test(name)) throw new RuleError(`can't parse declaration after '${t}'`);
      locals.add(name);
      out += 'var';
      continue;
    }
    if (next === '(' && t.startsWith('advect_') && known.has(t)) {
      // a sampler, not a value: rd_advect_<r>(x, y, dx, dt, ux, uy), the cell and spacing filled in
      used.add(t);
      out += `rd_${t}(x, y, rd_dx, v_timestep, `;
      i = j;
      continue;
    }
    if (next === '(' && t.startsWith('sample_') && known.has(t)) {
      // rd_sample_<r>(x, y, di, dj): the cell filled in
      used.add(t);
      out += `rd_${t}(x, y, `;
      i = j;
      continue;
    }
    if (next === '(' && (t === 'get_global_id' || t === 'get_global_size')) {
      // OpenCL's work-item calls (Ready's Ginzburg–Landau ramps): the cell's x or y, or the field's width or height
      // (a 3D z: 0 of 1)
      let k = j + 1;
      while (k < tokens.length && /^\s+$/.test(tokens[k])) k++;
      const dim = tokens[k];
      let e = k + 1;
      while (e < tokens.length && /^\s+$/.test(tokens[e])) e++;
      if (!/^[012]$/.test(dim ?? '') || tokens[e] !== ')') throw new RuleError(`can't read ${t}(): expected 0, 1 or 2`);
      out += t === 'get_global_id' ? ['f32(x)', 'f32(y)', '0.0'][+dim] : ['f32(info.width)', 'f32(info.height)', '1.0'][+dim];
      i = e;
      continue;
    }
    if (next === '(') {
      const f = FUNCTIONS[t];
      if (!f) throw new RuleError(`unsupported function '${t}'`);
      out += f;
      continue;
    }
    if (!known.has(t) && !locals.has(t)) unknown.add(t);
    used.add(t);
    out += `v_${t}`;
  }
  if (unknown.size) throw new RuleError(`unknown name${unknown.size > 1 ? 's' : ''}: ${[...unknown].join(', ')}`);
  if (/\?/.test(out)) throw new RuleError(`the ?: operator isn't supported; use select() or mix()`);
  return { code: out, used };
}

// --- shader generation


/**
 * Single neighbours (rdui's own, not Ready's), as they look on screen: north_a is a in the cell above, and so on, for
 * hand-written stencils (ports of Ready kernel rules). A wall neighbour reads as the cell itself, as in the others.
 */
const NEIGHBOURS: [string, number, number][] = [
  ['north', 0, -1], ['north_east', 1, -1], ['east', 1, 0], ['south_east', 1, 1],
  ['south', 0, 1], ['south_west', -1, 1], ['west', -1, 0], ['north_west', -1, -1],
];

/** Neighbourhood operators a formula can use on any reagent, as in Ready (plus the single neighbours). */
/** Neighbours two cells away along the axes (for upwind-biased stencils: flux limiters look two cells upstream). */
const FAR_NEIGHBOURS: [string, number, number][] = [['north2', 0, -2], ['east2', 2, 0], ['south2', 0, 2], ['west2', -2, 0]];
const STENCIL_OPS = ['laplacian', 'bilaplacian', 'x_gradient', 'y_gradient', 'gradient_mag_squared', ...NEIGHBOURS.map((n) => n[0]), ...FAR_NEIGHBOURS.map((n) => n[0])];

/** Ready's 21-point bilaplacian, RotationallySymmetric5x5(0, 1, 1, -2, -10, 36) / 3. */
const BILAP_5X5 = [
  [0, 1, 1, 1, 0],
  [1, -2, -10, -2, 1],
  [1, -10, 36, -10, 1],
  [1, -2, -10, -2, 1],
  [0, 1, 1, 1, 0],
];

/**
 * Extra stencils (the 9-point Laplacian is generated separately, with
 * membranes). Points are [dx, dy, weight] in rdui's y-down grid; Ready's +y
 * points up, so its y_gradient samples the row above as positive.
 */
const STENCILS: { op: string; v: string; points: [number, number, number][]; div: number; dxPower: number }[] = [
  { op: 'bilaplacian', v: 'BL', div: 3, dxPower: 4, points: BILAP_5X5.flatMap((row, j) => row.map((w, i) => [i - 2, j - 2, w] as [number, number, number])).filter((p) => p[2] !== 0) },
  { op: 'x_gradient', v: 'GX', div: 2, dxPower: 1, points: [[1, 0, 1], [-1, 0, -1]] },
  { op: 'y_gradient', v: 'GY', div: 2, dxPower: 1, points: [[0, -1, 1], [0, 1, -1]] },
  ...NEIGHBOURS.map(([op, dx, dy]) => ({ op, v: `Q${op.split('_').map((w) => w[0].toUpperCase()).join('')}`, div: 1, dxPower: 0, points: [[dx, dy, 1]] as [number, number, number][] })),
  ...FAR_NEIGHBOURS.map(([op, dx, dy]) => ({ op, v: `Q2${op[0].toUpperCase()}`, div: 1, dxPower: 0, points: [[dx, dy, 1]] as [number, number, number][] })),
];

export interface CompiledRule {
  rule: RuleDef;
  layout: Layout;
  stepWGSL: string;
  /** Index of each param in the globals uniform. */
  globalIndex: Map<string, number>;
  globalVec4s: number;
  /** Set when the step shader reads FFT-computed operators (bindings 5, 6). */
  spectral?: { second: Second; exact: boolean; /** mixed: the FFT pairs given the Poisson solve, as a bitmask */ poissonPairs?: number };
}

export function compileRule(rule: RuleDef): CompiledRule {
  if (rule.reagents.length < 1 || rule.reagents.length > MAX_REAGENTS) throw new RuleError(`rules need 1–${MAX_REAGENTS} reagents`);
  if (rule.paintable.length > MAX_PAINTABLE) throw new RuleError(`at most ${MAX_PAINTABLE} paintable parameters`);
  for (const p of rule.paintable) if (!rule.params.some((q) => q.name === p)) throw new RuleError(`paintable '${p}' isn't a parameter`);

  const layout = layoutOf(rule);
  const { S, P } = layout;
  const R = rule.reagents;
  const mem = rule.membrane;
  if (mem && !rule.params.some((p) => p.name === mem.param)) throw new RuleError(`membrane param '${mem.param}' isn't a parameter`);
  const memSlot = mem ? layout.paramNames.indexOf(mem.param) : -1;
  const known = new Set<string>([
    ...R, ...R.map((r) => `delta_${r}`), ...R.flatMap((r) => [...STENCIL_OPS, 'kernel', 'wave_cos', 'wave_sin', 'heat1', 'heat2', 'kse', 'flow_x', 'flow_y', 'poisson', 'advect', 'advect_cubic', 'sample'].map((op) => `${op}_${r}`)),
    ...rule.params.map((p) => p.name), 'timestep', 'time', 'cell_dx',
  ]);
  const { code, used } = translateFormula(rule.formula, known);

  const globalIndex = new Map<string, number>();
  rule.params.forEach((p, i) => globalIndex.set(p.name, i));
  const globalVec4s = Math.max(1, Math.ceil(rule.params.length / 4));

  const lapSlots = new Set<number>();
  R.forEach((r, i) => used.has(`laplacian_${r}`) && lapSlots.add(i >> 2));
  // other stencils: which state slots need each one
  const needs = (op: string) => {
    const set = new Set<number>();
    R.forEach((r, i) => {
      if (used.has(`${op}_${r}`) || (op.endsWith('_gradient') && used.has(`gradient_mag_squared_${r}`))) set.add(i >> 2);
    });
    return set;
  };
  const dxIndex = rule.params.findIndex((p) => p.name === 'dx');
  const dxSlot = layout.paramNames.indexOf('dx');
  const dxExpr = dxSlot > 0 ? slotRef('params', 'pb', dxSlot) : dxIndex >= 0 ? `g[${dxIndex >> 2}].${COMP[dxIndex & 3]}` : '1.0';

  const spectral = rule.laplacian === 'spectral' || rule.laplacian === 'spectral-exact';
  if (spectral && mem) throw new RuleError('membranes need the stencil Laplacian');
  const kernelSlots = needs('kernel');
  if (kernelSlots.size && !spectral) throw new RuleError(`kernel_ needs laplacian: 'spectral'`);
  if (kernelSlots.size && needs('bilaplacian').size) throw new RuleError(`a rule can use bilaplacian_ or kernel_, not both`);
  if (kernelSlots.size && !rule.params.some((p) => p.name === 'kernel_sigma' || p.name === 'lap_size')) throw new RuleError(`kernel_ needs a 'kernel_sigma' (or 'lap_size') parameter`);
  const cosSlots = needs('wave_cos'), sinSlots = needs('wave_sin');
  const propagator = cosSlots.size + sinSlots.size > 0;
  if (propagator && !spectral) throw new RuleError(`wave_cos_ and wave_sin_ need laplacian: 'spectral'`);
  if (propagator && (lapSlots.size || kernelSlots.size || needs('bilaplacian').size)) throw new RuleError(`wave_cos_/wave_sin_ can't be combined with other spectral operators`);
  const heat1Slots = needs('heat1'), heat2Slots = needs('heat2');
  const heat = heat1Slots.size + heat2Slots.size > 0;
  if (heat && !spectral) throw new RuleError(`heat1_ and heat2_ need laplacian: 'spectral'`);
  if (heat && (propagator || lapSlots.size || kernelSlots.size || needs('bilaplacian').size)) throw new RuleError(`heat1_/heat2_ can't be combined with other spectral operators`);
  if (heat && !rule.params.some((p) => p.name === 'heat_D1')) throw new RuleError(`heat1_/heat2_ need 'heat_D1' (and 'heat_D2') parameters`);
  const kseSlots = needs('kse');
  const kse = kseSlots.size > 0;
  if (kse && !spectral) throw new RuleError(`kse_ needs laplacian: 'spectral'`);
  if (kse && (propagator || heat || lapSlots.size || kernelSlots.size || needs('bilaplacian').size)) throw new RuleError(`kse_ can't be combined with other spectral operators`);
  const flowXSlots = needs('flow_x'), flowYSlots = needs('flow_y');
  const flow = flowXSlots.size + flowYSlots.size > 0;
  if (flow && !spectral) throw new RuleError(`flow_x_ and flow_y_ need laplacian: 'spectral'`);
  if (flow && (propagator || heat || kse || lapSlots.size || kernelSlots.size || needs('bilaplacian').size)) throw new RuleError(`flow_x_/flow_y_ can't be combined with other spectral operators`);
  const poissonSlots = needs('poisson');
  const poisson = poissonSlots.size > 0;
  if (poisson && !spectral) throw new RuleError(`poisson_ needs laplacian: 'spectral'`);
  if (poisson && (heat || kse || flow || lapSlots.size || kernelSlots.size || needs('bilaplacian').size)) throw new RuleError(`poisson_ can only share the FFT with wave_cos_/wave_sin_`);
  // the FFT works on pairs of state slots (8 reagents), each pair getting one treatment: Poisson or the propagator
  const poissonPairs = new Set([...poissonSlots].map((k) => k >> 1));
  const clash = [...cosSlots, ...sinSlots].find((k) => poissonPairs.has(k >> 1));
  if (clash !== undefined) throw new RuleError(`poisson_ and wave_ reagents must be in different groups of 8 (reagents ${clash * 4 + 1}… share one)`);
  for (const k of [...sinSlots, ...heat1Slots, ...kseSlots, ...flowXSlots, ...poissonSlots]) lapSlots.add(k);
  for (const k of [...cosSlots, ...heat2Slots, ...flowYSlots]) kernelSlots.add(k);
  const spectralBilap = spectral && (needs('bilaplacian').size > 0 || kernelSlots.size > 0);
  const L: string[] = [];
  const add = (s: string) => L.push(s);
  // cell: grid spacing relative to full resolution (the app's resolution scale), multiplies dx
  // cell: grid spacing factor; dt: timestep factor (shorter steps on a finer grid)
  // (time: simulated time so far, the steps times the timestep, set once per batch of steps; formulas see it as `time`)
  add(`struct Info { width: u32, height: u32, cell: f32, dt: f32, time: f32, _t0: f32, _t1: f32, _t2: f32 };`);
  add(`@group(0) @binding(0) var<uniform> info: Info;`);
  add(`@group(0) @binding(1) var<uniform> g: array<vec4<f32>, ${globalVec4s}>;`);
  add(`@group(0) @binding(2) var<storage, read> params: array<vec4<f32>>;`);
  add(`@group(0) @binding(3) var<storage, read> src: array<vec4<f32>>;`);
  add(`@group(0) @binding(4) var<storage, read_write> dst: array<vec4<f32>>;`);
  if (spectral && lapSlots.size) add(`@group(0) @binding(5) var<storage, read> lapK: array<vec4<f32>>;`);
  if (spectralBilap) add(`@group(0) @binding(6) var<storage, read> bilapK: array<vec4<f32>>;`);
  add(`fn cellIndex(x: i32, y: i32) -> u32 {
  let w = i32(info.width); let h = i32(info.height);
  return u32(((y + h) % h) * w + ((x + w) % w));
}`);
  add(`fn isWall(c: u32) -> bool { return params[c * ${P}u].x > 0.5; }`);
  // Walls are frozen at what they hold (the rest values, as drawn). Next to a sealed wall (flag 1)
  // the stencils use the cell's own value: no flux through it (Neumann). A feed wall (flag 2) is an
  // ordinary neighbour holding its rest values, which diffuse out (Dirichlet). FFT rules can't seal
  // (their Laplacian sees every cell), so all their walls feed, the stencil terms too, to agree.
  add(spectral ? `fn isSealed(c: u32) -> bool { return false; }` : `fn isSealed(c: u32) -> bool { let w = params[c * ${P}u].x; return w > 0.5 && w < 1.5; }`);
  add(`// OpenCL-style pow: negative bases work for integer exponents.
fn rd_pow(x: f32, y: f32) -> f32 {
  if (x > 0.0) { return pow(x, y); }
  if (x == 0.0) { return select(0.0, 1.0, y == 0.0); }
  if (fract(y) == 0.0) { let r = pow(-x, y); return select(r, -r, fract(y * 0.5) != 0.0); }
  return pow(x, y);
}
fn rd_fmod(x: f32, y: f32) -> f32 { return x - y * trunc(x / y); }
fn rd_hypot(x: f32, y: f32) -> f32 { return length(vec2<f32>(x, y)); }`);
  // advect_<r>(ux, uy): r where the flow brings it from, a step back along (ux, uy) (y up), bilinear between the four
  // cells about that point (semi-Lagrangian, stable at any step)
  // advect_cubic_<r>: the same, Catmull–Rom over the 4×4 cells about it (much less blur), held within the nearest
  // four's range so it never overshoots (no new highs or lows, no ringing)
  R.forEach((r, i) => {
    const at = (a: string, b: string) => `src[cellIndex(${a}, ${b}) * ${S}u + ${i >> 2}u].${COMP[i & 3]}`;
    const head = (name: string) => `fn rd_${name}_${r}(x: i32, y: i32, ddx: f32, dt: f32, ux: f32, uy: f32) -> f32 {
  let px = f32(x) - ux * dt / ddx; let py = f32(y) + uy * dt / ddx;
  let fx = px - floor(px); let fy = py - floor(py);
  let i = i32(floor(px)); let j = i32(floor(py));`;
    // sample_<r>(di, dj): r di cells east and dj north (y up) of here, bilinear between cells, wrapping however far
    if (used.has(`sample_${r}`)) add(`fn rd_sample_${r}(x: i32, y: i32, di: f32, dj: f32) -> f32 {
  let px = f32(x) + di; let py = f32(y) - dj;
  let fx = px - floor(px); let fy = py - floor(py);
  let w = i32(info.width); let h = i32(info.height);
  let i = ((i32(floor(px)) % w) + w) % w; let j = ((i32(floor(py)) % h) + h) % h;
  return mix(mix(${at('i', 'j')}, ${at('i + 1', 'j')}, fx), mix(${at('i', 'j + 1')}, ${at('i + 1', 'j + 1')}, fx), fy);
}`);
    if (used.has(`advect_${r}`)) add(`${head('advect')}
  return mix(mix(${at('i', 'j')}, ${at('i + 1', 'j')}, fx), mix(${at('i', 'j + 1')}, ${at('i + 1', 'j + 1')}, fx), fy);
}`);
    if (used.has(`advect_cubic_${r}`)) add(`${head('advect_cubic')}
  let wx = vec4<f32>(((-0.5 * fx + 1.0) * fx - 0.5) * fx, (1.5 * fx - 2.5) * fx * fx + 1.0, ((-1.5 * fx + 2.0) * fx + 0.5) * fx, (0.5 * fx - 0.5) * fx * fx);
  let wy = vec4<f32>(((-0.5 * fy + 1.0) * fy - 0.5) * fy, (1.5 * fy - 2.5) * fy * fy + 1.0, ((-1.5 * fy + 2.0) * fy + 0.5) * fy, (0.5 * fy - 0.5) * fy * fy);
  var sum = 0.0;
  for (var b = 0; b < 4; b++) {
    let row = vec4<f32>(${[0, 1, 2, 3].map((a) => at(`i + ${a - 1}`, 'j + b - 1')).join(', ')});
    sum += wy[b] * dot(wx, row);
  }
  let q00 = ${at('i', 'j')}; let q10 = ${at('i + 1', 'j')}; let q01 = ${at('i', 'j + 1')}; let q11 = ${at('i + 1', 'j + 1')};
  return clamp(sum, min(min(q00, q10), min(q01, q11)), max(max(q00, q10), max(q01, q11)));
}`);
  });
  add(`@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= info.width || gid.y >= info.height) { return; }
  let x = i32(gid.x); let y = i32(gid.y);
  let ci = cellIndex(x, y);
  let sb = ci * ${S}u;
  let pb = ci * ${P}u;`);
  for (let k = 0; k < S; k++) add(`  let s${k} = src[sb + ${k}u];`);
  add(`  if (isWall(ci)) {`);
  for (let k = 0; k < S; k++) add(`    dst[sb + ${k}u] = s${k};`);
  add(`    return;\n  }`);

  // Membrane-gated components per state slot.
  const gated = new Map<number, boolean[]>();
  if (mem) {
    for (const r of mem.reagents) {
      const i = R.indexOf(r);
      if (i < 0) throw new RuleError(`membrane reagent '${r}' isn't a reagent`);
      const m = gated.get(i >> 2) ?? [false, false, false, false];
      m[i & 3] = true;
      gated.set(i >> 2, m);
    }
  }
  const memValue = (cell: string) =>
    memSlot > 0 ? slotRef('params', `${cell} * ${P}u`, memSlot) : `g[${(rule.params.findIndex((p) => p.name === mem!.param)) >> 2}].${COMP[rule.params.findIndex((p) => p.name === mem!.param) & 3]}`;

  add(`  let rd_dx = ${dxExpr} * info.cell;`);
  if (used.has('cell_dx')) add('  let v_cell_dx = rd_dx;'); // (a formula's own stencils: dx at the feature size)
  if (lapSlots.size && spectral) {
    for (const k of lapSlots) add(`  let L${k} = lapK[sb + ${k}u];`);
  } else if (lapSlots.size) {
    if (mem) add(`  let myCell = ${memValue('ci')};`);
    for (const k of lapSlots) {
      add(`  var L${k} = -20.0 * s${k};`);
      const g = gated.get(k);
      if (g) add(`  let gate${k} = vec4<bool>(${g.join(', ')});`);
    }
    const nbs: [number, number, number][] = [
      [1, 0, 4], [-1, 0, 4], [0, 1, 4], [0, -1, 4], [1, 1, 1], [-1, 1, 1], [1, -1, 1], [-1, -1, 1],
    ];
    nbs.forEach(([dx, dy, w], n) => {
      add(`  let n${n} = cellIndex(x + ${dx}, y + ${dy}); let nw${n} = isSealed(n${n});`);
      if (mem) add(`  let other${n} = abs(${memValue(`n${n}`)} - myCell) > 0.5;`);
      for (const k of lapSlots) {
        const cond = gated.get(k) ? `vec4<bool>(nw${n}) | (vec4<bool>(other${n}) & gate${k})` : `nw${n}`;
        add(`  L${k} += ${w.toFixed(1)} * select(src[n${n} * ${S}u + ${k}u], s${k}, ${cond});`);
      }
    });
    for (const k of lapSlots) add(`  L${k} = L${k} / (6.0 * rd_dx * rd_dx);`);
  }
  // with a reach, each single neighbour is the mean of a box of cells reach away (2·⌊reach/2⌋+1 wide), so the
  // stencil sees features reach times larger; one pass over the area adds each cell to every box it falls in
  const reachI = rule.reach ? rule.params.findIndex((p) => p.name === rule.reach) : -1;
  if (rule.reach && (reachI < 0 || rule.paintable.includes(rule.reach))) throw new RuleError(`reach '${rule.reach}' must be an unpainted parameter`);
  const wide = reachI >= 0 ? STENCILS.filter((st) => NEIGHBOURS.some((n) => n[0] === st.op) && needs(st.op).size) : [];
  if (wide.length) {
    const slots = [...new Set(wide.flatMap((st) => [...needs(st.op)]))];
    add(`  let rd_R = max(1, i32(round(g[${reachI >> 2}].${COMP[reachI & 3]}))); let rd_h = rd_R / 2; let rd_E = rd_R + rd_h;`);
    for (const st of wide) for (const k of slots) add(`  var ${st.v}${k} = vec4<f32>(0.0);`);
    add(`  for (var j = -rd_E; j <= rd_E; j++) { for (var i = -rd_E; i <= rd_E; i++) {`);
    add(`    let rn = cellIndex(x + i, y + j); let rw = isSealed(rn);`);
    for (const k of slots) add(`    let rv${k} = select(src[rn * ${S}u + ${k}u], s${k}, rw);`);
    for (const st of wide) {
      const [, dx, dy] = NEIGHBOURS.find((n) => n[0] === st.op)!;
      add(`    if (abs(i - ${dx} * rd_R) <= rd_h && abs(j - ${dy} * rd_R) <= rd_h) { ${slots.map((k) => `${st.v}${k} += rv${k};`).join(' ')} }`);
    }
    add(`  } }`);
    add(`  let rd_box = f32((2 * rd_h + 1) * (2 * rd_h + 1));`);
    for (const st of wide) for (const k of slots) add(`  ${st.v}${k} = ${st.v}${k} / rd_box;`);
  }
  for (const st of STENCILS) {
    const slots = needs(st.op);
    if (!slots.size || wide.includes(st)) continue;
    if (spectral && st.op === 'bilaplacian') {
      for (const k of slots) add(`  let ${st.v}${k} = bilapK[sb + ${k}u];`);
      continue;
    }
    for (const k of slots) add(`  var ${st.v}${k} = vec4<f32>(0.0);`);
    st.points.forEach(([dx, dy, w], n) => {
      add(`  let ${st.v}n${n} = cellIndex(x + ${dx}, y + ${dy}); let ${st.v}w${n} = isSealed(${st.v}n${n});`);
      for (const k of slots) add(`  ${st.v}${k} += ${w.toFixed(1)} * select(src[${st.v}n${n} * ${S}u + ${k}u], s${k}, ${st.v}w${n});`);
    });
    for (const k of slots) add(`  ${st.v}${k} = ${st.v}${k} / (${st.div.toFixed(1)} * pow(rd_dx, ${st.dxPower.toFixed(1)}));`);
  }

  for (const k of kernelSlots) add(`  let KR${k} = bilapK[sb + ${k}u];`);
  R.forEach((r, i) => {
    add(`  var v_${r} = s${i >> 2}.${COMP[i & 3]};`);
    if (used.has(`kernel_${r}`)) add(`  let v_kernel_${r} = KR${i >> 2}.${COMP[i & 3]};`);
    if (used.has(`wave_cos_${r}`)) add(`  let v_wave_cos_${r} = KR${i >> 2}.${COMP[i & 3]};`);
    if (used.has(`wave_sin_${r}`)) add(`  let v_wave_sin_${r} = L${i >> 2}.${COMP[i & 3]};`);
    if (used.has(`heat1_${r}`)) add(`  let v_heat1_${r} = L${i >> 2}.${COMP[i & 3]};`);
    if (used.has(`heat2_${r}`)) add(`  let v_heat2_${r} = KR${i >> 2}.${COMP[i & 3]};`);
    if (used.has(`kse_${r}`)) add(`  let v_kse_${r} = L${i >> 2}.${COMP[i & 3]};`);
    if (used.has(`poisson_${r}`)) add(`  let v_poisson_${r} = L${i >> 2}.${COMP[i & 3]};`);
    if (used.has(`flow_x_${r}`)) add(`  let v_flow_x_${r} = L${i >> 2}.${COMP[i & 3]};`);
    if (used.has(`flow_y_${r}`)) add(`  let v_flow_y_${r} = KR${i >> 2}.${COMP[i & 3]};`);
    add(`  var v_delta_${r} = 0.0;`);
    if (used.has(`laplacian_${r}`)) add(`  let v_laplacian_${r} = L${i >> 2}.${COMP[i & 3]};`);
    const c = `${i >> 2}.${COMP[i & 3]}`;
    const gm = used.has(`gradient_mag_squared_${r}`);
    for (const st of STENCILS) if (used.has(`${st.op}_${r}`) || (gm && st.op.endsWith('_gradient'))) add(`  let v_${st.op}_${r} = ${st.v}${c};`);
    if (gm) add(`  let v_gradient_mag_squared_${r} = v_x_gradient_${r} * v_x_gradient_${r} + v_y_gradient_${r} * v_y_gradient_${r};`);
  });
  rule.params.forEach((p, i) => {
    if (!used.has(p.name) && p.name !== 'timestep') return;
    const slot = layout.paramNames.indexOf(p.name);
    const v = slot > 0 ? slotRef('params', 'pb', slot) : `g[${i >> 2}].${COMP[i & 3]}`;
    add(`  let v_${p.name} = ${v}${p.name === 'timestep' ? ' * info.dt' : ''};`);
  });
  if (!rule.params.some((p) => p.name === 'timestep')) add(`  let v_timestep = info.dt;`);
  if (!rule.params.some((p) => p.name === 'time')) add(`  let v_time = info.time;`);
  add(`  // --- formula`);
  add(code.split('\n').map((l) => '  ' + l.trim()).filter((l) => l.trim()).join('\n'));
  add(`  // ---`);
  for (let k = 0; k < S; k++) {
    const comps = [0, 1, 2, 3].map((c) => {
      const r = R[k * 4 + c];
      return r ? `v_${r} + v_timestep * v_delta_${r}` : '0.0';
    });
    add(`  dst[sb + ${k}u] = vec4<f32>(${comps.join(', ')});`);
  }
  add(`}`);
  return { rule, layout, stepWGSL: L.join('\n'), globalIndex, globalVec4s, spectral: spectral ? { poissonPairs: [...poissonPairs].reduce((m, p) => m | (1 << p), 0), second: poisson ? 'mixed' : flow ? 'flow' : kse ? 'kse' : heat ? 'heat' : propagator ? 'propagator' : kernelSlots.size ? 'kernel' : spectralBilap ? 'bilap' : 'none', exact: rule.laplacian === 'spectral-exact' } : undefined };
}

// --- initial state

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function packetValue(f: Extract<Fill, { type: 'packet' }>, at: { cx: number; cy: number } | null, x: number, y: number) {
  if (!at) return 0;
  const dx = x + 0.5 - at.cx, dy = y + 0.5 - at.cy;
  const th = (f.kx ?? 0) * dx + (f.ky ?? 0) * dy + (f.phase ?? 0);
  return f.amp * Math.exp(-(dx * dx + dy * dy) / (2 * f.sigma * f.sigma)) * (f.part === 'sin' ? Math.sin(th) : Math.cos(th));
}

/** Cell indices covered by a shape. */
function shapeCells(shape: Shape, w: number, h: number, salt: number): number[] {
  const out: number[] = [];
  switch (shape.type) {
    case 'everywhere':
      for (let i = 0; i < w * h; i++) out.push(i);
      break;
    case 'rectangle': {
      const x0 = Math.floor(Math.min(shape.x0, shape.x1) * w), x1 = Math.ceil(Math.max(shape.x0, shape.x1) * w);
      const y0 = Math.floor(Math.min(shape.y0, shape.y1) * h), y1 = Math.ceil(Math.max(shape.y0, shape.y1) * h);
      for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) out.push(y * w + x);
      break;
    }
    case 'circle': {
      const r = shape.r * Math.max(w, h), cx = shape.cx * w, cy = shape.cy * h;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r) out.push(y * w + x);
      break;
    }
    case 'ellipse': {
      const L = Math.max(w, h), a = shape.rx * L, b = shape.ry * L, cx = shape.cx * w, cy = shape.cy * h;
      const [lo, hi] = shape.band ? [shape.band[0] * L, shape.band[1] * L] : [-Infinity, 0];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        // (|q| - 1) / |grad |q||, q = (x/a, y/b): the distance to the outline, close to exact near it
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy, q = Math.hypot(dx / a, dy / b) || 1e-9;
        const d = (q - 1) / (Math.hypot(dx / (a * a * q), dy / (b * b * q)) || 1e-9);
        if (d >= lo && d <= hi) out.push(y * w + x);
      }
      break;
    }
    case 'path': {
      const L = Math.max(w, h), r = shape.w * L, pts = shape.points.map(([x, y]) => [x * w, y * h]);
      if (shape.closed && pts.length > 2) pts.push(pts[0]);
      const hit = new Uint8Array(w * h);
      for (let k = 0; k + 1 < pts.length; k++) {
        const [ax, ay] = pts[k], [bx, by] = pts[k + 1], dx = bx - ax, dy = by - ay, dd = dx * dx + dy * dy || 1e-9;
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r)), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + r));
        const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r)), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + r));
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const px = x + 0.5 - ax, py = y + 0.5 - ay, t = Math.max(0, Math.min(1, (px * dx + py * dy) / dd));
          if ((px - t * dx) ** 2 + (py - t * dy) ** 2 <= r * r) hit[y * w + x] = 1;
        }
      }
      for (let i = 0; i < w * h; i++) if (hit[i]) out.push(i);
      break;
    }
    case 'spots': {
      const rnd = mulberry32(shape.seed ^ salt);
      const placed: [number, number][] = [];
      for (let n = 0, miss = 0; n < shape.count; n++) {
        const r = shape.minSize + Math.floor(rnd() * (shape.maxSize - shape.minSize + 1));
        const cx = Math.floor(rnd() * w), cy = Math.floor(rnd() * h);
        // (gap: evenly spread, darts thrown till one lands far enough from the rest; given up after 2000 misses in a row)
        if (shape.gap) {
          const g = shape.gap;
          if (placed.some(([u, v]) => { const dx = Math.abs(u - cx), dy = Math.abs(v - cy); return Math.hypot(Math.min(dx, w - dx), Math.min(dy, h - dy)) < g; })) {
            if (++miss > 2000) break;
            n--; continue;
          }
          miss = 0; placed.push([cx, cy]);
        }
        for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) out.push(((cy + y + h) % h) * w + ((cx + x + w) % w));
      }
      break;
    }
  }
  return out;
}

/**
 * Build the initial state and per-cell params for a rule on a w×h grid.
 * Like Ready, reagents start at 0 and the overlays are applied on top; pass
 * `base: 'rest'` to start from the rule's rest state instead (a clean field).
 */
function scaleOverlay(o: Overlay, cell: number): Overlay {
  const f = o.fill, sh = o.shape;
  const fill: Fill = f.type === 'packet' ? { ...f, sigma: f.sigma / cell, kx: (f.kx ?? 0) * cell, ky: (f.ky ?? 0) * cell }
    : f.type === 'bump' ? { ...f, edge: (f.edge ?? 2) / cell } : f.type === 'smooth_noise' || f.type === 'gradient_noise' ? { ...f, size: (f.size ?? 32) / cell, sizeY: (f.sizeY ?? f.size ?? 32) / cell } : f.type === 'vortices' ? { ...f, core: f.core / cell } : f;
  const shape: Shape = sh.type === 'spots' ? { ...sh, minSize: Math.max(1, Math.round(sh.minSize / cell)), maxSize: Math.max(1, Math.round(sh.maxSize / cell)), ...(sh.gap ? { gap: sh.gap / cell } : {}) } : sh;
  return { ...o, fill, shape };
}

/**
 * The rule's initial field on a w×h grid. `cell` is the grid spacing relative to
 * full resolution (2 at half resolution): sizes given in cells (spots, packet
 * widths and wavenumbers, bump rims) are scaled so the field looks the same.
 */
export function initialField(rule: RuleDef, w: number, h: number, globals: Record<string, number>, base: 'zero' | 'rest' = 'zero', cell = 1) {
  // noise sizes set by parameters: their values now
  const sized = (f: Fill): Fill => (f.type === 'smooth_noise' || f.type === 'gradient_noise') && (f.sizeParam || f.sizeYParam)
    ? { ...f, size: globals[f.sizeParam ?? ''] ?? f.size, sizeY: globals[f.sizeYParam ?? ''] ?? f.sizeY } : f;
  if (rule.initial.some((o) => sized(o.fill) !== o.fill)) rule = { ...rule, initial: rule.initial.map((o) => ({ ...o, fill: sized(o.fill) })) };
  if (cell !== 1) rule = { ...rule, initial: rule.initial.map((o) => scaleOverlay(o, cell)) };
  const { S, P, paramNames } = layoutOf(rule);
  const state = new Float32Array(w * h * S * 4);
  const params = new Float32Array(w * h * P * 4);
  const cells = w * h;
  for (let i = 0; i < cells; i++) {
    if (base === 'rest') rule.rest.forEach((v, r) => (state[i * S * 4 + r] = v));
    paramNames.forEach((n, k) => (params[i * P * 4 + k] = k === 0 ? 0 : globals[n]));
  }
  // Spots overlays share positions per reset when they share a seed; vary between resets.
  const salt = Math.floor(Math.random() * 2 ** 31);
  for (const o of rule.initial) {
    const r = rule.reagents.indexOf(o.chem), pslot = r < 0 ? paramNames.indexOf(o.chem) : -1;
    if (r < 0 && pslot < 0) continue;
    const [arr, stride, slot] = r >= 0 ? [state, S * 4, r] : [params, P * 4, pslot];
    // a smooth bump reaches past the circle's rim, so its tail isn't cut off
    const sh = o.shape, fill = o.fill;
    const bump = fill.type === 'bump' && sh.type === 'circle' ? { cx: sh.cx * w, cy: sh.cy * h, r: sh.r * Math.max(w, h), e: fill.edge ?? 2 } : null;
    const pk = fill.type === 'packet' && sh.type === 'circle' ? { cx: sh.cx * w, cy: sh.cy * h } : null;
    const sn = fill.type === 'smooth_noise' ? smoothNoise(fill, w, h) : fill.type === 'gradient_noise' ? gradientNoise(fill, w, h) : null;
    const wrap = bump && fill.type === 'bump' && fill.wrap;
    // (distances from the bump's middle, wrapping round the field's edges for a wrapping bump)
    const dist = (x: number, y: number) => {
      let dx = x + 0.5 - bump!.cx, dy = y + 0.5 - bump!.cy;
      if (wrap) { dx -= w * Math.round(dx / w); dy -= h * Math.round(dy / h); }
      return Math.hypot(dx, dy);
    };
    const cellsOf = wrap ? [...Array(w * h).keys()].filter((c) => dist(c % w, Math.floor(c / w)) <= bump!.r + 4 * bump!.e)
      : bump ? shapeCells({ ...sh, r: (bump.r + 4 * bump.e) / Math.max(w, h) } as Shape, w, h, salt) : shapeCells(sh, w, h, salt);
    for (const c of cellsOf) {
      const v =
        fill.type === 'constant' ? fill.value
        : fill.type === 'packet' ? packetValue(fill, pk, c % w, Math.floor(c / w))
        : fill.type === 'bump' ? (bump ? fill.value * 0.5 * (1 - Math.tanh((dist(c % w, Math.floor(c / w)) - bump.r) / bump.e)) : fill.value)
        : fill.type === 'bowl' ? bowlValue(fill.value, sh, c % w, Math.floor(c / w), w, h)
        : fill.type === 'ramp' ? rampValue(fill, sh, c % w, Math.floor(c / w), w, h)
        : fill.type === 'vortices' ? vortexValue(fill, c % w, Math.floor(c / w), w, h)
        : sn ? sn[c]
        : fill.low + Math.random() * (fill.high - fill.low);
      const k = c * stride + slot;
      switch (o.op) {
        case 'overwrite': arr[k] = v; break;
        case 'add': arr[k] += v; break;
        case 'subtract': arr[k] -= v; break;
        case 'multiply': arr[k] *= v; break;
      }
    }
  }
  return { state, params };
}

/**
 * The gradient_noise fill over the whole w×h field: Perlin noise (random unit gradients on wrapping lattices, quintic
 * easing), octaves summed, stretched from its own lowest to highest to low–high (its spread is less than value noise's).
 */
function gradientNoise(fill: NoiseFill, w: number, h: number) {
  const out = new Float32Array(w * h);
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  let amp = 1, size = Math.max(1, fill.size ?? 32), sizeY = Math.max(1, fill.sizeY ?? fill.size ?? 32);
  for (let o = 0; o < (fill.octaves ?? 4); o++, amp *= fill.roughness ?? 0.5, size /= 2, sizeY /= 2) {
    const nx = Math.max(1, Math.round(w / size)), ny = Math.max(1, Math.round(h / sizeY));
    const ang = Float32Array.from({ length: nx * ny }, () => Math.random() * 2 * Math.PI);
    const dot = (i: number, j: number, dx: number, dy: number) => {
      const a = ang[(((j % ny) + ny) % ny) * nx + (((i % nx) + nx) % nx)];
      return Math.cos(a) * dx + Math.sin(a) * dy;
    };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w * nx, v = (y + 0.5) / h * ny, i = Math.floor(u), j = Math.floor(v), du = u - i, dv = v - j;
      const fu = fade(du), fv = fade(dv);
      const a = dot(i, j, du, dv) + (dot(i + 1, j, du - 1, dv) - dot(i, j, du, dv)) * fu;
      const b = dot(i, j + 1, du, dv - 1) + (dot(i + 1, j + 1, du - 1, dv - 1) - dot(i, j + 1, du, dv - 1)) * fu;
      out[y * w + x] += amp * (a + (b - a) * fv);
    }
  }
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < w * h; k++) { lo = Math.min(lo, out[k]); hi = Math.max(hi, out[k]); }
  for (let k = 0; k < w * h; k++) out[k] = fill.low + (fill.high - fill.low) * (out[k] - lo) / Math.max(hi - lo, 1e-9);
  return out;
}

/** The smooth_noise fill over the whole w×h field: value noise on wrapping lattices, octaves summed, mapped to low–high. */
function smoothNoise(fill: NoiseFill, w: number, h: number) {
  const out = new Float32Array(w * h);
  const fade = (t: number) => t * t * (3 - 2 * t);
  let amp = 1, total = 0, size = Math.max(1, fill.size ?? 32), sizeY = Math.max(1, fill.sizeY ?? fill.size ?? 32);
  for (let o = 0; o < (fill.octaves ?? 4); o++, amp *= fill.roughness ?? 0.5, size /= 2, sizeY /= 2) {
    const nx = Math.max(1, Math.round(w / size)), ny = Math.max(1, Math.round(h / sizeY));
    const lat = Float32Array.from({ length: nx * ny }, () => Math.random());
    const at = (i: number, j: number) => lat[(j % ny) * nx + (i % nx)];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w * nx, v = (y + 0.5) / h * ny, i = Math.floor(u), j = Math.floor(v), fu = fade(u - i), fv = fade(v - j);
      const a = at(i, j) + (at(i + 1, j) - at(i, j)) * fu, b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * fu;
      out[y * w + x] += amp * (a + (b - a) * fv);
    }
    total += amp;
  }
  for (let k = 0; k < w * h; k++) out[k] = fill.low + (fill.high - fill.low) * out[k] / total;
  return out;
}

function bowlValue(value: number, sh: Shape, x: number, y: number, w: number, h: number) {
  if (sh.type !== 'circle') return value;
  const r = sh.r * Math.max(w, h);
  return value * ((x + 0.5 - sh.cx * w) ** 2 + (y + 0.5 - sh.cy * h) ** 2) / (r * r);
}

function rampValue(fill: { from: number; to: number; axis?: 'x' | 'y' }, sh: Shape, x: number, y: number, w: number, h: number) {
  const along = fill.axis === 'y';
  const u = along ? (y + 0.5) / h : (x + 0.5) / w;
  const [lo, hi] = sh.type === 'rectangle' ? (along ? [sh.y0, sh.y1] : [sh.x0, sh.x1]) : [0, 1];
  const t = Math.min(1, Math.max(0, (u - lo) / Math.max(hi - lo, 1e-9)));
  return fill.from + (fill.to - fill.from) * t;
}

type VortexFill = { amp: number; core: number; list: [number, number, number][]; part?: 'cos' | 'sin'; box?: boolean };

/**
 * The phase of vortex (cx, cy, n)'s nearby images at (x, y): periodic ones, so it wraps smoothly (for net charge 0),
 * or with box mirror images across the edges (charge flipped per mirror). `self`: the vortex itself too.
 */
function vortexImages(fill: VortexFill, cx: number, cy: number, n: number, x: number, y: number, w: number, h: number, self: boolean) {
  let th = 0;
  for (let iy = -2; iy <= 2; iy++) for (let ix = -2; ix <= 2; ix++) {
    for (let m = 0; m < (fill.box ? 4 : 1); m++) {
      const sx = m & 1 ? -1 : 1, sy = m & 2 ? -1 : 1;
      if (!self && ix === 0 && iy === 0 && sx === 1 && sy === 1) continue;
      const px = fill.box ? 2 * ix + sx * cx : cx + ix, py = fill.box ? 2 * iy + sy * cy : cy + iy;
      th += n * sx * sy * Math.atan2(y + 0.5 - py * h, x + 0.5 - px * w);
    }
  }
  return th;
}

// the whole field, worked out once per fill and size (each cell had summed every vortex's 100 images, for each
// part: Dan's 24-vortex quantum turbulence took 40 s to load)
// (keyed by the fill's values: each reagent's fill is its own copy, the real and imaginary parts alike)
const vortexFields = new Map<string, { re: Float32Array; im: Float32Array }>(), vortexKeys = new WeakMap<object, string>();
const VORTEX_STEP = 8;

function vortexValue(fill: VortexFill, x: number, y: number, w: number, h: number) {
  let key = vortexKeys.get(fill);
  if (key === undefined || !key.endsWith(`,${w},${h}]`)) vortexKeys.set(fill, (key = JSON.stringify([fill.amp, fill.core, fill.list, !!fill.box, w, h])));
  let f = vortexFields.get(key);
  if (!f) {
    if (vortexFields.size > 3) vortexFields.clear();
    vortexFields.set(key, (f = vortexField(fill, w, h)));
  }
  const i = y * w + x;
  return fill.part === 'sin' ? f.im[i] : f.re[i];
}

function vortexField(fill: VortexFill, w: number, h: number) {
  const re = new Float32Array(w * h).fill(fill.amp), im = new Float32Array(w * h);
  // a vortex's images all lie outside the field, so their part of the phase is smooth across it: taken on a coarse
  // grid (as a unit complex number, since the angle itself jumps by 2π across each image's cut) and interpolated;
  // only the vortex itself is summed at every cell
  const gw = Math.ceil(w / VORTEX_STEP) + 1, gh = Math.ceil(h / VORTEX_STEP) + 1;
  const gr = new Float32Array(gw * gh), gi = new Float32Array(gw * gh);
  for (const [cx, cy, n] of fill.list) {
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      const th = vortexImages(fill, cx, cy, n, gx * VORTEX_STEP - 0.5, gy * VORTEX_STEP - 0.5, w, h, false);
      gr[gy * gw + gx] = Math.cos(th); gi[gy * gw + gx] = Math.sin(th);
    }
    for (let y = 0; y < h; y++) {
      const fy = (y + 0.5) / VORTEX_STEP, y0 = Math.min(gh - 2, Math.floor(fy)), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = (x + 0.5) / VORTEX_STEP, x0 = Math.min(gw - 2, Math.floor(fx)), tx = fx - x0;
        const k = y0 * gw + x0, a00 = (1 - tx) * (1 - ty), a10 = tx * (1 - ty), a01 = (1 - tx) * ty, a11 = tx * ty;
        let ar = gr[k] * a00 + gr[k + 1] * a10 + gr[k + gw] * a01 + gr[k + gw + 1] * a11;
        let ai = gi[k] * a00 + gi[k + 1] * a10 + gi[k + gw] * a01 + gi[k + gw + 1] * a11;
        const len = Math.hypot(ar, ai) || 1;
        ar /= len; ai /= len;
        const dx = x + 0.5 - cx * w, dy = y + 0.5 - cy * h;
        const th = n * Math.atan2(dy, dx), m = Math.tanh(Math.hypot(dx, dy) / fill.core);
        const sr = Math.cos(th), si = Math.sin(th);
        const zr = m * (ar * sr - ai * si), zi = m * (ar * si + ai * sr);
        const i = y * w + x, r0 = re[i], i0 = im[i];
        re[i] = r0 * zr - i0 * zi; im[i] = r0 * zi + i0 * zr;
      }
    }
  }
  return { re, im };
}

/** Copy cells between layouts, matching reagents/params by name; missing ones get `fallback`. */
export function remapCells(src: Float32Array, srcNames: string[], srcStride: number, dstNames: string[], dstStride: number, cells: number, fallback: (name: string) => number) {
  const dst = new Float32Array(cells * dstStride * 4);
  const map = dstNames.map((n) => srcNames.indexOf(n));
  const fb = dstNames.map(fallback);
  for (let i = 0; i < cells; i++) {
    for (let k = 0; k < dstNames.length; k++) {
      dst[i * dstStride * 4 + k] = map[k] >= 0 ? src[i * srcStride * 4 + map[k]] : fb[k];
    }
  }
  return dst;
}

/** Slider range guess for a parameter value with no declared range. */
export function guessRange(v: number): [number, number] {
  if (v === 0) return [-0.05, 0.05];
  return v > 0 ? [0, v * 2] : [v * 2, 0];
}

// --- built-in rules

const GS_PRESET_F = 0.0367;
const GS_PRESET_K = 0.0649;

export const GRAY_SCOTT: RuleDef = {
  name: 'Gray-Scott',
  description: 'Classic two-reagent Gray-Scott. a is the substrate, b the activator. D scales both diffusion rates per cell.',
  reagents: ['a', 'b'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.5 },
    { name: 'D_a', value: 0.3, min: 0, max: 0.37 },
    { name: 'D_b', value: 0.15, min: 0, max: 0.37 },
    { name: 'F', value: GS_PRESET_F, min: 0, max: 0.1 },
    { name: 'k', value: GS_PRESET_K, min: 0.03, max: 0.075 },
    { name: 'D', value: 1, min: 0.05, max: 1.2 },
  ],
  paramHints: {
    D: 'Scales both diffusion rates here: paint lower to slow spreading in a region',
  },
  paintable: ['F', 'k', 'D'],
  formula: `delta_a = D * D_a * laplacian_a - a*b*b + F*(1.0 - a);
delta_b = D * D_b * laplacian_b + a*b*b - (F + k)*b;`,
  rest: [1, 0],
  seed: [0.5, 0.25],
  seedNoise: [0, 0.25],
  initial: [
    { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 12, minSize: 3, maxSize: 8, seed: 1 } },
    { chem: 'b', op: 'overwrite', fill: { type: 'white_noise', low: 0.25, high: 0.35 }, shape: { type: 'spots', count: 12, minSize: 3, maxSize: 8, seed: 1 } },
  ],
  view: { reagent: 'b', low: 0, high: 0.4, customGamma: 1 }, // (exponent 1: Dan's pick, the spots far clearer)
};

/** Dan Wills' Gray-Scott with History and Wave, "moreLifelike" parameters, from Ready. */
export const GS_HISTORY_WAVE: RuleDef = {
  name: 'GS History+Wave',
  description:
    'Gray-Scott in a, b, with a diffusing summed history in c and a damped wave equation in d (displacement) and e (velocity). ' +
    'c and d feed back into F, k, the diffusion rates and the reagents. Moving features leave trails (c) and wakes (d). ' +
    'Parameters from Dan Wills\' "moreLifelike" Ready pattern.',
  reagents: ['a', 'b', 'c', 'd', 'e'],
  params: [
    ['timestep', 1], ['D_a', 0.164], ['D_b', 0.082], ['k', 0.063], ['F', 0.054], ['a_pow', 1], ['b_pow', 2],
    ['a_to_c', 0], ['b_to_c', 0.005], ['c_damp', 0.0005], ['D_c', 0.01], ['c_pow', 1], ['c_pow_norm', 1],
    ['c_clamp_min', 0], ['c_clamp_max', 1], ['c_to_k', 0.001], ['c_to_F', -0.03], ['c_to_a', 0], ['c_to_b', 0],
    ['c_to_Da', 0], ['c_to_Db', 0], ['a_to_wave', 0], ['b_to_wave', 0.01], ['c_to_wave', 0],
    ['wave_diffusion', 7e-5], ['wave_damp', 0.9993], ['wave_power', 0.9997], ['wave_DC_value', 0.37],
    ['wave_clamp', 22], ['wave_to_F', 0.0033], ['wave_to_k', -0.009], ['wave_to_Da', 0.05], ['wave_to_Db', 0.03],
    ['wave_to_a', 0], ['wave_to_b', -0.0055], ['wave_to_c', 0],
  ].map(([name, value]) => {
    const v = value as number;
    const [min, max] = name === 'F' ? [0, 0.1] : name === 'k' ? [0.03, 0.075] : name === 'c_damp' ? [0, 0.01] : guessRange(v);
    return { name: name as string, value: v, min, max };
  }),
  paramHints: {
    a_pow: 'Power on a in the reaction a^a_pow·b^b_pow: higher makes the reaction need more a',
    b_pow: 'Power on b in the reaction a^a_pow·b^b_pow (classic Gray-Scott is 2)',
    a_to_c: 'How much a adds to the history trail c each step',
    b_to_c: 'How much b adds to the history trail c each step: higher lays down trails faster',
    c_damp: 'How fast the history trail c fades: higher forgets sooner',
    D_c: 'How fast the history trail c spreads out to neighbours',
    c_pow: 'Power that reshapes c each step: above 1 pushes faint trail down, below 1 lifts it',
    c_pow_norm: 'Scale c is measured against when its power is applied: the level left unchanged by c_pow',
    c_clamp_min: 'Lowest value the history trail c is allowed to reach',
    c_clamp_max: 'Highest value the history trail c is allowed to reach',
    c_to_k: 'How much the history trail c adds to the kill rate k',
    c_to_F: 'How much the history trail c adds to the feed rate F (negative: trails starve the feed)',
    c_to_a: 'How much the history trail c adds straight to a each step',
    c_to_b: 'How much the history trail c adds straight to b each step',
    c_to_Da: 'How much the history trail c adds to a\'s diffusion rate',
    c_to_Db: 'How much the history trail c adds to b\'s diffusion rate',
    a_to_wave: 'How hard a pushes on the wave d each step',
    b_to_wave: 'How hard b pushes on the wave d each step: higher makes stronger wakes',
    c_to_wave: 'How hard the history trail c pushes on the wave d each step',
    wave_diffusion: 'How fast the wave spreads: higher makes faster, wider ripples',
    wave_damp: 'Wave height kept each step: 1 keeps it all, lower makes wakes die out sooner',
    wave_power: 'Power applied to the wave height each step: below 1 lifts small ripples and squashes big ones',
    wave_DC_value: 'Resting level of the wave d: the wave feeds back only by how far d sits from this',
    wave_clamp: 'Largest height the wave may reach either side of its resting level',
    wave_to_F: 'How much the wave height adds to the feed rate F',
    wave_to_k: 'How much the wave height adds to the kill rate k',
    wave_to_Da: 'How much the wave height adds to a\'s diffusion rate',
    wave_to_Db: 'How much the wave height adds to b\'s diffusion rate',
    wave_to_a: 'How much the wave height adds straight to a each step',
    wave_to_b: 'How much the wave height adds straight to b each step',
    wave_to_c: 'How much the wave height adds to the history trail c each step',
  },
  paintable: ['F', 'k', 'c_damp'],
  formula: `delta_a = (D_a + c*c_to_Da + (d-wave_DC_value)*wave_to_Da) * laplacian_a - pow(a,(float4)a_pow)*pow(b,(float4)b_pow) + (F + c_to_F*c + (d-wave_DC_value)*wave_to_F)*(1.0f-a) + c*c_to_a + (d-wave_DC_value)*wave_to_a;
delta_b = (D_b  + c*c_to_Db + (d-wave_DC_value)*wave_to_Db) * laplacian_b + pow(a,(float4)a_pow)*pow(b,(float4)b_pow) - ((F + c_to_F*c + (d-wave_DC_value)*wave_to_F)+(k + c*c_to_k + (d-wave_DC_value)*wave_to_k))*b + c*c_to_b + (d-wave_DC_value)*wave_to_b;
delta_c = -c*c_damp + a*a_to_c + b*b_to_c + (d-wave_DC_value)*wave_to_c + D_c * laplacian_c;
c = clamp( pow( (float4)( fabs(c)/c_pow_norm ), (float4)c_pow )*c_pow_norm, c_clamp_min, c_clamp_max );
d = wave_DC_value + clamp( sign(d-wave_DC_value) * pow( (float4)( fabs(d-wave_DC_value) * wave_damp), (float4)wave_power ) + a * a_to_wave + b * b_to_wave + c * c_to_wave, -wave_clamp, wave_clamp);
delta_e = (laplacian_d) * wave_diffusion;
delta_d = e + delta_e;`,
  rest: [0.65, 0, 0, 0, 0],
  seed: [0.5, 0.25, null, null, null],
  seedNoise: [0, 0.25, 0, 0, 0],
  initial: [
    { chem: 'a', op: 'overwrite', fill: { type: 'white_noise', low: 0.6, high: 0.7001 }, shape: { type: 'everywhere' } },
    { chem: 'b', op: 'overwrite', fill: { type: 'white_noise', low: -0.2, high: 0.42 }, shape: { type: 'rectangle', x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 } },
  ],
  view: { reagent: 'c', low: 0, high: 1, tint: 'b', stepsPerFrame: 20 },
  size: { width: 256, height: 256 },
};

/**
 * History+Wave plus a bistable memory reagent m (Schlögl cubic, stable at 0 and
 * 1, threshold m_theta). m diffuses quickly but can't cross membranes between
 * different painted `cell` ids, so each compartment is a well-mixed memory
 * cell that is either on or off as a whole. Gliders write to it through b:
 * paint b_to_m > 0 for a "set" zone, < 0 for a "reset" zone. m is a pure
 * observer here — it doesn't feed back into a..e.
 */
export const GS_HW_MEMORY: RuleDef = {
  ...GS_HISTORY_WAVE,
  name: 'GS History+Wave+Memory',
  description:
    'GS History+Wave with a sixth reagent m: a bistable memory (stable at 0 and 1) that mixes within painted compartments ' +
    '(cell id) but cannot cross between them. Gliders passing through b_to_m > 0 set a compartment; b_to_m < 0 resets it. ' +
    'A memory cell holds its state indefinitely, and decays back if pushed only part-way.',
  reagents: ['a', 'b', 'c', 'd', 'e', 'm'],
  params: [
    ...GS_HISTORY_WAVE.params,
    { name: 'cell', value: 0, min: 0, max: 8 },
    { name: 'D_m', value: 0.3, min: 0, max: 0.37 },
    { name: 'm_gain', value: 0.01, min: 0, max: 0.05 },
    { name: 'm_theta', value: 0.45, min: 0, max: 1 },
    { name: 'b_to_m', value: 0, min: -0.1, max: 0.1 },
  ],
  paramHints: {
    a_pow: 'Power on a in the reaction a^a_pow·b^b_pow: higher makes the reaction need more a',
    b_pow: 'Power on b in the reaction a^a_pow·b^b_pow (classic Gray-Scott is 2)',
    a_to_c: 'How much a adds to the history trail c each step',
    b_to_c: 'How much b adds to the history trail c each step: higher lays down trails faster',
    c_damp: 'How fast the history trail c fades: higher forgets sooner',
    D_c: 'How fast the history trail c spreads out to neighbours',
    c_pow: 'Power that reshapes c each step: above 1 pushes faint trail down, below 1 lifts it',
    c_pow_norm: 'Scale c is measured against when its power is applied: the level left unchanged by c_pow',
    c_clamp_min: 'Lowest value the history trail c is allowed to reach',
    c_clamp_max: 'Highest value the history trail c is allowed to reach',
    c_to_k: 'How much the history trail c adds to the kill rate k',
    c_to_F: 'How much the history trail c adds to the feed rate F (negative: trails starve the feed)',
    c_to_a: 'How much the history trail c adds straight to a each step',
    c_to_b: 'How much the history trail c adds straight to b each step',
    c_to_Da: 'How much the history trail c adds to a\'s diffusion rate',
    c_to_Db: 'How much the history trail c adds to b\'s diffusion rate',
    a_to_wave: 'How hard a pushes on the wave d each step',
    b_to_wave: 'How hard b pushes on the wave d each step: higher makes stronger wakes',
    c_to_wave: 'How hard the history trail c pushes on the wave d each step',
    wave_diffusion: 'How fast the wave spreads: higher makes faster, wider ripples',
    wave_damp: 'Wave height kept each step: 1 keeps it all, lower makes wakes die out sooner',
    wave_power: 'Power applied to the wave height each step: below 1 lifts small ripples and squashes big ones',
    wave_DC_value: 'Resting level of the wave d: the wave feeds back only by how far d sits from this',
    wave_clamp: 'Largest height the wave may reach either side of its resting level',
    wave_to_F: 'How much the wave height adds to the feed rate F',
    wave_to_k: 'How much the wave height adds to the kill rate k',
    wave_to_Da: 'How much the wave height adds to a\'s diffusion rate',
    wave_to_Db: 'How much the wave height adds to b\'s diffusion rate',
    wave_to_a: 'How much the wave height adds straight to a each step',
    wave_to_b: 'How much the wave height adds straight to b each step',
    wave_to_c: 'How much the wave height adds to the history trail c each step',
    cell: 'Compartment id to paint: memory m mixes within one id but can\'t cross into another',
    D_m: 'How fast memory m mixes within its compartment',
    m_gain: 'How strongly memory m snaps to 0 or 1: higher settles a compartment faster',
    m_theta: 'Tipping point for memory m: pushed past it, a compartment flips on, short of it falls back off',
    b_to_m: 'Paint to make b write memory: above 0 sets a compartment on, below 0 resets it',
  },
  paintable: ['F', 'k', 'cell', 'b_to_m'],
  formula: GS_HISTORY_WAVE.formula + `
delta_m = D_m * laplacian_m + m_gain * m * (1.0 - m) * (m - m_theta) + b * b_to_m;
m = clamp(m, -1.0, 2.0);`,
  membrane: { param: 'cell', reagents: ['m'] },
  rest: [...GS_HISTORY_WAVE.rest, 0],
  seed: [...GS_HISTORY_WAVE.seed, null],
  seedNoise: [...GS_HISTORY_WAVE.seedNoise, 0],
  view: { reagent: 'b', low: 0, high: 0.5, tint: 'm', stepsPerFrame: 40 },
};

/**
 * Three-component FitzHugh–Nagumo (Purwins, Bode, Schenk et al.): an activator
 * u with a local inhibitor v and a long-range inhibitor w. Its localized spots
 * behave like particles: they can sit still, travel (slow v: large tau),
 * breathe (slow w: large theta), scatter, bind and annihilate. `rate` scales
 * the reactions so a spot is several cells wide on the lattice.
 * Status: parameters from memory of the paper; spots don't survive yet.
 */
export const FHN3: RuleDef = {
  name: 'Three-component FHN',
  description:
    'Three-component FitzHugh–Nagumo after Schenk, Or-Guil, Bode & Purwins (1997): activator u, local inhibitor v, long-range inhibitor w. ' +
    'Spots are dissipative solitons: still, travelling (raise tau), or breathing (raise theta), and they collide like particles.',
  reagents: ['u', 'v', 'w'],
  params: [
    { name: 'timestep', value: 0.02, min: 0, max: 0.05 },
    { name: 'D_u', value: 1, min: 0, max: 2 },
    { name: 'D_v', value: 0, min: 0, max: 10 },
    { name: 'D_w', value: 8.76, min: 0, max: 15 },
    { name: 'rate', value: 0.04, min: 0.005, max: 0.2 },
    { name: 'lambda', value: 2, min: 0, max: 4 },
    { name: 'kappa1', value: -6.92, min: -10, max: 0 },
    { name: 'kappa3', value: 1, min: 0, max: 4 },
    { name: 'kappa4', value: 8.5, min: 0, max: 15 },
    { name: 'tau', value: 1, min: 0.1, max: 100 },
    { name: 'theta', value: 0.5, min: 0.1, max: 20 },
  ],
  paintable: ['tau', 'theta', 'kappa1'],
  formula: `delta_u = D_u * laplacian_u + rate * (lambda*u - u*u*u - kappa3*v - kappa4*w + kappa1);
delta_v = (D_v * laplacian_v + rate * (u - v)) / tau;
delta_w = (D_w * laplacian_w + rate * (u - w)) / theta;`,
  rest: [-0.8, -0.8, -0.8],
  seed: [1, null, null],
  seedNoise: [0, 0, 0],
  initial: [
    { chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'spots', count: 10, minSize: 4, maxSize: 6, seed: 3 } },
  ],
  view: { reagent: 'u', low: -1, high: 1.2, tint: 'w', stepsPerFrame: 100 },
};

/**
 * Pennybacker & Newell's single-field phyllotaxis model (auxin transport):
 * a Swift–Hohenberg-type equation with quadratic gradient terms. Ported from
 * Ready's Pennybacker2013 kernel (there a hand-written OpenCL kernel).
 */
export const PHYLLOTAXIS: RuleDef = {
  name: 'Phyllotaxis (Pennybacker)',
  description:
    'Single-reagent phyllotaxis model of auxin transport after Pennybacker & Newell (2013): ' +
    'delta_a = mu a − (∇⁴a + 2∇²a + a) − β/3 (|∇a|² + 2a∇²a) − a³. Spots (hexagons), stripes or mixtures depending on mu and β.',
  reagents: ['a'],
  params: [
    { name: 'timestep', value: 0.002, min: 0, max: 0.003 },
    { name: 'dx', value: 0.55, min: 0.3, max: 1 },
    { name: 'mu', value: 0.001, min: -0.2, max: 0.5 },
    { name: 'beta', value: 3, min: 0, max: 6 },
  ],
  paramHints: {
    mu: 'Growth drive: above 0 patterns grow from noise, higher makes them stronger',
    beta: 'Strength of the quadratic terms: higher favours spots (hexagons) over stripes',
  },
  paintable: ['mu', 'beta'],
  formula: `delta_a = mu*a - (bilaplacian_a + 2.0*laplacian_a + a) - (beta/3.0)*(gradient_mag_squared_a + 2.0*a*laplacian_a) - a*a*a;`,
  rest: [0],
  seed: [1],
  seedNoise: [0],
  initial: [
    { chem: 'a', op: 'overwrite', fill: { type: 'white_noise', low: -0.1, high: 0.1 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'a', low: -0.6, high: 1.2, stepsPerFrame: 100 },
};

/**
 * Light-sensitive Belousov–Zhabotinsky (two-variable Oregonator, Field & Noyes;
 * Krug et al.). Under strong light (phi) the medium is sub-excitable: a broken
 * wave neither spreads nor dies but travels as a compact fragment, and
 * fragments collide deterministically — the basis of Adamatzky's
 * collision-based computing.
 */
export const OREGONATOR: RuleDef = {
  name: 'Sub-excitable BZ (Oregonator)',
  description:
    'Two-variable Oregonator with illumination phi: delta_u = (u − u² − (f v + phi_e)(u − q)/(u + q))/eps + D_u ∇²u, delta_v = u − v. ' +
    'Near phi ≈ 0.084 the medium is sub-excitable and broken waves travel as compact wave fragments. ' +
    'Size control (Sakurai, Mihaliuk & Showalter 2002): the light follows the excitation, phi_e = phi + K_h·h, where h tracks the ' +
    'field mean of u (or, with a smaller kernel_sigma, a local average) with lag tau_h, so a fragment that grows dims itself back.',
  reagents: ['u', 'v', 'h'],
  params: [
    { name: 'timestep', value: 0.001, min: 0, max: 0.004 },
    { name: 'dx', value: 0.25, min: 0.1, max: 0.5 },
    { name: 'eps', value: 0.022, min: 0.01, max: 0.05 },
    { name: 'f', value: 1.4, min: 0.5, max: 3 },
    { name: 'q', value: 0.002, min: 0.0005, max: 0.01 },
    { name: 'phi', value: 0.079, min: 0, max: 0.15 },
    { name: 'D_u', value: 1, min: 0, max: 2 },
    { name: 'K_h', value: 0, min: 0, max: 5 },
    { name: 'tau_h', value: 1, min: 0.05, max: 20 },
    { name: 'kernel_sigma', value: 10000, min: 1, max: 10000 },
  ],
  paramHints: {
    eps: 'How much faster u reacts than v: lower makes sharper, quicker excitation fronts',
    f: 'How strongly the recovery variable v inhibits u: higher makes waves harder to start',
    q: 'Small offset in the inhibition term that sets u\'s resting floor',
    phi: 'Light level: higher inhibits more; near 0.084 broken waves travel as compact fragments',
    D_u: 'How fast u spreads: higher makes faster, wider waves',
    K_h: 'How much the light follows the excitation: higher dims a growing fragment back to size',
    tau_h: 'How slowly the size feedback h follows u: higher means a longer lag',
    kernel_sigma: 'Width of the area h averages u over: large means the whole field, small means local',
  },
  paintable: ['phi'],
  // the light term is very stiff near u ≈ 0 (rate ~ (f v + phi) 2q/(u+q)²/eps, up to ~10⁴):
  // it is taken implicitly (linearised backward Euler), which divides the
  // explicit delta by 1 + timestep·A/(u + q)
  formula: `delta_u = ((u - u*u)/eps + D_u*laplacian_u - ((f*v + phi + K_h*h)/eps)*(u - q)/(u + q)) / (1.0 + timestep*((f*v + phi + K_h*h)/eps)/(u + q));
delta_v = u - v;
delta_h = (kernel_u - h)/tau_h;`,
  laplacian: 'spectral',
  size: { width: 256, height: 256 },
  rest: [0.0019, 0.0019, 0.0019],
  seed: [0.9, null, null],
  seedNoise: [0, 0, 0],
  initial: [
    // a broken wave: an excited strip with a refractory strip behind it, so it can only go right
    { chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 0.9 }, shape: { type: 'rectangle', x0: 0.46, y0: 0.4, x1: 0.48, y1: 0.6 } },
    { chem: 'v', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'rectangle', x0: 0.4, y0: 0.38, x1: 0.46, y1: 0.62 } },
  ],
  view: { reagent: 'u', low: 0, high: 0.8, tint: 'v', stepsPerFrame: 200 },
};

/**
 * Conservative relativistic fields: sine-Gordon (sg) and φ⁴ (phi4) potentials
 * in one rule, stepped symplectically (v first, then u with the new v), so
 * energy is kept and nothing grows or dies numerically. Kinks are domain walls
 * between vacua; breathers and oscillons are long-lived localized pulses.
 */
export const KLEIN_GORDON: RuleDef = {
  name: 'Klein–Gordon (sine-Gordon / φ⁴)',
  description:
    'u_tt = ∇²u − sg sin u − phi4 (u³ − u) − mass u − gamma u_t + nu ∇²u_t, with v = u_t. Reversible when gamma = nu = 0: ' +
    'kinks (walls between vacua), breathers and oscillons (pulsing lumps) that collide without friction.',
  reagents: ['u', 'v'],
  params: [
    { name: 'timestep', value: 0.05, min: 0, max: 0.15 },
    { name: 'dx', value: 0.25, min: 0.1, max: 1 },
    { name: 'sg', value: 1, min: 0, max: 2 },
    { name: 'phi4', value: 0, min: 0, max: 2 },
    { name: 'mass', value: 0, min: -1, max: 1 },
    { name: 'gamma', value: 0, min: 0, max: 0.1 },
    { name: 'nu', value: 0.02, min: 0, max: 0.2 },
  ],
  paramHints: {
    sg: 'Strength of the sine-Gordon pull towards multiples of 2π: higher makes stiffer, narrower kinks',
    phi4: 'Strength of the φ⁴ pull towards u = ±1: higher makes stiffer walls between them',
    mass: 'Pull of u back towards 0: positive makes a restoring force, negative pushes u away',
    gamma: 'Friction on motion: higher slows everything down; 0 loses no energy',
    nu: 'Damping of fine grid-scale ripples, barely touching smooth kinks and breathers',
  },
  paintable: ['gamma'],
  // nu: viscosity on v, which damps grid-scale ripples (~k²) and barely touches smooth kinks and breathers
  formula: `delta_v = laplacian_u - sg*sin(u) - phi4*(u*u*u - u) - mass*u - gamma*v + nu*laplacian_v;
delta_u = v + timestep*(laplacian_u - sg*sin(u) - phi4*(u*u*u - u) - mass*u - gamma*v + nu*laplacian_v);`,
  rest: [0, 0],
  seed: [6.2832, null],
  seedNoise: [0, 0],
  initial: [
    { chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 6.2832 }, shape: { type: 'spots', count: 6, minSize: 10, maxSize: 24, seed: 3 } },
  ],
  view: { reagent: 'u', low: -1, high: 7, tint: 'v', stepsPerFrame: 20 },
};

/**
 * Swift–Hohenberg with quadratic and cubic terms (localized spots and patches
 * for slightly negative r) and a slow inhibitor w that u switches on: −kappa·w.
 * When w lags enough (tau large), a resting spot is unstable and drifts off its
 * own inhibition (Krischer–Mikhailov drift bifurcation).
 */
export const SWIFT_HOHENBERG_FB: RuleDef = {
  name: 'Swift–Hohenberg + inhibitor',
  description:
    'delta_u = r u − (∇⁴u + 2∇²u + u) + b u² − u³ − kappa w, delta_w = (u − w)/tau + D_w ∇²w. ' +
    'Localized spots and patches for r slightly below 0; a slow inhibitor (kappa, tau) can set them moving.',
  reagents: ['u', 'w'],
  params: [
    { name: 'timestep', value: 0.002, min: 0, max: 0.004 },
    { name: 'dx', value: 0.55, min: 0.3, max: 1 },
    { name: 'r', value: -0.2, min: -1, max: 0.5 },
    { name: 'b', value: 1.6, min: 0, max: 3 },
    { name: 'kappa', value: 0, min: 0, max: 2 },
    { name: 'tau', value: 10, min: 0.1, max: 100 },
    { name: 'D_w', value: 0.5, min: 0, max: 5 },
  ],
  paramHints: {
    r: 'Growth drive: above 0 patterns fill the field, slightly below 0 they stay as separate spots',
    b: 'Strength of the quadratic term: higher favours spots and lets them persist at lower r',
    kappa: 'How hard the inhibitor w pushes u down: higher can set spots moving',
    tau: 'How slowly the inhibitor w follows u: higher lags more and makes spots drift',
    D_w: 'How fast the inhibitor w spreads',
  },
  paintable: ['r', 'kappa'],
  formula: `delta_u = r*u - (bilaplacian_u + 2.0*laplacian_u + u) + b*u*u - u*u*u - kappa*w;
delta_w = (u - w)/tau + D_w*laplacian_w;`,
  rest: [0, 0],
  seed: [1.2, null],
  seedNoise: [0, 0],
  initial: [
    { chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1.2 }, shape: { type: 'spots', count: 8, minSize: 4, maxSize: 8, seed: 5 } },
  ],
  view: { reagent: 'u', low: -0.5, high: 1.5, tint: 'w', stepsPerFrame: 100 },
};

// FHN3 is exported for lab experiments but not listed until its parameters
// are pinned down (spots don't survive on this lattice scaling yet).
// New rules go at the end: scenes refer to built-ins by index.
/**
 * Neural field (Amari / Wilson–Cowan) with spike-frequency adaptation: firing
 * rate u is driven through a Mexican-hat coupling (near excitation, wider
 * inhibition: a difference of Gaussians applied by FFT) and a sigmoid; a slow
 * adaptation a tires active regions out. With little adaptation, localized
 * bumps sit still; with more, they're pushed off their own tired wake and
 * travel, and colliding bumps scatter, merge or annihilate.
 */
export const NEURAL_FIELD: RuleDef = {
  name: 'Neural field (Amari + adaptation)',
  description:
    'delta_u = (−u + f(A·(w ⊗ u) − g·a + I))/tau, f(x) = 1/(1 + exp(−beta (x − theta))), delta_a = (u − a)/tau_a. ' +
    'w = G(kernel_sigma) − kernel_b·G(kernel_sigma2), unit-mass Gaussians: near excitation, wider inhibition.',
  reagents: ['u', 'a'],
  params: [
    { name: 'timestep', value: 0.1, min: 0, max: 0.5 },
    { name: 'dx', value: 0.2, min: 0.05, max: 1 },
    { name: 'A', value: 8, min: 0, max: 20 },
    { name: 'kernel_sigma', value: 1, min: 0.2, max: 5 },
    { name: 'kernel_b', value: 0.9, min: 0, max: 2 },
    { name: 'kernel_sigma2', value: 2, min: 0.2, max: 10 },
    { name: 'theta', value: 1, min: -2, max: 4 },
    { name: 'beta', value: 10, min: 1, max: 50 },
    { name: 'g', value: 0.5, min: 0, max: 5 },
    { name: 'tau', value: 1, min: 0.1, max: 5 },
    { name: 'tau_a', value: 10, min: 1, max: 100 },
    { name: 'I', value: 0, min: -2, max: 2 },
  ],
  paramHints: {
    A: 'Overall coupling strength: higher makes activity excite its neighbours more',
    kernel_sigma: 'Reach of the nearby excitation: higher makes bigger bumps',
    kernel_b: 'Strength of the wider inhibition relative to excitation: higher keeps bumps more apart',
    kernel_sigma2: 'Reach of the wider inhibition around each bump',
    theta: 'Firing threshold: higher needs more input before a region turns on',
    beta: 'Sharpness of the firing switch: higher makes on/off more abrupt',
    g: 'How strongly tiredness a suppresses firing: higher makes bumps move or die out',
    tau: 'Response time of the firing rate u: higher reacts more slowly',
    tau_a: 'How slowly tiredness a builds up and wears off',
    I: 'Steady outside input: positive helps regions fire, negative holds them back',
  },
  paintable: ['I', 'g'],
  formula: `delta_u = (-u + 1.0/(1.0 + exp(-beta*(A*kernel_u - g*a + I - theta))))/tau;
delta_a = (u - a)/tau_a;`,
  laplacian: 'spectral',
  size: { width: 256, height: 256 },
  rest: [0, 0],
  seed: [1, null],
  seedNoise: [0, 0],
  initial: [
    { chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'spots', count: 6, minSize: 6, maxSize: 10, seed: 3 } },
  ],
  view: { reagent: 'u', low: 0, high: 1, tint: 'a', stepsPerFrame: 8 },
};

/**
 * Saturable nonlinear Schrödinger equation (light in a saturable medium):
 * i ψ_t = −½∇²ψ − g·|ψ|²/(1 + s|ψ|²)·ψ + V·ψ, ψ = p + iq. Split-step: the dispersion
 * is applied exactly by FFT (wave_cos/wave_sin), then the nonlinearity as an
 * exact local phase rotation; both keep |ψ|, so any timestep is stable and
 * the total power is conserved (gamma, paintable, absorbs for sponge borders).
 * V, paintable, is a potential: wells guide and trap, barriers reflect.
 * Self-focusing balances dispersion in 2D solitons ("light bullets"); saturation
 * stops them collapsing. n shows the intensity |ψ|².
 */
export const SATURABLE_NLS: RuleDef = {
  name: 'Saturable Schrödinger (NLS)',
  description:
    'i ψ_t = −½∇²ψ − g·I/(1 + s·I)·ψ + V·ψ, I = |ψ|², ψ = p + iq, by exact split steps (FFT dispersion, local phase rotation). ' +
    'V is a paintable potential (a refractive-index landscape): low V guides and traps solitons, high V reflects them. ' +
    'Conservative: solitons collide elastically, merge, repel or swap power depending on their relative phase. gamma absorbs.',
  reagents: ['p', 'q', 'n'],
  params: [
    // keep (k²/2)·timestep < π for every grid mode (k² up to 2(π/dx)², on the diagonal): above 0.02 at dx 0.25
    // the finest ripples turn about π per step, feed off the field and slowly grow (split-step instability)
    { name: 'timestep', value: 0.018, min: 0, max: 0.5 },
    { name: 'dx', value: 0.25, min: 0.05, max: 1 },
    { name: 'g', value: 1, min: -2, max: 4 },
    { name: 's', value: 0.5, min: 0, max: 5 },
    { name: 'gamma', value: 0, min: 0, max: 1 },
    { name: 'V', value: 0, min: -2, max: 2 },
    // walls drawn with the Wall tool, as signed distance fields (cells, negative inside): reflecting
    // ones add wall_V across a 3-cell edge, absorbing ones add damping that fades in from 4 cells
    // outside to full 8 cells in; wall_grow moves every wall's edge out (or in) by that many cells
    { name: 'reflect_d', value: FAR, min: -FAR, max: FAR, distance: true },
    { name: 'absorb_d', value: FAR, min: -FAR, max: FAR, distance: true },
    { name: 'wall_grow', value: 0, min: -8, max: 8 },
    { name: 'wall_V', value: 30, min: 0, max: 60 },
    { name: 'wall_gamma', value: 0.3, min: 0, max: 2 },
    // traps (drawn with the Wall tool, "traps"): a shallow well (trap_V) with friction (trap_D, a diffusion
    // that bleeds off motion) and gain −trap_loss + trap_gain·I − trap_sat·I², balanced at a standard
    // soliton's power (~700): a soliton that comes in is slowed, parked and grown or shrunk to that power;
    // faint ripples die, so an empty trap stays empty
    { name: 'trap_d', value: FAR, min: -FAR, max: FAR, distance: true },
    { name: 'trap_V', value: 0.3, min: 0, max: 2 },
    { name: 'trap_D', value: 0.1, min: 0, max: 0.5 },
    { name: 'trap_loss', value: 0.02, min: 0, max: 0.5 },
    { name: 'trap_gain', value: 0.108, min: 0, max: 0.5 },
    { name: 'trap_sat', value: 0.013, min: 0, max: 0.1 },
  ],
  paramHints: {
    g: 'Strength of self-focusing: higher pulls light into tighter solitons, negative spreads it',
    s: 'Saturation: higher caps the self-focusing at lower intensity, giving wider, softer solitons',
    gamma: 'Absorption: paint above 0 to soak up light, as at sponge borders',
    V: 'Potential to paint: low guides and traps solitons, high reflects them',
    reflect_d: 'Distance field of drawn reflecting walls (drawn with the Wall tool, not set by hand)',
    absorb_d: 'Distance field of drawn absorbing walls (drawn with the Wall tool, not set by hand)',
    wall_grow: 'Moves every drawn wall\'s edge out (positive) or in (negative) by this many cells',
    wall_V: 'Height of reflecting walls: higher bounces stronger solitons',
    wall_gamma: 'How strongly absorbing walls soak up light',
    trap_d: 'Distance field of drawn traps (drawn with the Wall tool, not set by hand)',
    trap_V: 'Depth of the well inside traps: deeper holds solitons more firmly',
    trap_D: 'Friction inside traps: higher slows and parks incoming solitons faster',
    trap_loss: 'Steady loss inside traps that kills faint ripples, so an empty trap stays empty',
    trap_gain: 'Gain inside traps that grows with intensity, feeding a parked soliton',
    trap_sat: 'Cap on trap gain at high intensity: higher settles trapped solitons at lower power',
  },
  paintable: ['gamma', 'V', 'reflect_d', 'absorb_d', 'trap_d'],
  explore: ['gamma', 'V'],
  formula: `float P0 = wave_cos_p + wave_sin_q;
float Q0 = wave_cos_q - wave_sin_p;
// in a trap, friction: push back against the free step's change, −β·i·(ψ' − ψ), which damps like
// diffusion trap_D (β = 2·trap_D), cell by cell
float mt = 1.0 - smoothstep(-4.0, 4.0, trap_d - wall_grow);
float b = 2.0*trap_D*mt;
float P = P0 + b*(Q0 - q);
float Q = Q0 - b*(P0 - p);
float I = P*P + Q*Q;
float Vw = V - trap_V*mt + wall_V*(1.0 - smoothstep(-1.5, 1.5, reflect_d - wall_grow));
float gw = gamma + wall_gamma*smoothstep(-8.0, 8.0, wall_grow - absorb_d);
float ph = (g*I/(1.0 + s*I) - Vw)*timestep;
float damp = exp((mt*(trap_gain*I - trap_sat*I*I - trap_loss) - gw)*timestep);
float P2 = damp*(P*cos(ph) - Q*sin(ph));
float Q2 = damp*(P*sin(ph) + Q*cos(ph));
delta_p = (P2 - p)/timestep;
delta_q = (Q2 - q)/timestep;
delta_n = (P2*P2 + Q2*Q2 - n)/timestep;`,
  laplacian: 'spectral',
  size: { width: 256, height: 256 },
  rest: [0, 0, 0],
  seed: [1, null, null],
  seedNoise: [0, 0, 0],
  initial: [
    { chem: 'p', op: 'add', fill: { type: 'packet', amp: 2, sigma: 6 }, shape: { type: 'circle', cx: 0.35, cy: 0.5, r: 0.12 } },
    { chem: 'p', op: 'add', fill: { type: 'packet', amp: 2, sigma: 6 }, shape: { type: 'circle', cx: 0.65, cy: 0.5, r: 0.12 } },
  ],
  // outlines: painted walls and tracks (V, gamma) show over the wave
  view: { reagent: 'n', low: 0, high: 4, tint: 'p', stepsPerFrame: 12, mode: 'outlines' },
};

/**
 * Gray-Scott with exact spectral diffusion: each step diffuses a and b exactly
 * (heat1_/heat2_, by FFT) and then reacts. Stable at any zoom, so the same
 * chemistry plays out zoom times larger (zoom² wider diffusion), at one cost
 * per step whatever the zoom.
 */
export const GRAY_SCOTT_ZOOM: RuleDef = {
  name: 'Gray-Scott (zoom)',
  description: 'Gray-Scott with exact diffusion by FFT: zoom scales every feature up (diffusion × zoom²) and stays stable at any zoom, '
    + 'so the same patterns play out larger and smoother, at higher resolution. Each step diffuses exactly, then reacts. Bigger features '
    + 'take longer to form (roughly zoom² more steps to cross the field), so raise steps/frame. Seed with a wide brush. Grid at most 512².',
  reagents: ['a', 'b'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.5 },
    { name: 'heat_D1', value: 0.3, min: 0, max: 1 },
    { name: 'heat_D2', value: 0.15, min: 0, max: 1 },
    { name: 'zoom', value: 3, min: 0.5, max: 12 },
    { name: 'F', value: GS_PRESET_F, min: 0, max: 0.1 },
    { name: 'k', value: GS_PRESET_K, min: 0.03, max: 0.075 },
  ],
  paramHints: {
    heat_D1: 'Diffusion rate of a (before zoom scaling)',
    heat_D2: 'Diffusion rate of b (before zoom scaling)',
    zoom: 'Feature size: higher makes the same patterns larger and smoother, but slower to form',
  },
  paintable: ['F', 'k'],
  laplacian: 'spectral',
  formula: `float A = heat1_a; float B = heat2_b;
delta_a = (A - a)/timestep - A*B*B + F*(1.0 - A);
delta_b = (B - b)/timestep + A*B*B - (F + k)*B;`,
  rest: [1, 0],
  seed: [0.5, 0.25],
  seedNoise: [0, 0.25],
  initial: [
    { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 10, minSize: 12, maxSize: 26, seed: 1 } },
    { chem: 'b', op: 'overwrite', fill: { type: 'white_noise', low: 0.25, high: 0.35 }, shape: { type: 'spots', count: 10, minSize: 12, maxSize: 26, seed: 1 } },
  ],
  view: { reagent: 'b', low: 0, high: 0.4, stepsPerFrame: 20 },
  size: { width: 512, height: 512 },
};

/**
 * Dan's GrayScottHSVFleck shader as a rule: Gray-Scott plus a third chemical c,
 * made by b and decaying slowly, that lowers the feed, raises the kill and
 * speeds a's diffusion. The shader's wide Laplacian (a flat disc of radius 9,
 * weight 0.02 per cell, halved) is replaced by its smooth equivalent through
 * the FFT: lap_gain·(Gaussian blur − field), with the disc's total weight
 * (gain 2.42) and spread (σ² = ⟨x²⟩ = 19.4). Its dither isn't needed with float state, but its neighbour
 * smoothing and spike filter were also holding down one-cell runaways (flecks): D_micro does that job as a
 * small ordinary diffusion. And
 * its clamp to [0, 1] is kept: it's part of the dynamics (c would otherwise climb
 * to ~9 and a's diffusion with it, past stability).
 */
export const GS_FLECK: RuleDef = {
  name: 'Gray-Scott + c (fleck)',
  description: 'Dan\'s GrayScottHSVFleck: Gray-Scott with a third chemical c that b produces and that decays slowly; c lowers the feed, '
    + 'raises the kill and speeds a\'s diffusion, so where b has been the medium changes. A wide, smooth Laplacian: lap_size is '
    + 'its radius in cells (the shader\'s 9), and features scale with it; lap_gain is its strength. A long timestep. Shown in the HSV fleck palette: (a, b, c) as an RGB colour, re-expressed as '
    + '(value, saturation, hue); try the OKLCH fleck palette and the hue shape/offset sliders too. Seed with a wide brush (radius 10+): '
    + 'small seeds die at this scale (roughly: seed radius ≥ lap_size).'
    + ' Lively for F 0.009–0.019, k 0.046–0.056 (the shader\'s mouse range).',
  reagents: ['a', 'b', 'c'],
  params: [
    { name: 'timestep', value: 3, min: 0, max: 4 },
    { name: 'D_a', value: 0.08, min: 0, max: 0.2 },
    { name: 'D_b', value: 0.04, min: 0, max: 0.2 },
    { name: 'D_c', value: 0.03, min: 0, max: 0.2 },
    { name: 'F', value: 0.014, min: 0, max: 0.1 },
    { name: 'k', value: 0.051, min: 0.03, max: 0.075 },
    { name: 'c_to_F', value: -0.004, min: -0.02, max: 0.02 },
    { name: 'c_to_k', value: 0.002, min: -0.02, max: 0.02 },
    { name: 'c_to_Da', value: 0.03, min: -0.1, max: 0.1 },
    { name: 'c_to_Db', value: 0, min: -0.1, max: 0.1 },
    { name: 'c_damp', value: 0.0055, min: 0, max: 0.05 },
    { name: 'b_to_c', value: 0.05, min: 0, max: 0.2 },
    { name: 'lap_size', value: 8.82, min: 2, max: 40 },
    { name: 'lap_gain', value: 2.42, min: 0.5, max: 5 },
    // ordinary nearest-neighbour diffusion, small: the wide kernel alone damps one-cell features no more than
    // big ones, so single cells could run away to the clamp (the flecks); this damps them by k² instead
    { name: 'D_micro', value: 0.02, min: 0, max: 0.08 },
  ],
  paramHints: {
    D_c: 'How fast c spreads through the wide kernel',
    c_to_F: 'How much c changes the feed where it lies: negative lowers it',
    c_to_k: 'How much c changes the kill where it lies: positive raises it',
    c_to_Da: 'How much c speeds up a\'s spreading where it lies',
    c_to_Db: 'How much c speeds up b\'s spreading where it lies',
    c_damp: 'How fast c decays: higher forgets where b has been sooner',
    b_to_c: 'How fast b makes c: higher builds the trail of c quicker',
    lap_size: 'Radius of the wide smoothing kernel in cells: patterns scale with it',
    lap_gain: 'Strength of the wide kernel\'s diffusion: higher spreads all three faster',
    D_micro: 'Small ordinary diffusion on top that smooths away single-cell runaways (the flecks)',
  },
  paintable: ['F', 'k'],
  laplacian: 'spectral',
  formula: `float La = lap_gain*(kernel_a - a); float Lb = lap_gain*(kernel_b - b); float Lc = lap_gain*(kernel_c - c);
float Fc = F + c_to_F*c; float kc = k + c_to_k*c; float r = a*b*b;
float da = (D_a + c*c_to_Da)*La + D_micro*laplacian_a - r + Fc*(1.0 - a);
float db = (D_b + c*c_to_Db)*Lb + D_micro*laplacian_b + r - (Fc + kc)*b;
float dc = -c*c_damp + b*b_to_c + D_c*Lc + D_micro*laplacian_c;
// the shader's state lives in a colour buffer: every step is clamped to [0, 1]
delta_a = (clamp(a + da*timestep, 0.0, 1.0) - a)/timestep;
delta_b = (clamp(b + db*timestep, 0.0, 1.0) - b)/timestep;
delta_c = (clamp(c + dc*timestep, 0.0, 1.0) - c)/timestep;`,
  rest: [1, 0, 0],
  seed: [0.5, 0.25, 0],
  seedNoise: [0, 0.25, 0],
  initial: [
    // (the shader starts white, a = b = c = 1, but that collapses uniformly and takes
    // seeds with it; seeds sized for the wide Laplacian, 16–30 px, take off instead)
    { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 14, minSize: 16, maxSize: 30, seed: 3 } },
    { chem: 'b', op: 'overwrite', fill: { type: 'white_noise', low: 0.2, high: 0.4 }, shape: { type: 'spots', count: 14, minSize: 16, maxSize: 30, seed: 3 } },
  ],
  view: { reagent: 'b', low: 0, high: 0.4, stepsPerFrame: 2, palette: 5 },
  size: { width: 512, height: 512 },
};

/**
 * Dan's metaGrayScott (Ready, grayscott-djw/metaGrayScott*.vti) with its 24 raw
 * numbers re-expressed per meta field as four controls. Each field (dF, dk, dDa,
 * dDb) holds its parameter's offset directly: a moving average, over X_mem steps,
 * of the source b + X_diff·(1 − a − b), times X_gain, spread X_reach cells in
 * that time (D = reach²/mem). The raw rule maps exactly onto these (see
 * lab/meta.ts metaFromRaw); Dan's powF becomes F_forget (others are 1 in his tunes).
 */
export const META_GS: RuleDef = {
  name: 'Meta Gray-Scott (meta controls)',
  description: 'Dan\'s metaGrayScott: Gray-Scott whose F, k, D_a and D_b are offset by four extra fields (dF dk dDa dDb) that '
    + 'remember where b has been. Each field has four controls: gain (how far it moves its parameter per unit of source), '
    + 'mem (its memory in steps), reach (how far it spreads in that time, in cells) and diff (how much (1−a−b) adds to b as its source). '
    + 'Regional fields (reach 20–40) make halos and territories; local ones (reach ~1) leave imprints and trails. '
    + 'F_forget (Dan\'s powF − 1) makes the F field forget faster the lower it is (rate F_forget·ln(F_ref/|dF|) per step): '
    + 'after a die-off the extra feed drains fast and growth restarts, which is what gives the default its boom-and-bust cycles; '
    + 'at 0 it dies out instead. '
    + 'D_a + dDa above about 1.5 is beyond what the solver can step at timestep 0.2 and blows up.',
  reagents: ['a', 'b', 'dF', 'dk', 'dDa', 'dDb'],
  params: [
    { name: 'timestep', value: 0.2, min: 0, max: 0.4 },
    { name: 'D_a', value: 0.8, min: 0, max: 1.2 },
    { name: 'D_b', value: 0.4, min: 0, max: 0.8 },
    { name: 'F', value: 0.059, min: 0, max: 0.1 },
    { name: 'k', value: 0.065, min: 0.03, max: 0.075 },
    { name: 'F_gain', value: 12.48, min: -20, max: 30 },
    { name: 'F_mem', value: 200000, min: 1000, max: 400000 },
    { name: 'F_reach', value: 37.4, min: 0.3, max: 80 },
    { name: 'F_diff', value: 0.4, min: -2, max: 2 },
    { name: 'F_forget', value: 0.00005, min: 0, max: 0.0003 },
    { name: 'F_ref', value: 0.24, min: 0.01, max: 1 },
    { name: 'k_gain', value: -0.0715, min: -0.5, max: 0.5 },
    { name: 'k_mem', value: 6250, min: 1000, max: 400000 },
    { name: 'k_reach', value: 1.118, min: 0.3, max: 80 },
    { name: 'k_diff', value: -0.909, min: -2, max: 2 },
    { name: 'Da_gain', value: 5.46, min: -10, max: 15 },
    { name: 'Da_mem', value: 10000, min: 1000, max: 400000 },
    { name: 'Da_reach', value: 18.9, min: 0.3, max: 80 },
    { name: 'Da_diff', value: 1.286, min: -2, max: 2 },
    { name: 'Db_gain', value: 2.487, min: -10, max: 15 },
    { name: 'Db_mem', value: 86957, min: 1000, max: 400000 },
    { name: 'Db_reach', value: 0.659, min: 0.3, max: 80 },
    { name: 'Db_diff', value: 0.1818, min: -2, max: 2 },
  ],
  paramHints: {
    F_gain: 'How far the dF field moves feed per unit of b: negative pushes it the other way',
    F_mem: 'Memory of the dF field in steps: higher averages over longer and changes slower',
    F_reach: 'How many cells the dF field spreads over its memory: high makes halos, low trails',
    F_diff: 'How much empty space (1 - a - b) adds to b as the dF field\'s source',
    k_gain: 'How far the dk field moves kill per unit of b: negative pushes it the other way',
    k_mem: 'Memory of the dk field in steps: higher averages over longer and changes slower',
    k_reach: 'How many cells the dk field spreads over its memory: high makes halos, low trails',
    k_diff: 'How much empty space (1 - a - b) adds to b as the dk field\'s source',
    Da_gain: 'How far the dDa field moves a\'s diffusion per unit of b: negative pushes it the other way',
    Da_mem: 'Memory of the dDa field in steps: higher averages over longer and changes slower',
    Da_reach: 'How many cells the dDa field spreads over its memory: high makes halos, low trails',
    Da_diff: 'How much empty space (1 - a - b) adds to b as the dDa field\'s source',
    Db_gain: 'How far the dDb field moves b\'s diffusion per unit of b: negative pushes it the other way',
    Db_mem: 'Memory of the dDb field in steps: higher averages over longer and changes slower',
    Db_reach: 'How many cells the dDb field spreads over its memory: high makes halos, low trails',
    Db_diff: 'How much empty space (1 - a - b) adds to b as the dDb field\'s source',
    F_forget: 'Makes the extra feed drain faster the smaller it is, giving boom-and-bust; 0 lets it die out',
    F_ref: 'Size of dF at which the F_forget drain stops: smaller dF than this drains away',
  },
  paintable: ['F', 'k'],
  explore: ['F_gain', 'k_gain', 'Da_gain', 'Db_gain'],
  formula: `float d = 1.0 - a - b;
// per step: a moving average of gain·source over mem steps, diffusing reach²/mem per step (kept explicit-stable)
delta_dF = ((F_gain*(b + F_diff*d) - dF)/F_mem + min(F_reach*F_reach/F_mem, 0.2)*laplacian_dF
  + dF*(pow(max(abs(dF), 1e-12)/F_ref, F_forget) - 1.0))/timestep;
delta_dk = ((k_gain*(b + k_diff*d) - dk)/k_mem + min(k_reach*k_reach/k_mem, 0.2)*laplacian_dk)/timestep;
delta_dDa = ((Da_gain*(b + Da_diff*d) - dDa)/Da_mem + min(Da_reach*Da_reach/Da_mem, 0.2)*laplacian_dDa)/timestep;
delta_dDb = ((Db_gain*(b + Db_diff*d) - dDb)/Db_mem + min(Db_reach*Db_reach/Db_mem, 0.2)*laplacian_dDb)/timestep;
float Fx = F + dF;
delta_a = (D_a + dDa)*laplacian_a - a*b*b + Fx*(1.0 - a);
delta_b = (D_b + dDb)*laplacian_b + a*b*b - (Fx + k + dk)*b;`,
  rest: [1, 0, 0, 0, 0, 0],
  seed: [0.5, 0.25, null, null, null, null],
  seedNoise: [0, 0.25, 0, 0, 0, 0],
  initial: [
    // as Dan's generator: noise in b over a rectangle (his a = 1 − b there; here a is noise too)
    { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'a', op: 'overwrite', fill: { type: 'white_noise', low: 0, high: 1 }, shape: { type: 'rectangle', x0: 0.2, y0: 0.5, x1: 0.4, y1: 0.8 } },
    { chem: 'b', op: 'overwrite', fill: { type: 'white_noise', low: 0, high: 1 }, shape: { type: 'rectangle', x0: 0.2, y0: 0.5, x1: 0.4, y1: 0.8 } },
  ],
  view: { reagent: 'b', low: 0, high: 0.8, tint: 'dDa', stepsPerFrame: 333 },
  size: { width: 512, height: 512 },
};

const WEATHER_FIELDS = ['F', 'k', 'Da', 'Db'];
/** Defaults: the weather search's #53 (the F field turns turbulent by itself; b makes spots and short worms). */
const WEATHER_DEFAULTS: Record<string, number> = {"F": 0.05539, "k": 0.06528, "F_gain": 0.1487, "F_mem": 51940.0, "F_reach": 2.288, "F_diff": 0.2683, "F_to_F": 0.0, "k_to_F": -0.4404, "Da_to_F": 1.478, "Db_to_F": 0.2748, "k_gain": 0.009507, "k_mem": 82850.0, "k_reach": 1.404, "k_diff": 0.04701, "F_to_k": 2.742, "k_to_k": -2.046, "Da_to_k": 1.105, "Db_to_k": 0.0, "Da_gain": 1.003, "Da_mem": 5138.0, "Da_reach": 0.7529, "Da_diff": 1.414, "F_to_Da": 0.0, "k_to_Da": 0.7135, "Da_to_Da": -2.776, "Db_to_Da": 1.068, "Db_gain": 0.2967, "Db_mem": 2071.0, "Db_reach": 1.343, "Db_diff": 0.507, "F_to_Db": 1.398, "k_to_Db": -2.28, "Da_to_Db": 0.0, "Db_to_Db": -0.5631};

/**
 * Gray-Scott Weather: Meta Gray-Scott's four fields given dynamics of their own.
 * Fields are dimensionless (uX ~ b), each a moving average over X_mem steps of
 * b + X_diff·(1 − a − b) plus the saturated fields, Σ Y_to_X·tanh(uY), spread
 * X_reach cells; X_gain turns uX into its parameter's offset. With every
 * coupling 0 it is Meta Gray-Scott (with F_forget 0).
 */
export const WEATHER_GS: RuleDef = {
  name: 'Gray-Scott Weather',
  description: 'Gray-Scott over four fields that have weather of their own. As in Meta Gray-Scott, fields uF uk uDa uDb remember where b has been '
    + '(X_mem steps, spreading X_reach cells, fed by b + X_diff·(1−a−b)) and offset F, k, D_a, D_b by X_gain·uX. Here they also drive each other '
    + 'through Y_to_X couplings (field Y into field X, via tanh(uY), so they saturate): positive couplings excite, negative ones inhibit; X_to_X '
    + 'makes a field self-exciting (bistable when above 1). Fields with different memories or reaches that excite and inhibit each other '
    + 'can oscillate, travel or pattern by themselves, and the Gray-Scott layer rides on that weather. Every coupling 0 = Meta Gray-Scott.',
  reagents: ['a', 'b', 'uF', 'uk', 'uDa', 'uDb'],
  params: [
    { name: 'timestep', value: 0.2, min: 0, max: 0.4 },
    { name: 'D_a', value: 0.8, min: 0, max: 1.2 },
    { name: 'D_b', value: 0.4, min: 0, max: 0.8 },
    { name: 'F', value: WEATHER_DEFAULTS.F, min: 0, max: 0.1 },
    { name: 'k', value: WEATHER_DEFAULTS.k, min: 0.03, max: 0.075 },
    ...WEATHER_FIELDS.flatMap((X) => [
      { name: `${X}_gain`, value: WEATHER_DEFAULTS[`${X}_gain`] ?? 0, min: X === 'k' ? -0.3 : -3, max: X === 'k' ? 0.3 : 3 },
      { name: `${X}_mem`, value: WEATHER_DEFAULTS[`${X}_mem`] ?? 20000, min: 1000, max: 300000 },
      { name: `${X}_reach`, value: WEATHER_DEFAULTS[`${X}_reach`] ?? 5, min: 0.3, max: 60 },
      { name: `${X}_diff`, value: WEATHER_DEFAULTS[`${X}_diff`] ?? 0, min: -2, max: 2 },
    ]),
    ...WEATHER_FIELDS.flatMap((X) => WEATHER_FIELDS.map((Y) => ({ name: `${Y}_to_${X}`, value: WEATHER_DEFAULTS[`${Y}_to_${X}`] ?? 0, min: -4, max: 4 }))),
  ],
  paramHints: {
    F_gain: 'How far the uF field shifts feed: negative pushes it the other way',
    F_mem: 'Memory of the uF field in steps: higher changes slower',
    F_reach: 'How many cells the uF field spreads over its memory',
    F_diff: 'How much empty space (1 - a - b) adds to b as the uF field\'s source',
    k_gain: 'How far the uk field shifts kill: negative pushes it the other way',
    k_mem: 'Memory of the uk field in steps: higher changes slower',
    k_reach: 'How many cells the uk field spreads over its memory',
    k_diff: 'How much empty space (1 - a - b) adds to b as the uk field\'s source',
    Da_gain: 'How far the uDa field shifts a\'s diffusion: negative pushes it the other way',
    Da_mem: 'Memory of the uDa field in steps: higher changes slower',
    Da_reach: 'How many cells the uDa field spreads over its memory',
    Da_diff: 'How much empty space (1 - a - b) adds to b as the uDa field\'s source',
    Db_gain: 'How far the uDb field shifts b\'s diffusion: negative pushes it the other way',
    Db_mem: 'Memory of the uDb field in steps: higher changes slower',
    Db_reach: 'How many cells the uDb field spreads over its memory',
    Db_diff: 'How much empty space (1 - a - b) adds to b as the uDb field\'s source',
    F_to_F: 'How much the uF field excites itself: above 1 it can flip and hold on or off; negative calms it',
    k_to_F: 'How much the uk field drives the uF field: positive excites, negative inhibits',
    Da_to_F: 'How much the uDa field drives the uF field: positive excites, negative inhibits',
    Db_to_F: 'How much the uDb field drives the uF field: positive excites, negative inhibits',
    F_to_k: 'How much the uF field drives the uk field: positive excites, negative inhibits',
    k_to_k: 'How much the uk field excites itself: above 1 it can flip and hold on or off; negative calms it',
    Da_to_k: 'How much the uDa field drives the uk field: positive excites, negative inhibits',
    Db_to_k: 'How much the uDb field drives the uk field: positive excites, negative inhibits',
    F_to_Da: 'How much the uF field drives the uDa field: positive excites, negative inhibits',
    k_to_Da: 'How much the uk field drives the uDa field: positive excites, negative inhibits',
    Da_to_Da: 'How much the uDa field excites itself: above 1 it can flip and hold on or off; negative calms it',
    Db_to_Da: 'How much the uDb field drives the uDa field: positive excites, negative inhibits',
    F_to_Db: 'How much the uF field drives the uDb field: positive excites, negative inhibits',
    k_to_Db: 'How much the uk field drives the uDb field: positive excites, negative inhibits',
    Da_to_Db: 'How much the uDa field drives the uDb field: positive excites, negative inhibits',
    Db_to_Db: 'How much the uDb field excites itself: above 1 it can flip and hold on or off; negative calms it',
  },
  paintable: ['F', 'k'],
  explore: WEATHER_FIELDS.flatMap((X) => WEATHER_FIELDS.map((Y) => `${Y}_to_${X}`)),
  formula: `float d = 1.0 - a - b;
float tF = tanh(uF); float tk = tanh(uk); float tDa = tanh(uDa); float tDb = tanh(uDb);
${WEATHER_FIELDS.map((X) => `delta_u${X} = ((b + ${X}_diff*d + ${WEATHER_FIELDS.map((Y) => `${Y}_to_${X}*t${Y}`).join(' + ')} - u${X})/${X}_mem
  + min(${X}_reach*${X}_reach/${X}_mem, 0.2)*laplacian_u${X})/timestep;`).join('\n')}
float Fx = F + F_gain*uF;
delta_a = (D_a + Da_gain*uDa)*laplacian_a - a*b*b + Fx*(1.0 - a);
delta_b = (D_b + Db_gain*uDb)*laplacian_b + a*b*b - (Fx + k + k_gain*uk)*b;`,
  rest: [1, 0, 0, 0, 0, 0],
  seed: [0.5, 0.25, null, null, null, null],
  seedNoise: [0, 0.25, 0, 0, 0, 0],
  initial: META_GS.initial,
  view: { reagent: 'b', low: 0, high: 0.8, tint: 'uF', stepsPerFrame: 333 },
  size: { width: 256, height: 256 },
};

/**
 * Gray-Scott Lineages: each b molecule carries its own feed and kill, inherited
 * by the b it makes (a + 2b → 3b) and lost when it decays. Tracked as trait mass
 * q = b·P, which diffuses with b, is made with new b at the parents' trait and
 * decays with b (the conservative form: stable at sharp trait edges). t is the
 * tagged b, the b made by reproduction; untagged b (brush seeds, the opening
 * spots) carry the painted F, k, so painting chooses which lineage a new spot
 * founds; seed_bank mixes that much of the painted traits into all new b (0:
 * pure inheritance). trait_eps only stands in for b's traits where there is no
 * b (the feed there). P_F, P_k show the traits.
 */
export const LINEAGE_FORMULA = `float wild = max(b - t, 0.0);
// the traits feed and kill act with; trait_eps fills in the painted values where there is no b
float ib = 1.0/(b + trait_eps);
float PF = (q_F + (wild + trait_eps)*F)*ib;
float Pk = (q_k + (wild + trait_eps)*k)*ib;
// the traits new b inherits: its parents' (tagged q/b, untagged b the paint), plus seed_bank of the paint
float bank = seed_bank + 1e-9;
float ih = 1.0/(b + bank);
float HF = (q_F + (wild + bank)*F)*ih;
float Hk = (q_k + (wild + bank)*k)*ih;
float made = a*b*b;
float kill = PF + Pk;
delta_t = D_b*laplacian_t + made - kill*t;
delta_q_F = D_b*laplacian_q_F + made*HF - kill*q_F;
delta_q_k = D_b*laplacian_q_k + made*Hk - kill*q_k;
delta_P_F = (PF - P_F)/timestep;
delta_P_k = (Pk - P_k)/timestep;
delta_a = D_a*laplacian_a - made + PF*(1.0 - a);
delta_b = D_b*laplacian_b + made - kill*b;`;

export const GS_LINEAGES: RuleDef = {
  name: 'Gray-Scott Lineages',
  description: 'Gray-Scott where the feed and kill belong to the spots: every b molecule carries a trait (shown in P_F, P_k) that the b it '
    + 'makes inherits, so spots keep their own F and k as they move, and pass them on when they split. Traits travel as trait mass '
    + '(q_F, q_k) that diffuses with b and is made and lost along with it; t is the b made by reproduction. Brush seeds and the opening '
    + 'spots carry the painted F and k, so painting chooses which lineage a new spot founds; spots then carry it into other regions. '
    + 'seed_bank (0 = pure inheritance) mixes that much of the local paint into every new b. '
    + 'Paint two areas with different F/k and watch the lineages compete (tint by P_F).',
  reagents: ['a', 'b', 't', 'q_F', 'q_k', 'P_F', 'P_k'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.5 },
    { name: 'D_a', value: 0.3, min: 0, max: 0.37 },
    { name: 'D_b', value: 0.15, min: 0, max: 0.37 },
    { name: 'F', value: GS_PRESET_F, min: 0, max: 0.1 },
    { name: 'k', value: GS_PRESET_K, min: 0.03, max: 0.075 },
    { name: 'trait_eps', value: 0.001, min: 0.0001, max: 0.05 },
    { name: 'seed_bank', value: 0, min: 0, max: 0.05 },
  ],
  paramHints: {
    F: 'Feed carried by brush seeds and the opening spots, so new lineages founded here take it on',
    k: 'Kill carried by brush seeds and the opening spots, so new lineages founded here take it on',
    trait_eps: 'Small stand-in amount of b so feed and kill fall back to the painted values where there is no b',
    seed_bank: 'How much of the painted feed and kill mixes into every new b: 0 is pure inheritance',
  },
  paintable: ['F', 'k'],
  formula: LINEAGE_FORMULA,
  rest: [1, 0, 0, 0, 0, GS_PRESET_F, GS_PRESET_K],
  seed: [0.5, 0.25, null, null, null, null, null],
  seedNoise: [0, 0.25, 0, 0, 0, 0, 0],
  initial: GRAY_SCOTT.initial,
  view: { reagent: 'b', low: 0, high: 0.4, tint: 'P_F' },
};

/**
 * Founder traits for Gray-Scott Selection: a 4×4 grid spanning the band of F/k
 * where spots keep dying and being reborn (lab/turnover.ts: below it they die,
 * above it they settle into calm crowds or stripes). Across: along the band (F
 * 0.013–0.021, k following it); down: across the band (k +0…0.003). Every blend
 * of them stays inside the band.
 */
export function selectionTrait(ix: number, iy: number): [number, number] {
  const F = 0.013 + (0.008 * ix) / 3;
  return [F, 0.0485 + (F - 0.013) + 0.001 * iy];
}

/** The founders as tagged b and trait mass q = b·P in the initial spots (b = 0.3 there), 0 elsewhere. */
const SELECTION_SPOTS = { type: 'spots' as const, count: 48, minSize: 3, maxSize: 8, seed: 2 };
const SELECTION_FOUNDERS: Overlay[] = [
  { chem: 't', op: 'overwrite', fill: { type: 'constant', value: 0.3 }, shape: SELECTION_SPOTS },
  { chem: 'q_F', op: 'overwrite', fill: { type: 'constant', value: 0.3 }, shape: SELECTION_SPOTS },
  { chem: 'q_k', op: 'overwrite', fill: { type: 'constant', value: 0.3 }, shape: SELECTION_SPOTS },
  ...[0, 1, 2, 3].flatMap((ix) => [0, 1, 2, 3].flatMap((iy): Overlay[] => {
    const shape = { type: 'rectangle' as const, x0: ix / 4, y0: iy / 4, x1: (ix + 1) / 4, y1: (iy + 1) / 4 };
    return [
      { chem: 'q_F', op: 'multiply', fill: { type: 'constant', value: selectionTrait(ix, iy)[0] }, shape },
      { chem: 'q_k', op: 'multiply', fill: { type: 'constant', value: selectionTrait(ix, iy)[1] }, shape },
    ];
  })),
];

/**
 * Gray-Scott Selection: Gray-Scott with lineages in a regime with turnover
 * (Pearson ε: spots keep dying and being reborn), started from a grid of
 * founder lineages (tagged b with their trait mass in the opening spots), with
 * Gray-Scott Lineages' formula. No mutation and no randomness.
 */
export const GS_SELECTION: RuleDef = {
  name: 'Gray-Scott Selection',
  description: 'Spots that carry their own feed and kill, in a regime where they keep dying and being reborn (Pearson ε), started from a '
    + '4×4 grid of founder lineages spanning the band where that churn happens (feed and kill rise together across, kill rises down; every '
    + 'blend of them stays in the band). The tint (P_F) is each spot\'s own feed. b carries its trait as a '
    + 'trait mass (q_F, q_k) that diffuses and is made and lost along with b, so every new spot inherits the traits of the spots that made it; '
    + 'lineages that replicate and survive better take over the others\' squares, and where lineages merge their traits blend into hybrids. '
    + 'Nothing random: variation comes only from the founders, the blending and the chaos of the turnover. Seeding with the brush founds '
    + 'a lineage with the painted F and k.',
  reagents: ['a', 'b', 't', 'q_F', 'q_k', 'P_F', 'P_k'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.5 },
    { name: 'D_a', value: 0.3, min: 0, max: 0.37 },
    { name: 'D_b', value: 0.15, min: 0, max: 0.37 },
    { name: 'F', value: 0.017, min: 0, max: 0.1 },
    { name: 'k', value: 0.0535, min: 0.03, max: 0.075 },
    { name: 'trait_eps', value: 0.001, min: 0.0001, max: 0.05 },
    { name: 'seed_bank', value: 0, min: 0, max: 0.05 },
  ],
  paramHints: {
    F: 'Feed carried by brush seeds and the opening spots, so new lineages founded here take it on',
    k: 'Kill carried by brush seeds and the opening spots, so new lineages founded here take it on',
    trait_eps: 'Small stand-in amount of b so feed and kill fall back to the painted values where there is no b',
    seed_bank: 'How much of the painted feed and kill mixes into every new b: 0 is pure inheritance',
  },
  paintable: ['F', 'k'],
  formula: LINEAGE_FORMULA,
  rest: [1, 0, 0, 0, 0, 0.017, 0.0535],
  // a seeded spot founds a lineage with the painted traits
  seed: [0.5, 0.25, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: SELECTION_SPOTS },
    { chem: 'b', op: 'overwrite', fill: { type: 'constant', value: 0.3 }, shape: SELECTION_SPOTS },
    ...SELECTION_FOUNDERS,
  ],
  view: { reagent: 'b', low: 0, high: 0.5, tint: 'P_F' },
};

/** Gray-Scott Species' founders: spots, worms, maze, curly (the heredity scene's four behaviours). */
export const SPECIES_TRAITS: [number, number][] = [[0.0367, 0.0649], [0.058, 0.065], [0.029, 0.057], [0.018, 0.051]];

/**
 * Gray-Scott Species: particulate rather than blending inheritance. Each species
 * is its own molecule b1..b4 with its own feed and kill (F1, k1, ...), and
 * a + b_i + b_j makes a copy of one parent, so a species is never diluted: it
 * can only gain or lose ground. cross scales reactions between different species
 * (0, the default: only same-species pairs reproduce; 1: as plain Gray-Scott,
 * where the species with the lowest F + k takes every mixed cell). a's feed is
 * the local b-weighted mean of the species' F, or the painted F where there is
 * no b. b (total) and P_F (mean feed) are for display.
 */
export const GS_SPECIES: RuleDef = {
  name: 'Gray-Scott Species',
  description: 'Gray-Scott with four species of b instead of one, each with its own feed and kill (F1, k1 … F4, k4; by default spots, '
    + 'worms, maze and curly). New b is always a copy of a parent, so species never blend: unlike Lineages, where overlapping traits '
    + 'average out, each species keeps its own F and k and its own pattern, and can only win or lose ground. cross sets how readily '
    + 'two different species reproduce together: 0 (default) = only with their own kind, so species hold territories; 1 = as plain '
    + 'Gray-Scott, where the species with the lowest death rate (F + k) takes over every mixed cell and soon the whole field. '
    + 'The paintable F is only the feed where there is no b. The brush seeds species 1. View b (total) tinted by P_F (local mean feed), '
    + 'or view b1…b4 one at a time.',
  reagents: ['a', 'b1', 'b2', 'b3', 'b4', 'b', 'P_F'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.5 },
    { name: 'D_a', value: 0.3, min: 0, max: 0.37 },
    { name: 'D_b', value: 0.15, min: 0, max: 0.37 },
    { name: 'F', value: 0.03, min: 0, max: 0.1 },
    ...SPECIES_TRAITS.flatMap(([F, k], i) => [
      { name: `F${i + 1}`, value: F, min: 0, max: 0.1 },
      { name: `k${i + 1}`, value: k, min: 0.03, max: 0.075 },
    ]),
    { name: 'cross', value: 0, min: 0, max: 1 },
    { name: 'eps', value: 0.001, min: 0.0001, max: 0.05 },
  ],
  paramHints: {
    F: 'Feed for a where there is no b (where there is b, the species\' own feeds take over)',
    F1: 'Feed of species 1 (by default spots): its b\'s death includes it, and a is fed at it where species 1 is',
    k1: 'Kill of species 1 (by default spots): higher makes species 1 die faster',
    F2: 'Feed of species 2 (by default worms): its b\'s death includes it, and a is fed at it where species 2 is',
    k2: 'Kill of species 2 (by default worms): higher makes species 2 die faster',
    F3: 'Feed of species 3 (by default maze): its b\'s death includes it, and a is fed at it where species 3 is',
    k3: 'Kill of species 3 (by default maze): higher makes species 3 die faster',
    F4: 'Feed of species 4 (by default curly): its b\'s death includes it, and a is fed at it where species 4 is',
    k4: 'Kill of species 4 (by default curly): higher makes species 4 die faster',
    cross: 'How readily two different species reproduce together: 0 only with their own kind, 1 as plain Gray-Scott',
    eps: 'Small stand-in amount of b so a\'s feed falls back to the painted F where there is no b',
  },
  paintable: ['F'],
  explore: ['cross', 'F1', 'F2', 'F3', 'F4'],
  formula: `float bt = b1 + b2 + b3 + b4;
float Fx = (F1*b1 + F2*b2 + F3*b3 + F4*b4 + eps*F)/(bt + eps);
delta_b1 = D_b*laplacian_b1 + a*b1*(b1 + cross*(bt - b1)) - (F1 + k1)*b1;
delta_b2 = D_b*laplacian_b2 + a*b2*(b2 + cross*(bt - b2)) - (F2 + k2)*b2;
delta_b3 = D_b*laplacian_b3 + a*b3*(b3 + cross*(bt - b3)) - (F3 + k3)*b3;
delta_b4 = D_b*laplacian_b4 + a*b4*(b4 + cross*(bt - b4)) - (F4 + k4)*b4;
float made = a*(b1*b1 + b2*b2 + b3*b3 + b4*b4 + cross*(bt*bt - b1*b1 - b2*b2 - b3*b3 - b4*b4));
delta_a = D_a*laplacian_a - made + Fx*(1.0 - a);
delta_b = (bt - b)/timestep;
delta_P_F = (Fx - P_F)/timestep;`,
  rest: [1, 0, 0, 0, 0, 0, 0.03],
  seed: [0.5, 0.25, null, null, null, null, null],
  seedNoise: [0, 0.25, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    ...[1, 2, 3, 4].flatMap((i): Overlay[] => [
      { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 4, minSize: 3, maxSize: 6, seed: 10 + i } },
      { chem: `b${i}`, op: 'overwrite', fill: { type: 'constant', value: 0.3 }, shape: { type: 'spots', count: 4, minSize: 3, maxSize: 6, seed: 10 + i } },
    ]),
  ],
  view: { reagent: 'b', low: 0, high: 0.5, tint: 'P_F' },
};

/**
 * Gray-Scott Niches: four species b1..b4 as in Gray-Scott Species, but each
 * lives on its own food a1..a4 (fed at its own F), so there is no single
 * ranking by who survives on least food. They compete for space instead:
 * where species overlap each raises the others' death rate (interfere · b_i ·
 * others), and each species' food dip (1 − a_i), which spreads round its
 * pattern, raises the others' death rate too (territory), so a sparse pattern
 * can hold the ground between its spots. An established patch holds its ground
 * and invaders must win at the border. b (total) and P_F (local mean feed) are for display.
 */
export const GS_NICHES: RuleDef = {
  name: 'Gray-Scott Niches',
  description: 'Four species of b, each with its own feed and kill (F1, k1 … F4, k4; by default spots, worms, maze and curly) and, '
    + 'unlike Gray-Scott Species, its own food (a1 … a4). With no shared food there is no single winner by who lives on least; '
    + 'instead species compete for space: where they overlap, each raises the others\' death rate (interfere). A patch keeps its '
    + 'ground unless a neighbour wins at the border, and species never blend. The brush seeds species 1. View b (total) tinted by '
    + 'P_F, or view b1…b4 one at a time.',
  reagents: ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4', 'b', 'P_F'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.5 },
    { name: 'D_a', value: 0.3, min: 0, max: 0.37 },
    { name: 'D_b', value: 0.15, min: 0, max: 0.37 },
    ...SPECIES_TRAITS.flatMap(([F, k], i) => [
      { name: `F${i + 1}`, value: F, min: 0, max: 0.1 },
      { name: `k${i + 1}`, value: k, min: 0.03, max: 0.075 },
    ]),
    { name: 'interfere', value: 0.3, min: 0, max: 4 },
    // how hard each species hits the others where they overlap (times interfere): below 1, a strong grower can share
    ...[1, 2, 3, 4].map((i) => ({ name: `interfere${i}`, value: 1, min: 0, max: 3 })),
    { name: 'territory', value: 0, min: 0, max: 1 },
  ],
  paramHints: {
    F1: 'Feed of species 1 (by default spots): refills its own food a1 and adds to its death rate',
    k1: 'Kill of species 1 (by default spots): higher makes species 1 die faster',
    F2: 'Feed of species 2 (by default worms): refills its own food a2 and adds to its death rate',
    k2: 'Kill of species 2 (by default worms): higher makes species 2 die faster',
    F3: 'Feed of species 3 (by default maze): refills its own food a3 and adds to its death rate',
    k3: 'Kill of species 3 (by default maze): higher makes species 3 die faster',
    F4: 'Feed of species 4 (by default curly): refills its own food a4 and adds to its death rate',
    k4: 'Kill of species 4 (by default curly): higher makes species 4 die faster',
    interfere: 'How much overlapping species raise each other\'s death rate: higher keeps them apart',
    interfere1: 'How hard species 1 hits the others where they overlap: below 1 a strong grower can share',
    interfere2: 'How hard species 2 hits the others where they overlap: below 1 a strong grower can share',
    interfere3: 'How hard species 3 hits the others where they overlap: below 1 a strong grower can share',
    interfere4: 'How hard species 4 hits the others where they overlap: below 1 a strong grower can share',
    territory: 'How much each species\' food dip raises the others\' death rate, so a sparse pattern can hold its ground',
  },
  paintable: [],
  explore: ['interfere', 'F1', 'F2', 'F3', 'F4'],
  formula: `float bt = b1 + b2 + b3 + b4;
// the others' pressure on each species: their b, each weighted by how hard it hits (interfere1..4)
float hit = interfere1*b1 + interfere2*b2 + interfere3*b3 + interfere4*b4;
// each species' food dip (1 - a_i) spreads round it and marks its ground against the others
float dt_ = (1.0 - a1) + (1.0 - a2) + (1.0 - a3) + (1.0 - a4);
delta_a1 = D_a*laplacian_a1 - a1*b1*b1 + F1*(1.0 - a1);
delta_a2 = D_a*laplacian_a2 - a2*b2*b2 + F2*(1.0 - a2);
delta_a3 = D_a*laplacian_a3 - a3*b3*b3 + F3*(1.0 - a3);
delta_a4 = D_a*laplacian_a4 - a4*b4*b4 + F4*(1.0 - a4);
delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F1 + k1 + interfere*(hit - interfere1*b1) + territory*(dt_ - (1.0 - a1)))*b1;
delta_b2 = D_b*laplacian_b2 + a2*b2*b2 - (F2 + k2 + interfere*(hit - interfere2*b2) + territory*(dt_ - (1.0 - a2)))*b2;
delta_b3 = D_b*laplacian_b3 + a3*b3*b3 - (F3 + k3 + interfere*(hit - interfere3*b3) + territory*(dt_ - (1.0 - a3)))*b3;
delta_b4 = D_b*laplacian_b4 + a4*b4*b4 - (F4 + k4 + interfere*(hit - interfere4*b4) + territory*(dt_ - (1.0 - a4)))*b4;
delta_b = (bt - b)/timestep;
delta_P_F = ((F1*b1 + F2*b2 + F3*b3 + F4*b4)/(bt + 1e-4) - P_F)/timestep;`,
  rest: [1, 1, 1, 1, 0, 0, 0, 0, 0, 0],
  seed: [0.5, null, null, null, 0.25, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0.25, 0, 0, 0, 0, 0],
  initial: [
    ...[1, 2, 3, 4].map((i): Overlay => ({ chem: `a${i}`, op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } })),
    ...[1, 2, 3, 4].flatMap((i): Overlay[] => [
      { chem: `a${i}`, op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 4, minSize: 3, maxSize: 6, seed: 10 + i } },
      { chem: `b${i}`, op: 'overwrite', fill: { type: 'constant', value: 0.3 }, shape: { type: 'spots', count: 4, minSize: 3, maxSize: 6, seed: 10 + i } },
    ]),
  ],
  view: { reagent: 'b', low: 0, high: 0.5, tint: 'P_F' },
};

/**
 * Gray-Scott Bubbles: Gray-Scott at the edge of its ring regime (F 0.058, k just under 0.0645), where a
 * disk of b hollows into a round membrane round an empty inside, and neighbouring membranes press flat
 * against each other without merging (its stripes repel). Alone, such a ring grows forever and buckles;
 * here a bubble also holds content m, which spreads freely inside but hardly through the membrane
 * (its diffusion is gated by e^(−b/seal), as ∇·(g∇m)). The content's concentration sets the
 * membrane's k: crowded (small bubble), k below the edge and it grows; as it grows the content thins, and
 * at the target concentration k reaches the edge and growth stops. So a bubble's size is its content ÷
 * target: like osmotic pressure, a feedback the bubble runs itself. k never goes past the edge, where a
 * membrane dies.
 */
/**
 * History+Wave Niches' species: four that each hold about the same share of a 256² field (0.1-1.2% of it alive,
 * the sparse life of History+Wave; denser species such as Niches' spots and worms die in their own history) with
 * feeds far apart, for distinct tints. Found by trying sets; with these all four were still there at 40k steps.
 */
const HW_NICHES_TRAITS: [number, number][] = [[0.042, 0.06], [0.05, 0.062], [0.058, 0.0635], [0.066, 0.065]];
export const GS_HW_NICHES: RuleDef = {
  name: 'GS History+Wave Niches',
  description: 'Gray-Scott Niches (four species, each with its own feed and kill F1, k1 … F4, k4, and its own food a1 … a4, '
    + 'competing for space where they overlap: interfere) inside GS History+Wave\'s medium: one history c, laid down by every '
    + 'species\' b, and one damped wave d, e, rung by them, both shared, and both shifting every species\' feed, kill and '
    + 'diffusion as in History+Wave. So each species lives in the trails and wakes of all the others. Life here is sparse, as in '
    + 'History+Wave: by default four species with feeds 0.042 to 0.066 that each keep a small share (all four still there '
    + 'after 40k steps). The brush seeds species 1. View c (the history) tinted by P_F (the local mean feed, kept where life '
    + 'has gone, so trails show who made them), or b1…b4 one at a time.',
  reagents: ['a1', 'a2', 'a3', 'a4', 'b1', 'b2', 'b3', 'b4', 'c', 'd', 'e', 'P_F'],
  params: [
    ...([
      ['timestep', 1], ['D_a', 0.164], ['D_b', 0.082],
      ...HW_NICHES_TRAITS.flatMap(([F, k], i) => [[`F${i + 1}`, F], [`k${i + 1}`, k]]),
      ['interfere', 0.3], ['interfere1', 1], ['interfere2', 1], ['interfere3', 1], ['interfere4', 1],
      ['history1', 1], ['history2', 1], ['history3', 1], ['history4', 1],
      ['wave1', 1], ['wave2', 1], ['wave3', 1], ['wave4', 1],
      ['b_to_c', 0.005], ['c_damp', 0.0005], ['D_c', 0.01], ['c_to_k', 0.001], ['c_to_F', -0.03],
      ['b_to_wave', 0.01], ['wave_diffusion', 7e-5], ['wave_damp', 0.9993], ['wave_power', 0.9997], ['wave_DC_value', 0.37],
      ['wave_clamp', 4], ['wave_to_F', 0.0033], ['wave_to_k', -0.009], ['wave_to_Da', 0.05], ['wave_to_Db', 0.03], ['wave_to_b', -0.0055],
    ] as [string, number][]).map(([name, v]) => {
      const [min, max] = /^F\d$/.test(name) ? [0, 0.1] : /^k\d$/.test(name) ? [0.03, 0.075] : name === 'interfere' ? [0, 4] : /^(interfere|history|wave)\d$/.test(name) ? [0, 3] : name === 'c_damp' ? [0, 0.01] : guessRange(v);
      return { name, value: v, min, max };
    }),
  ],
  paramHints: {
    F1: 'Feed of species 1: refills its own food a1 and adds to its death rate',
    k1: 'Kill of species 1: higher makes species 1 die faster',
    F2: 'Feed of species 2: refills its own food a2 and adds to its death rate',
    k2: 'Kill of species 2: higher makes species 2 die faster',
    F3: 'Feed of species 3: refills its own food a3 and adds to its death rate',
    k3: 'Kill of species 3: higher makes species 3 die faster',
    F4: 'Feed of species 4: refills its own food a4 and adds to its death rate',
    k4: 'Kill of species 4: higher makes species 4 die faster',
    interfere: 'How much overlapping species raise each other\'s death rate: higher keeps them apart',
    interfere1: 'How hard species 1 hits the others where they overlap: below 1 a strong grower can share',
    interfere2: 'How hard species 2 hits the others where they overlap: below 1 a strong grower can share',
    interfere3: 'How hard species 3 hits the others where they overlap: below 1 a strong grower can share',
    interfere4: 'How hard species 4 hits the others where they overlap: below 1 a strong grower can share',
    history1: 'How much the history c shifts species 1\'s feed and kill: above 1 its own trails hold it back',
    history2: 'How much the history c shifts species 2\'s feed and kill: above 1 its own trails hold it back',
    history3: 'How much the history c shifts species 3\'s feed and kill: above 1 its own trails hold it back',
    history4: 'How much the history c shifts species 4\'s feed and kill: above 1 its own trails hold it back',
    wave1: 'How much the wave shifts species 1\'s feed, kill, diffusion and b: below 1 it keeps nearer its own',
    wave2: 'How much the wave shifts species 2\'s feed, kill, diffusion and b: below 1 it keeps nearer its own',
    wave3: 'How much the wave shifts species 3\'s feed, kill, diffusion and b: below 1 it keeps nearer its own',
    wave4: 'How much the wave shifts species 4\'s feed, kill, diffusion and b: below 1 it keeps nearer its own',
    b_to_c: 'How fast all species\' b lays down the history c',
    c_damp: 'How fast the history c fades: higher forgets sooner',
    D_c: 'How fast the history c spreads',
    c_to_k: 'How much the history c shifts every species\' kill (times history1..4)',
    c_to_F: 'How much the history c shifts every species\' feed (times history1..4): negative lowers it',
    b_to_wave: 'How hard all species\' b rings the wave',
    wave_diffusion: 'How fast the wave travels outwards',
    wave_damp: 'How much of the wave survives each step: lower dies away sooner',
    wave_power: 'Power the wave\'s height is raised to each step: below 1 big waves shrink faster',
    wave_DC_value: 'The wave\'s resting level: species feel only how far it is above or below this',
    wave_clamp: 'Largest the wave can swing away from its resting level',
    wave_to_F: 'How much the wave shifts every species\' feed (times wave1..4)',
    wave_to_k: 'How much the wave shifts every species\' kill (times wave1..4): negative lowers it on crests',
    wave_to_Da: 'How much the wave changes the foods\' diffusion (times wave1..4)',
    wave_to_Db: 'How much the wave changes the species\' diffusion (times wave1..4)',
    wave_to_b: 'How much the wave adds b directly, shared by species (times wave1..4): negative removes it on crests',
  },
  paintable: [],
  explore: ['interfere', 'c_to_F', 'wave_to_F', 'b_to_wave'],
  formula: `float bt = b1 + b2 + b3 + b4;
float w = d - wave_DC_value;
// the others' pressure on each species: their b, each weighted by how hard it hits (interfere1..4)
float hit = interfere1*b1 + interfere2*b2 + interfere3*b3 + interfere4*b4;
// each species' share of the wave's push on b (safe where b is near zero, or a little below it)
float bs = max(bt, 0.01);
float share1 = max(b1, 0.0)/bs;
float share2 = max(b2, 0.0)/bs;
float share3 = max(b3, 0.0)/bs;
float share4 = max(b4, 0.0)/bs;
// the shared medium's shifts to each species' feed, kill and diffusion: the history's part scaled by history1..4 (how
// much it feels where life has been: above 1, a species that floods is held back by its own trails), the wave's by
// wave1..4 (below 1, a species keeps nearer its own feed and kill, as worms need)
// (capped: with four species ringing it the wave can run large, and a negative kill lets b grow without end;
// diffusion kept within what the explicit step can take)
float cF = c_to_F*c;
float ck = c_to_k*c;
float wF = wave_to_F*w;
float wk = wave_to_k*w;
float dF1 = clamp(cF*history1 + wF*wave1, -0.03, 0.03);
float dk1 = clamp(ck*history1 + wk*wave1, -0.03, 0.03);
float Da1 = clamp(D_a + wave_to_Da*w*wave1, 0.0, 0.24);
float Db1 = clamp(D_b + wave_to_Db*w*wave1, 0.0, 0.24);
float dF2 = clamp(cF*history2 + wF*wave2, -0.03, 0.03);
float dk2 = clamp(ck*history2 + wk*wave2, -0.03, 0.03);
float Da2 = clamp(D_a + wave_to_Da*w*wave2, 0.0, 0.24);
float Db2 = clamp(D_b + wave_to_Db*w*wave2, 0.0, 0.24);
float dF3 = clamp(cF*history3 + wF*wave3, -0.03, 0.03);
float dk3 = clamp(ck*history3 + wk*wave3, -0.03, 0.03);
float Da3 = clamp(D_a + wave_to_Da*w*wave3, 0.0, 0.24);
float Db3 = clamp(D_b + wave_to_Db*w*wave3, 0.0, 0.24);
float dF4 = clamp(cF*history4 + wF*wave4, -0.03, 0.03);
float dk4 = clamp(ck*history4 + wk*wave4, -0.03, 0.03);
float Da4 = clamp(D_a + wave_to_Da*w*wave4, 0.0, 0.24);
float Db4 = clamp(D_b + wave_to_Db*w*wave4, 0.0, 0.24);
delta_a1 = Da1*laplacian_a1 - a1*b1*b1 + (F1 + dF1)*(1.0 - a1);
delta_a2 = Da2*laplacian_a2 - a2*b2*b2 + (F2 + dF2)*(1.0 - a2);
delta_a3 = Da3*laplacian_a3 - a3*b3*b3 + (F3 + dF3)*(1.0 - a3);
delta_a4 = Da4*laplacian_a4 - a4*b4*b4 + (F4 + dF4)*(1.0 - a4);
delta_b1 = Db1*laplacian_b1 + a1*b1*b1 - (F1 + k1 + dF1 + dk1 + interfere*(hit - interfere1*b1))*b1 + wave_to_b*w*wave1*share1;
delta_b2 = Db2*laplacian_b2 + a2*b2*b2 - (F2 + k2 + dF2 + dk2 + interfere*(hit - interfere2*b2))*b2 + wave_to_b*w*wave2*share2;
delta_b3 = Db3*laplacian_b3 + a3*b3*b3 - (F3 + k3 + dF3 + dk3 + interfere*(hit - interfere3*b3))*b3 + wave_to_b*w*wave3*share3;
delta_b4 = Db4*laplacian_b4 + a4*b4*b4 - (F4 + k4 + dF4 + dk4 + interfere*(hit - interfere4*b4))*b4 + wave_to_b*w*wave4*share4;
// history and wave as History+Wave's (c clamped to 0-1; d damped, rung by b, clamped, then moved by e), written as
// increments that land on those values
delta_c = clamp(c - c*c_damp + bt*b_to_c + D_c*laplacian_c, 0.0, 1.0) - c;
delta_e = laplacian_d*wave_diffusion;
delta_d = wave_DC_value + clamp(sign(w)*pow(abs(w)*wave_damp, wave_power) + bt*b_to_wave, -wave_clamp, wave_clamp) - d + e + delta_e;
// the tint: the local mean feed where there's life, kept where it has gone, so trails show who made them
delta_P_F = min(bt*20.0, 1.0)*((F1*b1 + F2*b2 + F3*b3 + F4*b4)/max(bt, 1e-4) - P_F)/timestep;`,
  rest: [1, 1, 1, 1, 0, 0, 0, 0, 0, 0.37, 0, 0], // the wave at its DC value, so walls and Erase don't kick it
  seed: [0.5, null, null, null, 0.25, null, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0.25, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    ...[1, 2, 3, 4].map((i): Overlay => ({ chem: `a${i}`, op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } })),
    ...[1, 2, 3, 4].flatMap((i): Overlay[] => [
      { chem: `a${i}`, op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 10, minSize: 4, maxSize: 8, seed: 10 + i } },
      { chem: `b${i}`, op: 'overwrite', fill: { type: 'constant', value: 0.3 }, shape: { type: 'spots', count: 10, minSize: 4, maxSize: 8, seed: 10 + i } },
    ]),
    // the wave at rest (its DC value), not kicked from 0
    { chem: 'd', op: 'overwrite', fill: { type: 'constant', value: 0.37 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'c', low: 0, high: 1, tint: 'P_F', stepsPerFrame: 20 },
};

export const GS_BUBBLES: RuleDef = {
  name: 'Gray-Scott Bubbles (content, work in progress)',
  description: 'Bubbles with membranes that dock. Gray-Scott at the edge of its ring regime: a seeded disk hollows into a round '
    + 'membrane, and neighbouring membranes press flat against each other without merging. Each bubble also holds content (m), '
    + 'which spreads inside but is held in by the membrane; the thinner the content, the closer the membrane\'s k to the edge where '
    + 'growth stops (k_edge). So a bubble grows until its content is down to target, and its size is the content it was seeded '
    + 'with ÷ target: the brush seeds content × the area it paints, so a bubble settles at about √content × the brush radius. '
    + 'View b for the membranes, tinted by m.',
  reagents: ['a', 'b', 'm', 'g', 'gm', 'p'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.5 },
    { name: 'D_a', value: 0.3, min: 0, max: 0.37 },
    { name: 'D_b', value: 0.15, min: 0, max: 0.37 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.3 },
    { name: 'F', value: 0.058, min: 0.04, max: 0.07 },
    { name: 'k_edge', value: 0.0645, min: 0.06, max: 0.066 },
    { name: 'chi', value: 0.05, min: 0, max: 0.2 },
    { name: 'soft', value: 0.2, min: 0.02, max: 1 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'seal', value: 0.03, min: 0.01, max: 0.2 },
  ],
  paramHints: {
    D_a: 'How fast the feed chemical a spreads',
    D_b: 'How fast the membrane chemical b spreads',
    D_m: 'How fast content spreads inside a bubble',
    F: 'Gray-Scott feed rate, refilling a; shapes the membrane ring',
    k_edge: 'Gray-Scott kill rate for the membrane; set near the edge where rings stop growing',
    chi: 'How fast content pressure carries the membrane out (or in, once content is diluted)',
    soft: 'Caps the pressure, so the membrane can\'t be pushed faster than it follows',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    seal: 'How leaky the membrane is to content; raise it to let content seep through',
  },
  paintable: [],
  formula: `// pressure p: osmotic, the content's excess over the ambient solution outside (at target). The membrane
// is carried down its gradient (a and b advected at velocity -chi grad p, so the stripe moves as a whole):
// out while the content is crowded, in once it's diluted
delta_a = D_a*laplacian_a - a*b*b + F*(1.0 - a) + chi*(x_gradient_a*x_gradient_p + y_gradient_a*y_gradient_p);
delta_b = D_b*laplacian_b + a*b*b - (F + k_edge)*b + chi*(x_gradient_b*x_gradient_p + y_gradient_b*y_gradient_p);
// (capped at soft either way: the membrane can't be pushed faster than the stripe follows)
// content pushes out (m), tension (target, wherever there is content) pulls in: they balance at m = target
delta_p = (soft*tanh((m - target*min(m/(0.05*target), 1.0))/soft) - p)/timestep;
// content spreads inside, the membrane holds it in: div(g grad m), g = exp(-b/seal), written as
// (lap(g m) + g lap m - m lap g)/2, which sums to exactly zero over the grid (no content made or lost)
// and moves with the membrane (advected at the same velocity, conservatively): a growing bubble pushes the
// solution outside ahead of it rather than swallowing it
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) + chi*(x_gradient_m*x_gradient_p + y_gradient_m*y_gradient_p + m*laplacian_p);
delta_g = (exp(-b/seal) - g)/timestep;
delta_gm = (g*m - gm)/timestep;`,
  rest: [1, 0, 0, 1, 0, 0],
  seed: [0.5, 0.25, 4, null, null, null],
  seedNoise: [0, 0.05, 0, 0, 0, 0],
  initial: [
    { chem: 'a', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'b', low: 0, high: 0.4, tint: 'm' },
};

/**
 * Nested bubbles (Dan's idea; lab/nest.ts): Gray-Scott's "bubbles" (F 0.098, k 0.0555: disks of its b-rich state grow
 * through the empty a = 1, b = 0, and where two meet a thin empty gap is left between them, a wall) twice over. Level
 * 2 (a2, b2), the same chemistry, is held empty wherever level 1 has no bubble, so level 1's walls are its walls too.
 * Inside a bubble a clock n counts up, spread through it so it's much the same all over; once it passes n_thr, sites
 * (q, evenly spread disks) are kicked into level 2's bubble state, once, briefly (held, or kicked a sliver at a time,
 * they never grow). Level 2's chemistry runs slower (tau2) so every site fires before a neighbour's sub-bubble reaches
 * it, and each parent fills with a foam of its own.
 */
export const NESTED_BUBBLES: RuleDef = {
  name: 'Nested bubbles',
  description: 'Bubbles within bubbles. Gray-Scott\'s "bubbles" (F 0.098, k 0.0555) grow a few big bubbles that meet in thin '
    + 'walls; a second, slower layer of the same chemistry copies the first outside them, so their walls are its walls too. '
    + 'Inside each big bubble a clock (n) counts up, and once it passes n_thr, evenly spread sites (q) each start a '
    + 'sub-bubble at once: they grow and meet in walls of their own, a foam inside every bubble. Slow to fill (tens of '
    + 'thousands of steps): AFAP helps. Seed paints a new big bubble.',
  reagents: ['a1', 'b1', 'a2', 'b2', 'n', 'q', 'w'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.5 },
    { name: 'D_a', value: 0.3, min: 0, max: 0.37 },
    { name: 'D_b', value: 0.15, min: 0, max: 0.37 },
    { name: 'F', value: 0.098, min: 0.08, max: 0.11 },
    { name: 'k', value: 0.0555, min: 0.05, max: 0.06 },
    { name: 'tau2', value: 0.1, min: 0.02, max: 1 },
    { name: 'age', value: 0.0005, min: 0, max: 0.005 },
    { name: 'n_thr', value: 4, min: 0.5, max: 20 },
    { name: 'win', value: 0.1, min: 0.02, max: 1 },
    { name: 'kick', value: 0.2, min: 0, max: 0.5 },
    { name: 'D_n', value: 0.2, min: 0, max: 0.24 },
    { name: 'pin', value: 0.2, min: 0, max: 0.5 },
    { name: 'band', value: 0.25, min: 0.05, max: 0.8 },
  ],
  paramHints: {
    band: 'How far in from a big bubble\'s wall the sub-bubbles stop, leaving a membrane of their own beside it: lower, wider',
    F: 'Gray-Scott feed, both layers: near 0.098 bubbles grow and leave walls where they meet',
    k: 'Gray-Scott kill, both layers',
    tau2: 'How fast the inner layer runs: slower lets every site fire before a neighbouring sub-bubble swallows it',
    age: 'How fast a bubble\'s clock counts up',
    n_thr: 'The clock\'s reading at which a bubble\'s sites fire: higher waits longer after the bubble arrives',
    win: 'How long a site is kicked for, in clock units: short and whole is what grows',
    kick: 'How hard a firing site is pushed into the inner bubble state',
    D_n: 'How fast the clock spreads through a bubble, so it fires all over at much the same time',
    pin: 'How firmly the inner layer is held to the outer one outside the big bubbles (in their walls, a wall)',
  },
  paintable: [],
  formula: `// inside a big bubble (its b-rich state; its walls and the empty outside are b1 near 0)
float in1 = smoothstep(0.04, 0.12, b1);
delta_a1 = D_a*laplacian_a1 - a1*b1*b1 + F*(1.0 - a1);
delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k)*b1;
// sites fire inside a bubble for a short window once its clock passes n_thr
// near a wall: the outside (1 − in1) spread a few cells in (w); past band, the strip where sub-bubbles stop short
float edge = smoothstep(band, band + 0.1, w)*in1;
float fire = clamp((n - n_thr)*100.0, 0.0, 1.0)*clamp((n_thr + win - n)*100.0, 0.0, 1.0)*q*in1*(1.0 - edge);
// the inner layer: the same chemistry slowed by tau2, kicked into its bubble state where a site fires, and outside
// the big bubbles held to a copy of the outer layer there: in a wall, a wall's own thin gap, so a sub-bubble meets
// it as two big bubbles meet. (Held at a = 1, a full feed, sub-bubbles grew fastest along the walls and ran round
// each bubble's rim in one ring (Dan: the sub-bubbles want walls of their own there))
float hold = pin*(1.0 - in1);
// (and in the strip inside a wall, held empty at the bubble's own feed, a1 (a full a = 1 fed them along it): a
// sub-bubble stops at it, the strip its own membrane beside the big one's, a double membrane (Dan))
delta_a2 = tau2*(D_a*laplacian_a2 - a2*b2*b2 + F*(1.0 - a2)) + (hold + pin*edge)*(a1 - a2) + kick*fire*(0.4022 - a2);
delta_b2 = tau2*(D_b*laplacian_b2 + a2*b2*b2 - (F + k)*b2) + hold*(b1 - b2) - pin*edge*b2 + kick*fire*(0.3816 - b2);
// a bubble's clock: counts up inside, spread fast so it reads much the same all over
delta_n = D_n*laplacian_n + in1*age;
delta_q = 0.0;
delta_w = 0.2*laplacian_w + 0.03*((1.0 - in1) - w);`,
  rest: [1, 0, 1, 0, 0, 0, 1],
  seed: [0.4022, 0.3816, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'a1', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'a2', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'a1', op: 'overwrite', fill: { type: 'constant', value: 0.4022 }, shape: { type: 'spots', count: 5, minSize: 8, maxSize: 8, seed: 7, gap: 90 } },
    { chem: 'b1', op: 'overwrite', fill: { type: 'constant', value: 0.3816 }, shape: { type: 'spots', count: 5, minSize: 8, maxSize: 8, seed: 7, gap: 90 } },
    { chem: 'q', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'spots', count: 100000, minSize: 7, maxSize: 7, seed: 3, gap: 51 } }, // (half as many sub-cells as at 36 (Dan))
  ],
  size: { width: 384, height: 384 },
  // custom colours, added up: the big bubbles amber, the sub-bubbles a pale blue over them; the rest off
  view: {
    reagent: 'b2', low: 0, high: 0.4, palette: 7, stepsPerFrame: 100, customContrast: 1, customSaturation: 1, customGamma: 1,
    custom: [
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
      { on: true, low: 0, high: 0.4, power: 1, color: [0.8, 0.5, 0.15] },
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
      { on: true, low: 0, high: 0.4, power: 1, color: [0.25, 0.45, 0.85] },
      { on: false, low: 0, high: 20, power: 1, color: [0.5, 0.5, 0.5] },
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
    ] as RuleDef['view']['custom'],
  },
};

/**
 * Nested bubbles 2 (lab/nest2.ts): Nested bubbles, its placed sites grown instead, by a third Gray-Scott layer (a3, b3)
 * at mitosis (F 0.0367, k 0.0649): from a few seeds its spots divide till they fill the field, evenly spread, each
 * holding its neighbours off. Its reactions run at r3 (its diffusion as is), so the spots come out bigger and further
 * apart; slower still and they die. A spot (~4 across) is less than a sub-bubble needs to take (~8), so a halo s (b3
 * spread out) marks the site round it. Sub-bubbles wipe the spots under them, once the firing's done (during it, the
 * wipe took the very spot being fired).
 */
export const NESTED_BUBBLES_2: RuleDef = {
  ...NESTED_BUBBLES,
  name: 'Nested bubbles 2: grown sites',
  description: 'Nested bubbles whose sub-bubbles start from a pattern rather than placed sites: a third, slowed Gray-Scott '
    + 'layer at mitosis (green) starts as a noisy seed in each big bubble and divides into evenly spread spots as the bubble grows, staying inside it. When a big bubble\'s '
    + 'clock fires, each spot inside it starts a sub-bubble, and the sub-bubbles, packed close, grow into a coral of '
    + 'fingers and cells with walls of their own, wiping the spots as they go.',
  reagents: ['a1', 'b1', 'a2', 'b2', 'n', 'w', 'a3', 'b3', 's'],
  params: [
    ...NESTED_BUBBLES.params,
    { name: 'tau_late', value: 1, min: 0.02, max: 1 },
    { name: 'r3', value: 0.25, min: 0.2, max: 1 },
    { name: 'F3', value: 0.0367, min: 0.02, max: 0.06 },
    { name: 'k3', value: 0.0649, min: 0.055, max: 0.07 },
    { name: 'site_lo', value: 0.07, min: 0.01, max: 0.2 },
    { name: 'wipe', value: 0.2, min: 0, max: 0.5 },
    { name: 'D_s', value: 0.2, min: 0, max: 0.24 },
    { name: 's_rate', value: 0.01, min: 0.001, max: 0.1 },
  ],
  paramHints: {
    ...NESTED_BUBBLES.paramHints,
    tau_late: 'How fast the inner layer runs once its bubble has fired: faster, the sub-bubbles fill out to the bubble\'s wall sooner',
    r3: 'How fast the spot layer reacts: slower makes bigger spots further apart (below ~0.2 they die out)',
    F3: 'The spot layer\'s feed (mitosis: spots that divide)',
    k3: 'The spot layer\'s kill',
    site_lo: 'How far out round a spot its halo still counts as a site: lower, bigger sites',
    wipe: 'How fast sub-bubbles wipe out the spots under them',
    D_s: 'How far a spot\'s halo spreads',
    s_rate: 'How quickly a spot\'s halo follows it',
  },
  formula: NESTED_BUBBLES.formula
    .replace('*q*in1*', '*site*in1*')
    // (once a bubble's fired, its inner layer speeds up to tau_late: at tau2 the sub-bubbles took ~140k steps to reach
    // the strip inside its wall (Dan: they don't push out fully))
    .replace('float hold =', 'float tau = mix(tau2, tau_late, smoothstep(n_thr + win, n_thr + win + 0.5, n));\nfloat hold =')
    .replace('delta_a2 = tau2*(', 'delta_a2 = tau*(')
    .replace('delta_b2 = tau2*(', 'delta_b2 = tau*(')
    .replace('float fire =', `// the sites: round each spot of the spot layer, its halo s
float site = smoothstep(site_lo, site_lo + 0.03, s);
float fire =`)
    .replace('delta_q = 0.0;', `// the spot layer: mitosis, its reactions slowed (bigger spots, further apart), wiped under sub-bubbles once firing's done
// (and only inside the big bubbles, held empty outside them as the inner layer is: the foam is the bubble's own (Dan))
delta_a3 = D_a*laplacian_a3 + r3*(-a3*b3*b3 + F3*(1.0 - a3));
// (well outside only, w near 1: held right up to a bubble's edge, a young bubble's spot died)
delta_b3 = D_b*laplacian_b3 + r3*(a3*b3*b3 - (F3 + k3)*b3) - wipe*b2*b3*step(n_thr + win, n) - pin*smoothstep(0.7, 0.9, w)*b3;
// a spot's halo, b3 spread out
delta_s = D_s*laplacian_s + s_rate*(b3 - s);`),
  rest: [1, 0, 1, 0, 0, 1, 1, 0, 0],
  // (a painted bubble brings a spot with it, to divide and fill it as it grows)
  seed: [0.4022, 0.3816, null, null, null, null, 0.5, 0.25, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    ...NESTED_BUBBLES.initial.filter((x) => x.chem !== 'q'),
    { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    // a spot in each big bubble's seed (the same spots: the same seed, sizes and gap), dividing as the bubble grows
    { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 5, minSize: 8, maxSize: 8, seed: 7, gap: 90 } },
    // (noisy: a round seed in a clean field sat as one spot and never divided)
    { chem: 'b3', op: 'overwrite', fill: { type: 'white_noise', low: 0, high: 0.5 }, shape: { type: 'spots', count: 5, minSize: 8, maxSize: 8, seed: 7, gap: 90 } },
  ],
  // the big bubbles amber, the sub-bubbles pale blue, the spots green, added up
  view: {
    ...NESTED_BUBBLES.view,
    custom: [
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
      { on: true, low: 0, high: 0.4, power: 1, color: [0.8, 0.5, 0.15] },
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
      { on: true, low: 0, high: 0.4, power: 1, color: [0.25, 0.45, 0.85] },
      { on: false, low: 0, high: 20, power: 1, color: [0.5, 0.5, 0.5] },
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
      { on: true, low: 0, high: 0.4, power: 1, color: [0.15, 0.6, 0.2] },
      { on: false, low: 0, high: 0.3, power: 1, color: [0.5, 0.5, 0.5] },
    ] as RuleDef['view']['custom'],
  },
};

/**
 * Nested bubbles 3, a window (Dan: one starting bubble with a fixed size it grows to, the same inside; to pass things
 * into later; lab/nest3.ts): Nested bubbles 2 from one seed, its size set by content as in Gray-Scott Bubbles (content).
 * Content c, seeded with the bubble, spreads inside it and is held in by its edge (div(g grad c), g ~ 1 inside, ~0
 * outside, written conservatively, none made or lost); diluted below target, the bubble's kill rises, and it stops:
 * its area is the content it was seeded with ÷ target.
 */
// Late firing (Dan: a window can end up with just spots inside, never turning into sub-windows): once its clock has
// passed, a spot also fires wherever no sub-bubble lies within 6 cells (here or 6 cells off in any of 8 ways), not
// just in the short window as the clock passes: a window that missed it (emptied, or grown into new room) fills in
// still, and none is kicked into a wall between sub-bubbles. Rules after Nested bubbles 2 (deployed as is).
const lateFire = (f: string) => f.replace('float fire = clamp((n - n_thr)*100.0, 0.0, 1.0)*clamp((n_thr + win - n)*100.0, 0.0, 1.0)*site',
  `float near2 = max(b2, max(max(max(sample_b2(6.0, 0.0), sample_b2(-6.0, 0.0)), max(sample_b2(0.0, 6.0), sample_b2(0.0, -6.0))),
  max(max(sample_b2(4.2, 4.2), sample_b2(-4.2, 4.2)), max(sample_b2(4.2, -4.2), sample_b2(-4.2, -4.2)))));
float late = refire*step(n_thr + win, n)*(1.0 - smoothstep(0.1, 0.2, near2));
float fire = clamp((n - n_thr)*100.0, 0.0, 1.0)*max(clamp((n_thr + win - n)*100.0, 0.0, 1.0), late)*site`);

export const NESTED_BUBBLES_3: RuleDef = {
  ...NESTED_BUBBLES_2,
  name: 'Nested bubbles 3: a window',
  description: 'One big bubble, a window, grown from a seed to a size set by the content it carries: content spreads '
    + 'inside it and is held in by its edge, and once it\'s thinned to the target the bubble stops growing. Inside, as in '
    + 'Nested bubbles 2, spots divide, the bubble\'s clock fires, and sub-bubbles grow from the spots, each with its own '
    + 'membrane, a double membrane against the window\'s. Seed paints a new window (its size the content the brush lays down).',
  reagents: [...NESTED_BUBBLES_2.reagents, 'c', 'g', 'gc'],
  params: [
    ...NESTED_BUBBLES_2.params,
    { name: 'refire', value: 1, min: 0, max: 1 },
    { name: 'target', value: 1, min: 0.1, max: 10 },
    { name: 'kc', value: 0.01, min: 0, max: 0.03 },
    { name: 'D_c', value: 0.2, min: 0, max: 0.24 },
  ],
  paramHints: {
    ...NESTED_BUBBLES_2.paramHints,
    refire: 'After its clock has fired, whether spots still start sub-bubbles where none is near (1), so a window left with only spots fills in; 0: only as the clock passes',
    target: 'How thin the content gets before the window stops growing: lower, bigger windows',
    kc: 'How hard thinned content holds the window back',
    D_c: 'How fast content spreads through the window',
  },
  // (256², Dan: a more reasonable speed; the memory's in X, Y, 0–384 across whatever the grid, so the layout's the same)
  size: { width: 256, height: 256 },
  formula: lateFire(NESTED_BUBBLES_2.formula)
    .replace('delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k)*b1;', `// diluted below target, the window's kill rises: it stops growing
float k1 = k + kc*clamp(1.0 - c/target, 0.0, 1.0);
delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k1)*b1;`)
    + `
// content: spreads inside the window, held in by its edge; div(g grad c) as (lap(g c) + g lap c - c lap g)/2
delta_c = D_c*0.5*(laplacian_gc + g*laplacian_c - c*laplacian_g);
delta_g = (max(in1, 0.001) - g)/timestep;
delta_gc = (g*c - gc)/timestep;`,
  rest: [...NESTED_BUBBLES_2.rest, 0, 0.001, 0],
  seed: [...NESTED_BUBBLES_2.seed, 100, 1, 100],
  seedNoise: [...NESTED_BUBBLES_2.seedNoise, 0, 0, 0],
  // one seed in the middle, its content enough for a window ~270 across
  // (a seed ~9.6 cells across at 256², its content 88.9: the same in all as 200 over 6.4, the window's size as it was;
  // at 6.4 the noisy spot seed sometimes died, leaving the window no sites)
  initial: [
    { chem: 'a1', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'a2', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'g', op: 'overwrite', fill: { type: 'constant', value: 0.001 }, shape: { type: 'everywhere' } },
    { chem: 'a1', op: 'overwrite', fill: { type: 'constant', value: 0.4022 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 0.0375 } },
    { chem: 'b1', op: 'overwrite', fill: { type: 'constant', value: 0.3816 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 0.0375 } },
    { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 0.0375 } },
    { chem: 'b3', op: 'overwrite', fill: { type: 'white_noise', low: 0, high: 0.5 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 0.0375 } },
    { chem: 'c', op: 'overwrite', fill: { type: 'constant', value: 88.9 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 0.0375 } },
    { chem: 'g', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 0.0375 } },
    { chem: 'gc', op: 'overwrite', fill: { type: 'constant', value: 88.9 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 0.0375 } },
  ],
  view: {
    ...NESTED_BUBBLES_2.view,
    custom: [
      ...(NESTED_BUBBLES_2.view.custom ?? []),
      { on: false, low: 0, high: 2, power: 1, color: [0.5, 0.5, 0.5] },
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
      { on: false, low: 0, high: 2, power: 1, color: [0.5, 0.5, 0.5] },
    ] as RuleDef['view']['custom'],
  },
};

/**
 * Nested bubbles 4, shaped windows (Dan: a stored memory of what shape a window should be, how round and what aspect,
 * that it grows into, as though neighbouring windows pressed on its sides; lab/nest4.ts). Each window carries its
 * memory: its centre (ox, oy, where it was seeded), size ms, aspect and angle (ea, eb: ln aspect × (cos 2θ, sin 2θ))
 * and roundness mn (a superellipse's power: 2 an ellipse, higher a rounder-cornered rectangle). Each is spread through
 * the window by the same conservative steps as a carrier, one, and read as amount / one: exact, though the amounts
 * thin as the window grows (and its edge only takes them on as it reaches them). Each cell knows where it is (X, Y)
 * and measures itself against the template; outside it the window's kill rises, so it fills the template and stops.
 */
const WINDOW_MEM = ['one', 'ox', 'oy', 'ms', 'ea', 'eb', 'mn'];
// spread through the window's core as flows to and from each neighbour, each face's gate the two cells' cores averaged
// (so none is made or lost, and none crosses into a cell outside the core but the one just past its edge)
// (with a drift up the window's slope (sc_ here, se_ east of here …), each face's flow one way: so the cells its back leaves behind, as it
// moves or shrinks, hand their memory on inwards rather than keeping it, stranded, the window's whole memory thinning)
const windowSpread = (q: string, drift = true) => `delta_${q} = Dm*(fe*(east_${q} - ${q}) + fw*(west_${q} - ${q}) + fn*(north_${q} - ${q}) + fs*(south_${q} - ${q}))`
  + (drift ? '' : ';') + (!drift ? '' : ['east', 'west', 'north', 'south'].map((d) => ` + Ad*(max(sc_ - s${d[0]}_, 0.0)*${d}_${q} - max(s${d[0]}_ - sc_, 0.0)*${q})`).join('') + ';');
// a window's seed: (cx, cy) as fractions, size in cells (the geometric mean of its half-widths), angle in degrees
// (target: with a target too, where it's to go, here where it is)
const windowSeed = (cx: number, cy: number, size: number, aspect: number, angle: number, round: number, target = false): RuleDef['initial'] => {
  // (~9.6 cells across at 256²: at 6.4 the noisy spot seed sometimes died, leaving the window with no sites at all)
  const shape = { type: 'circle' as const, cx, cy, r: 0.0375 }, L = Math.log(aspect), th = (angle * Math.PI) / 180;
  const mem = [1, cx * 384, cy * 384, size, L * Math.cos(2 * th), L * Math.sin(2 * th), round];
  const tgt = target ? [['tx', cx * 384], ['ty', cy * 384]] as const : [];
  return [
    { chem: 'a1', op: 'overwrite', fill: { type: 'constant', value: 0.4022 }, shape },
    { chem: 'b1', op: 'overwrite', fill: { type: 'constant', value: 0.3816 }, shape },
    { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape },
    { chem: 'b3', op: 'overwrite', fill: { type: 'white_noise', low: 0, high: 0.5 }, shape },
    ...WINDOW_MEM.map((chem, i) => ({ chem, op: 'overwrite' as const, fill: { type: 'constant' as const, value: mem[i] }, shape })),
    ...tgt.map(([chem, value]) => ({ chem, op: 'overwrite' as const, fill: { type: 'constant' as const, value }, shape })),
  ];
};
const WINDOWS: [number, number, number, number, number, number][] = [[0.3, 0.33, 60, 1.6, 20, 2], [0.68, 0.66, 65, 1.5, -30, 5], [0.72, 0.25, 45, 1, 0, 8]];
export const NESTED_BUBBLES_4: RuleDef = {
  ...NESTED_BUBBLES_2,
  name: 'Nested bubbles 4: shaped windows',
  description: 'Windows that remember their shape. Each big bubble carries a memory of its centre, size, aspect, angle and '
    + 'roundness, spread evenly through it as it grows; each cell measures itself against that template, and outside it '
    + 'the bubble stops, as though a neighbour pressed there. So each window grows into its own shape (here an ellipse, a '
    + 'round-cornered rectangle and a square), and inside, as in Nested bubbles 2, sub-bubbles grow from dividing spots, '
    + 'each with its own membrane.',
  reagents: [...NESTED_BUBBLES_2.reagents, 'X', 'Y', ...WINDOW_MEM],
  fixed: ['X', 'Y'],
  params: [
    ...NESTED_BUBBLES_2.params,
    { name: 'refire', value: 1, min: 0, max: 1 },
    { name: 'kt', value: 0.01, min: 0, max: 0.03 },
    { name: 'w_min', value: 16, min: 4, max: 60 },
    { name: 'Dm', value: 0.2, min: 0.01, max: 0.24 },
    { name: 'Ad', value: 0.5, min: 0, max: 1 },
  ],
  paramHints: {
    ...NESTED_BUBBLES_2.paramHints,
    refire: 'After its clock has fired, whether spots still start sub-bubbles where none is near (1), so a window left with only spots fills in; 0: only as the clock passes',
    kt: 'How hard a window is held to its remembered shape (its kill raised outside it)',
    w_min: 'The least half-width a window keeps, whatever its memory says (in its X, Y units, 384 across the field): smaller, and it could shrink past what it can hold to and vanish',
    Dm: 'How fast a window\'s memory spreads through it (it must keep up with the window\'s growth)',
    Ad: 'How fast a window\'s memory is drawn inwards, out of the cells its edge leaves as it moves or shrinks (so none is left behind)',
  },
  // (256², Dan: a more reasonable speed; the memory's in X, Y, 0–384 across whatever the grid, so the layout's the same)
  size: { width: 256, height: 256 },
  formula: lateFire(NESTED_BUBBLES_2.formula)
    .replace('delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k)*b1;', `// the window's memory, each amount over the carrier one (where it hasn't reached yet, no say)
float known = step(1e-6, one);
float io = 1.0/max(one, 1e-6);
// this cell's place relative to the window's centre, turned to its angle, as a superellipse radius
// (the short way round: the grid wraps, X and Y jump back to 0 at its edge)
float dx = X - ox*io;
float dy = Y - oy*io;
dx = dx - 384.0*floor(dx/384.0 + 0.5);
dy = dy - 384.0*floor(dy/384.0 + 0.5);
float e1 = ea*io;
float e2 = eb*io;
float th = 0.5*atan2(e2, e1 + 1e-9);
float asp = exp(sqrt(e1*e1 + e2*e2));
float sz = max(ms*io, 1.0);
// (each half-axis no less than w_min: remembered too small, a window shrank past what a bubble can hold to and died,
// its memory with it (Dan: a slip of a handle deleted it))
float ha = max(sz*sqrt(asp), w_min);
float hb = max(sz/sqrt(asp), w_min);
float u = (cos(th)*dx + sin(th)*dy)/ha;
float v = (cos(th)*dy - sin(th)*dx)/hb;
float pw = max(mn*io, 1.0);
float fr = pow(pow(abs(u), pw) + pow(abs(v), pw), 1.0/pw);
// outside the template, kill raised: the window stops there
float k1 = k + kt*known*smoothstep(1.0, 1.04, fr);
delta_b1 = D_b*laplacian_b1 + a1*b1*b1 - (F + k1)*b1;`)
    + `
// where each cell is (fixed), and the memory, spread through each window's core (only its solid inside, so the memory
// can't seep through the thin wall between two windows pressed together, as it did through in1, which isn't quite 0
// there): the flows through each face, gated by the cores either side
float core = smoothstep(0.2, 0.3, b1);
float fe = 0.5*(core + smoothstep(0.2, 0.3, east_b1));
float fw = 0.5*(core + smoothstep(0.2, 0.3, west_b1));
float fn = 0.5*(core + smoothstep(0.2, 0.3, north_b1));
float fs = 0.5*(core + smoothstep(0.2, 0.3, south_b1));
float sc_ = smoothstep(0.0, 0.3, b1);
float se_ = smoothstep(0.0, 0.3, east_b1);
float sw_ = smoothstep(0.0, 0.3, west_b1);
float sn_ = smoothstep(0.0, 0.3, north_b1);
float ss_ = smoothstep(0.0, 0.3, south_b1);
delta_X = 0.0;
delta_Y = 0.0;
${WINDOW_MEM.map((q) => windowSpread(q)).join('\n')}`,
  rest: [...NESTED_BUBBLES_2.rest, 0, 0, ...WINDOW_MEM.map(() => 0)],
  seed: [...NESTED_BUBBLES_2.seed, ...Array(2 + WINDOW_MEM.length).fill(null)],
  seedNoise: [...NESTED_BUBBLES_2.seedNoise, ...Array(2 + WINDOW_MEM.length).fill(0)],
  initial: [
    { chem: 'a1', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'a2', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'a3', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'X', op: 'overwrite', fill: { type: 'ramp', from: 0, to: 384, axis: 'x' }, shape: { type: 'everywhere' } },
    { chem: 'Y', op: 'overwrite', fill: { type: 'ramp', from: 0, to: 384, axis: 'y' }, shape: { type: 'everywhere' } },
    ...WINDOWS.flatMap((w) => windowSeed(...w)),
  ],
  view: {
    ...NESTED_BUBBLES_2.view,
    custom: [
      ...(NESTED_BUBBLES_2.view.custom ?? []),
      ...Array.from({ length: 2 + WINDOW_MEM.length }, () => ({ on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] })),
    ] as RuleDef['view']['custom'],
  },
};

/**
 * Nested bubbles 5, draggable windows (Dan: windows that move, keeping their memory; dragged with Push first): Nested
 * bubbles 4 with a momentum (px, py) carried in each window like its memory (amounts over the carrier one: Push sets
 * it to one × its velocity, so read over one it's the window's velocity, spread through the window). The window's
 * remembered centre moves at that velocity (capped at v_max, slower than its edge can grow), and the window crawls
 * after it: its template moves on, so it grows at the front and draws back at the back, as it heals a notch. Friction
 * stops it once it's let go.
 */
// every amount a window remembers fades where it's died (gone, from its dying), as it's left behind in empty sea
const withFade = (f: string) => [...WINDOW_MEM, 'px', 'py', 'tx', 'ty', 'die'].reduce((g, q) => g.replace(`delta_${q} = `, `delta_${q} = -gone*${q} + `), f);

export const NESTED_BUBBLES_5: RuleDef = {
  ...NESTED_BUBBLES_4,
  name: 'Nested bubbles 5: draggable windows',
  description: 'Shaped windows you can drag with Push. A push sets a window\'s momentum, which spreads through it like its '
    + 'memory; its remembered centre moves with it, and the window crawls after: it grows at the front and draws back at '
    + 'the back, as it heals a notch, keeping its shape (and its sub-bubbles, regrown at the front). Let go, friction '
    + 'stops it.',
  reagents: [...NESTED_BUBBLES_4.reagents, 'px', 'py', 'tx', 'ty', 'die'],
  params: [
    ...NESTED_BUBBLES_4.params,
    { name: 'v_max', value: 0.004, min: 0, max: 0.02 },
    { name: 'friction', value: 0.0005, min: 0, max: 0.01 },
    { name: 'lag', value: 0.05, min: 0, max: 0.5 },
    { name: 'seek', value: 0.0005, min: 0, max: 0.01 },
    { name: 'v_seek', value: 0.002, min: 0, max: 0.01 },
    { name: 'giveup', value: 0.05, min: 0, max: 0.5 },
    { name: 'die_rate', value: 0.00015, min: 0.00001, max: 0.002 },
    { name: 'stuck_at', value: 0.65, min: 0.3, max: 1 },
  ],
  paramHints: {
    ...NESTED_BUBBLES_4.paramHints,
    v_max: 'Top speed of a dragged window, cells a step: faster than its edge can grow (~0.004) and it leaves its body behind',
    friction: 'How fast a window\'s momentum dies once let go',
    lag: 'How hard a window brakes where its body lags behind its template: it goes only as fast as its body can follow, and stops when blocked',
    v_seek: 'The fastest a window crawls to its target (cells a step): slow enough that its body keeps up',
    stuck_at: 'How far short of its template a window\'s edge must fall (on the template\'s scale, 1 its edge) before it counts as blocked',
    die_rate: 'How fast a window deleted with the Window tool\'s × shrinks away (its remembered size, a share a step): slower, a longer send-off',
    giveup: 'How soon a blocked window gives up on its target: where its edge falls well short of its template (pressed against something), the target comes back towards where it is',
    seek: 'How eagerly a window heads for its target (set with Move): its speed, cells a step, per cell still to go (up to v_max)',
  },
  momentum: { x: 'px', y: 'py', mass: 'one', speed: 0.004 },
  windows: { body: 'b1', core: 0.2, carrier: 'one', min: 'w_min', x: 'X', y: 'Y', tx: 'tx', ty: 'ty', die: 'die',
    // (w 0, inside: at its rest, 1, outside, the new window's spots were cleared before they'd taken)
    seed: { r: 0.0375, set: [['a1', 0.4022], ['b1', 0.3816], ['a3', 0.5], ['b3', [0, 0.5]], ['w', 0]] }, ox: 'ox', oy: 'oy', size: 'ms', ea: 'ea', eb: 'eb', power: 'mn', fill: ['a1', 'b1', 'n'] },
  formula: withFade(NESTED_BUBBLES_4.formula
    // (deleted with the ×: its dying, 0 up to 1 as it goes, its template shrinking to nothing with it (Dan: a final
    // fanfare rather than blinking out), and its memory, gone on past that, fading away, so none's left for another
    // window to pick up and die of)
    .replace('float ha = max(sz*sqrt(asp), w_min);', 'float ha = max(max(sz*sqrt(asp), w_min)*(1.0 - dying), 0.001);')
    .replace('float hb = max(sz/sqrt(asp), w_min);', 'float hb = max(max(sz/sqrt(asp), w_min)*(1.0 - dying), 0.001);')
    .replace('float io = 1.0/max(one, 1e-6);', `float io = 1.0/max(one, 1e-6);
float dying = clamp(die*io, 0.0, 2.0);
float gone = 0.01*step(1.0, dying);
// the window's velocity: its momentum over one (y up, as Push's), and towards its target (tx, ty, also over one:
// where Move put it), the short way round, faster the further it has to go; capped, in X and Y (y down)
float wvx = clamp(px*io, -v_max, v_max);
float wvy = clamp(py*io, -v_max, v_max);
float gx = (tx - ox)*io;
float gy = (ty - oy)*io;
gx = gx - 384.0*floor(gx/384.0 + 0.5);
gy = gy - 384.0*floor(gy/384.0 + 0.5);
float mvx = clamp(wvx + clamp(seek*gx, -v_seek, v_seek), -v_max, v_max);
float mvy = clamp(-wvy + clamp(seek*gy, -v_seek, v_seek), -v_max, v_max);
// (its inside carried along with it: the sub-bubbles, spots and halos ride in it rather than its back eating them and
// its front's sub-bubbles stretching to fill it (Dan: a moved window arrived empty); only where it's known, in it)
float ux = known*in1*mvx;
float uy = -known*in1*mvy;`)
    .replace('delta_a2 = tau*(', 'delta_a2 = (advect_a2(ux, uy) - a2)/timestep + tau*(')
    .replace('delta_b2 = tau*(', 'delta_b2 = (advect_b2(ux, uy) - b2)/timestep + tau*(')
    .replace('delta_a3 = D_a', 'delta_a3 = (advect_a3(ux, uy) - a3)/timestep + D_a')
    .replace('delta_b3 = D_b', 'delta_b3 = (advect_b3(ux, uy) - b3)/timestep + D_b')
    .replace('delta_s = D_s', 'delta_s = (advect_s(ux, uy) - s)/timestep + D_s')
    // its remembered centre moves with it, and its target with its momentum (pushed, it isn't pulled back); where its
    // edge falls short (blocked), the target comes back towards where it is (it can't be sent through a neighbour)
    .replace('delta_ox = Dm', 'delta_ox = one*mvx + Dm')
    .replace('delta_oy = Dm', 'delta_oy = one*mvy + Dm')
    + `
// (where the window's edge falls short of its template, its body not keeping up, there blocked by a neighbour, say, its
// momentum drains: spread through it, the whole window slows, so it goes only as fast as its body can follow, and
// stops when blocked rather than its back retreating to nothing; the edge: in1 on, core not yet)
float lagging = in1*(1.0 - core)*known*smoothstep(0.97, 0.85, fr);
// (and where it falls far short, not just trailing as it moves but held back, its target gives way)
float stuck = in1*(1.0 - core)*known*smoothstep(stuck_at, stuck_at - 0.15, fr);
// (its momentum not drawn inwards: left at its edge, where the brake drains it)
${['px', 'py'].map((q) => windowSpread(q, false).replace(/;$/, ` - (friction + lag*lagging)*${q};`)).join('\n')}
${windowSpread('tx').replace('= Dm', '= one*wvx - giveup*stuck*one*gx + Dm')}
${windowSpread('ty').replace('= Dm', '= -one*wvy - giveup*stuck*one*gy + Dm')}
${windowSpread('die').replace('= Dm', '= one*die_rate*step(1e-12, die) + Dm')}`),
  rest: [...NESTED_BUBBLES_4.rest, 0, 0, 0, 0, 0],
  seed: [...NESTED_BUBBLES_4.seed, null, null, null, null, null],
  seedNoise: [...NESTED_BUBBLES_4.seedNoise, 0, 0, 0, 0, 0],
  initial: [
    ...NESTED_BUBBLES_4.initial.filter((x) => x.shape.type === 'everywhere'),
    ...WINDOWS.flatMap((w) => windowSeed(...w, true)),
  ],
  view: {
    ...NESTED_BUBBLES_4.view,
    custom: [
      ...(NESTED_BUBBLES_4.view.custom ?? []),
      ...Array.from({ length: 5 }, () => ({ on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] })),
    ] as RuleDef['view']['custom'],
  },
};

/**
 * Nested bubbles 6, messengers (Dan: shoot a soliton into a window to change it; and fewer reagents, it's slow): Nested
 * bubbles 5 with messengers, and lighter. A messenger is a Gray-Scott spot (mu, mv) in a layer of its own, carried along
 * at its own velocity (vx, vy), which it keeps by each cell taking its neighbours' velocity weighted by how much spot
 * each holds (carried by advection, the empty cells behind it thinned it to a stop in ~3 cells; lab/msg.ts). Nothing
 * else's chemistry touches it, so it crosses the sea and a window's wall; in a window's core it melts into a faint dye
 * flooded through the whole window (the most of its neighbours there), so every cell gets its payload pay, whatever the
 * window's size, and it fades. The payload: −50 or less sends the window off (its dying started), −1 to −20 sets its
 * squareness to −pay, 1 or more moves it on pay units (384 across the field) the way the messenger was going (its target set from
 * its centre, its crawl held while the dye's there so it's from where it was). Lighter: where each cell is (X, Y) is
 * worked out, not kept, and Push's momentum (px, py) is gone (the Window tool moves windows): 23 reagents, 24 with the
 * messengers' five.
 */
// (parked 2026-12-15, not in the menus yet: movers deliver (40 sent, 40 moved); a rounder dies at a square window's wall
// and a mover's skidded-off half wanders the sea; no Messenger tool yet, lab/nest6.ts fires them)
const NB6_DROP = ['X', 'Y', 'px', 'py'];
const nb6Keep = <T,>(xs: T[]) => xs.filter((_, i) => !NB6_DROP.includes(NESTED_BUBBLES_5.reagents[i]));
export const NESTED_BUBBLES_6: RuleDef = {
  ...NESTED_BUBBLES_5,
  name: 'Nested bubbles 6: messengers',
  description: 'Windows you can send messages to. The Messenger tool fires a spot along a drag; it crosses the sea and '
    + 'a window\'s wall, then melts into a dye that floods the window and tells it what to do: move on so many units the '
    + 'way the messenger was going, take a new squareness (round or boxy), or leave. Otherwise as Nested bubbles 5: '
    + 'shaped windows that crawl where the Window tool sends them, with sub-bubbles inside.',
  reagents: [...nb6Keep(NESTED_BUBBLES_5.reagents), 'mu', 'mv', 'vx', 'vy', 'pay'],
  fixed: undefined,
  momentum: undefined,
  params: [
    ...NESTED_BUBBLES_5.params.filter((q) => q.name !== 'friction' && q.name !== 'lag'),
    { name: 'Fm', value: 0.035, min: 0.01, max: 0.08 },
    { name: 'km', value: 0.066, min: 0.04, max: 0.08 },
    { name: 'eat', value: 0, min: 0, max: 0.5 },
    { name: 'dye', value: 0.03, min: 0.01, max: 0.05 },
    { name: 'dye_fade', value: 0.000015, min: 0.000001, max: 0.0002 },
    { name: 'msg_rate', value: 0.01, min: 0.001, max: 0.1 },
  ],
  paramHints: {
    ...NESTED_BUBBLES_5.paramHints,
    Fm: 'The messengers\' feed (with km: a lone spot that neither divides nor dies)',
    km: 'The messengers\' kill',
    eat: 'How fast a messenger\'s eaten as it crosses into a window (its front melting into the dye meanwhile)',
    dye: 'How strong a messenger\'s dye is as it floods a window (kept faint: stronger, it could start spots in the walls)',
    dye_fade: 'How fast a messenger\'s dye fades from a window: slower, it\'s there longer, telling the window again',
    msg_rate: 'How fast a window takes a message up, where the dye is',
  },
  windows: { ...NESTED_BUBBLES_5.windows!, x: undefined, y: undefined, span: 384 },
  messenger: { body: 'mv', sub: 'mu', vx: 'vx', vy: 'vy', pay: 'pay', r: 5, set: [['mu', 0.5], ['mv', 0.25]], speed: 0.05 },
  formula: `// where this cell is, 384 across the field whatever its size
float X = get_global_id(0)*384.0/get_global_size(0);
float Y = get_global_id(1)*384.0/get_global_size(1);
` + NESTED_BUBBLES_5.formula
    .replace('delta_X = 0.0;\ndelta_Y = 0.0;\n', '')
    .replace('float wvx = clamp(px*io, -v_max, v_max);', 'float wvx = 0.0;')
    .replace('float wvy = clamp(py*io, -v_max, v_max);', 'float wvy = 0.0;')
    .replace(/\/\/ \(where the window's edge falls short of its template, its body[\s\S]*?\n(?=\/\/ \(and where it falls far short)/, '')
    .replace(/\/\/ \(its momentum not drawn inwards[^\n]*\n/, '')
    .replace(/^delta_p[xy] = .*\n/gm, '')
    .replace('float gone = 0.01*step(1.0, dying);', `float gone = 0.01*step(1.0, dying);
// a messenger's message, where its dye is in the window's core: pay −50 or less, send the window off; −1 to −20, its
// squareness −pay; 1 or more, move on pay units the way the messenger went (its crawl held meanwhile, so it's from where
// it was); 0, nothing
float msg = known*smoothstep(0.2, 0.3, b1)*smoothstep(0.004, 0.012, -mv);
float m_die = msg*step(50.0, -pay);
float m_shape = msg*step(0.5, -pay)*(1.0 - step(50.0, -pay));
float m_move = msg*step(0.5, pay);
float m_len = sqrt(vx*vx + vy*vy) + 1e-9;`)
    .replace('float mvx = clamp(', 'float mvx = (1.0 - m_move)*clamp(')
    .replace('float mvy = clamp(', 'float mvy = (1.0 - m_move)*clamp(')
    .replace('delta_tx = -gone*tx + ', 'delta_tx = -gone*tx + msg_rate*m_move*(one*(ox*io + pay*vx/m_len) - tx) + ')
    .replace('delta_ty = -gone*ty + ', 'delta_ty = -gone*ty + msg_rate*m_move*(one*(oy*io + pay*vy/m_len) - ty) + ')
    .replace('delta_mn = -gone*mn + ', 'delta_mn = -gone*mn + msg_rate*m_shape*(-pay*one - mn) + ')
    .replace('delta_die = -gone*die + ', 'delta_die = -gone*die + 0.0001*m_die*one + ')
    + `
// the messengers: a spot (mu, mv) carried along at its own velocity (vx, vy: cells a step, y down) through the sea and
// the windows' walls, its own layer; in a window's core it melts into a faint dye, flooded through the window (the
// most of its neighbours there, held to dye) and fading. The dye's held as a negative mv: seeping into the wall, it
// only dies away there. Its substrate's left to its own chemistry everywhere (topped up to 1 in the core, the spot
// at the window's edge was fed so well it ran round the rim as a ring, then broke into spots that divided)
float m_in = smoothstep(0.02, 0.08, mv)*(1.0 - core);
float m_m = max(mv, 0.0);
// (the spot spread only by its positive neighbours: the dye, negative, drained a spot reaching the window and it died at
// the wall or skidded off)
float m_lap = max(east_mv, 0.0) + max(west_mv, 0.0) + max(north_mv, 0.0) + max(south_mv, 0.0) - 4.0*m_m;
float m_ux = vx*m_in;
float m_uy = -vy*m_in;
// (the strongest neighbour inside the core, and its velocity and payload with it: so the dye arrives with its payload,
// never a step ahead of it, read as some other message)
float m_bm = abs(mv);
float m_bx = vx;
float m_by = vy;
float m_bp = pay;
float m_ge = smoothstep(0.2, 0.3, east_b1)*abs(east_mv);
float m_se = step(m_bm, m_ge);
m_bm = mix(m_bm, m_ge, m_se);
m_bx = mix(m_bx, east_vx, m_se);
m_by = mix(m_by, east_vy, m_se);
m_bp = mix(m_bp, east_pay, m_se);
float m_gw = smoothstep(0.2, 0.3, west_b1)*abs(west_mv);
float m_sw = step(m_bm, m_gw);
m_bm = mix(m_bm, m_gw, m_sw);
m_bx = mix(m_bx, west_vx, m_sw);
m_by = mix(m_by, west_vy, m_sw);
m_bp = mix(m_bp, west_pay, m_sw);
float m_gn = smoothstep(0.2, 0.3, north_b1)*abs(north_mv);
float m_sn = step(m_bm, m_gn);
m_bm = mix(m_bm, m_gn, m_sn);
m_bx = mix(m_bx, north_vx, m_sn);
m_by = mix(m_by, north_vy, m_sn);
m_bp = mix(m_bp, north_pay, m_sn);
float m_gs = smoothstep(0.2, 0.3, south_b1)*abs(south_mv);
float m_ss = step(m_bm, m_gs);
m_bm = mix(m_bm, m_gs, m_ss);
m_bx = mix(m_bx, south_vx, m_ss);
m_by = mix(m_by, south_vy, m_ss);
m_bp = mix(m_bp, south_pay, m_ss);
delta_mu = (advect_mu(m_ux, m_uy) - mu)/timestep + 0.2*laplacian_mu - mu*m_m*m_m + Fm*(1.0 - mu);
delta_mv = (1.0 - core)*((advect_mv(m_ux, m_uy) - mv)/timestep + 0.1*m_lap + mu*mv*mv - (Fm + km + eat*smoothstep(0.02, 0.1, b1))*mv) + core*((-min(m_bm, dye) - mv)/timestep + min(dye_fade, -mv));
// its velocity and payload: outside, each cell takes its own and its neighbours', weighted by how much messenger each
// holds (empty cells weigh nothing, so none thin it; cells it moves into take it up), faded slowly where there's none;
// in a core, the strongest neighbour's
float m_W = m_m + max(east_mv, 0.0) + max(west_mv, 0.0) + max(north_mv, 0.0) + max(south_mv, 0.0) + 1e-6;
float m_on = smoothstep(0.0005, 0.005, m_W);
${[['vx', 'm_bx'], ['vy', 'm_by'], ['pay', 'm_bp']].map(([q, b]) => `delta_${q} = (1.0 - core)*(m_on*0.5*((m_m*${q} + max(east_mv, 0.0)*east_${q} + max(west_mv, 0.0)*west_${q} + max(north_mv, 0.0)*north_${q} + max(south_mv, 0.0)*south_${q})/m_W - ${q}) - 0.01*(1.0 - m_on)*${q}) + core*(${b} - ${q})/timestep;`).join('\n')}`,
  rest: [...nb6Keep(NESTED_BUBBLES_5.rest), 1, 0, 0, 0, 0],
  seed: [...nb6Keep(NESTED_BUBBLES_5.seed), null, null, null, null, null],
  seedNoise: [...nb6Keep(NESTED_BUBBLES_5.seedNoise), 0, 0, 0, 0, 0],
  initial: [
    ...NESTED_BUBBLES_5.initial.filter((x) => !NB6_DROP.includes(x.chem)),
    { chem: 'mu', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
  ],
  view: {
    ...NESTED_BUBBLES_5.view,
    // (the messengers magenta)
    custom: [
      ...nb6Keep(NESTED_BUBBLES_5.view.custom ?? []),
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
      { on: true, low: 0, high: 0.3, power: 1, color: [0.9, 0.2, 0.7] },
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
      { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] },
    ] as RuleDef['view']['custom'],
  },
};

/**
 * Phase-field Bubbles 2 (three kinds): each bubble is a region of phase φ = 1 in a sea of φ = 0, its edge an Allen-Cahn interface. That
 * interface moves by its own curvature (bulges pulled back, dents pushed out), so a membrane stays smooth and round rather
 * than buckling. Each holds content m, spread inside and held in (its diffusion gated by φ, conservatively); the content's
 * concentration over a target pushes the edge out (osmotic), against the curvature's surface tension pulling it in. A
 * bubble grows until its content is diluted down near target, so its size follows its content. A single φ can't keep
 * neighbours apart (once their faint tails touch, the gap fills in), so there are three kinds, φ1-3, each pushed out where
 * another is: different kinds dock, while two of the same kind that meet merge.
 */
export const PF_BUBBLES: RuleDef = {
  name: 'Phase-field Bubbles 2 (three kinds)',
  description: 'Bubbles as phase fields: φ is 1 inside, 0 outside, and its edge moves by its own curvature (so it smooths '
    + 'bulges and dents rather than buckling) and by the pressure of the content m inside (its excess over target). A bubble '
    + 'grows until its content is diluted to near target, so its size follows its content. Three kinds (φ1-3), each pushed out '
    + 'where another is: neighbours of different kinds dock into a foam, two of the same kind merge. Seed paints a kind-1 '
    + 'bubble (content 3); Paint can set phi2 or phi3 and its m.',
  reagents: ['phi1', 'phi2', 'phi3', 'm1', 'm2', 'm3', 'g1', 'g2', 'g3', 'gm1', 'gm2', 'gm3'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.2, min: 0, max: 0.24 },
    { name: 'well', value: 0.05, min: 0.005, max: 0.2 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'repel', value: 0.1, min: 0, max: 1 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content spreads inside a bubble',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    repel: 'How hard bubbles of different kinds push each other back where they overlap',
  },
  paintable: [],
  formula: `// three kinds of bubble (phases 1-3; a foam can be coloured with three so no two neighbours match), each with its content
// for each: the drive at its edge, its content's pressure (excess over target), capped so the double well keeps two phases
float lambda1 = clamp(pressure*(m1 - target), -0.45, 0.45);
float lambda2 = clamp(pressure*(m2 - target), -0.45, 0.45);
float lambda3 = clamp(pressure*(m3 - target), -0.45, 0.45);
// Allen-Cahn: diffusion and a double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature, so
// bulges are pulled back and dents pushed out (no buckling); lambda tilts the well, moving it out (lambda > 0) or in. Where
// two kinds overlap each is pushed out (repel), so neighbours dock against each other and never merge
delta_phi1 = D_phi*laplacian_phi1 + well*phi1*(1.0 - phi1)*(phi1 - 0.5 + lambda1) - repel*phi1*(phi2*phi2 + phi3*phi3);
delta_phi2 = D_phi*laplacian_phi2 + well*phi2*(1.0 - phi2)*(phi2 - 0.5 + lambda2) - repel*phi2*(phi1*phi1 + phi3*phi3);
delta_phi3 = D_phi*laplacian_phi3 + well*phi3*(1.0 - phi3)*(phi3 - 0.5 + lambda3) - repel*phi3*(phi1*phi1 + phi2*phi2);
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (exactly 0 below 0.3, so phi's faint
// tail outside doesn't let it seep away), written as (lap(g m) + g lap m - m lap g)/2, which sums to zero over the grid
// (no content made or lost)
delta_m1 = D_m*0.5*(laplacian_gm1 + g1*laplacian_m1 - m1*laplacian_g1);
delta_m2 = D_m*0.5*(laplacian_gm2 + g2*laplacian_m2 - m2*laplacian_g2);
delta_m3 = D_m*0.5*(laplacian_gm3 + g3*laplacian_m3 - m3*laplacian_g3);
delta_g1 = (smoothstep(0.3, 0.7, phi1) - g1)/timestep;
delta_g2 = (smoothstep(0.3, 0.7, phi2) - g2)/timestep;
delta_g3 = (smoothstep(0.3, 0.7, phi3) - g3)/timestep;
delta_gm1 = (g1*m1 - gm1)/timestep;
delta_gm2 = (g2*m2 - gm2)/timestep;
delta_gm3 = (g3*m3 - gm3)/timestep;`,
  rest: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, null, null, 3, null, null, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [],
  // custom colours: the three kinds as coral, green and blue; content and the helper fields off
  view: {
    reagent: 'phi1', low: 0, high: 1, palette: 7, customContrast: 1.1, customSaturation: 1, customGamma: 1,
    custom: [[1, 0.42, 0.35], [0.4, 0.85, 0.35], [0.35, 0.55, 1]].map((color) => ({ on: true, low: 0, high: 1, power: 1, color }))
      .concat(Array.from({ length: 9 }, () => ({ on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] }))) as RuleDef['view']['custom'],
  },
};

/**
 * Phase-field Bubbles 1 (one phase): the first phase-field version, kept to compare. One phase φ for every bubble, its edge
 * an Allen-Cahn interface moving by its curvature (no buckling) and pushed out by its content's pressure; content m held in
 * by a smooth step in φ. Neighbours are meant to be kept apart by h, a short blur of φ that sits above φ in a narrow gap
 * between two bubbles, pushing both edges back; but once their faint tails touch the gap fills in and they merge (version
 * 2 fixes that with three kinds).
 */
export const PF_BUBBLES_1: RuleDef = {
  name: 'Phase-field Bubbles 1 (one phase)',
  description: 'The first phase-field bubbles, kept to compare: one phase φ for all bubbles, 1 inside and 0 outside, its edge '
    + 'moving by its own curvature (so it smooths bulges rather than buckling) and by the pressure of the content m inside. A '
    + 'lone bubble settles at a size its content sets; but two that meet merge (the gap push, repel, isn\'t enough). Seed '
    + 'paints a bubble (content 3). View mem (the membrane) tinted by m.',
  reagents: ['phi', 'm', 'h', 'g', 'gm', 'mem'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.2, min: 0, max: 0.24 },
    { name: 'well', value: 0.05, min: 0.005, max: 0.2 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_h', value: 0.2, min: 0, max: 0.24 },
    { name: 'h_decay', value: 0.02, min: 0.002, max: 0.5 },
    { name: 'repel', value: 2, min: 0, max: 8 },
    { name: 'gap_margin', value: 0.08, min: 0, max: 0.5 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content spreads inside a bubble',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_h: 'How far the blur h, used to spot gaps between bubbles, spreads',
    h_decay: 'How fast the blur h follows phi; lower makes it spread wider and respond slower',
    repel: 'How hard a narrow gap between two bubbles pushes both edges back',
    gap_margin: 'How far h must sit above phi before a gap pushes back; raise it to act only in tighter gaps',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure out (its excess over target), crowding in: in a narrow gap between two
// bubbles the blur h sits well above phi (at a lone edge, or inside, it tracks phi); capped so the double well always keeps
// two phases
float lambda = clamp(pressure*(m - target) - repel*max(h - phi - gap_margin, 0.0), -0.45, 0.45);
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (exactly 0 below 0.3, so phi's
// faint tail outside doesn't let it seep away), written as (lap(g m) + g lap m - m lap g)/2, which sums to zero over the
// grid (no content made or lost)
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g);
// h: phi blurred over a few cells (relaxes to the local phi, spreads); a narrow gap between two bubbles stays high
delta_h = D_h*laplacian_h + h_decay*(phi - h);
delta_g = (smoothstep(0.3, 0.7, phi) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
// the membrane, for the view: where phi crosses
delta_mem = (4.0*phi*(1.0 - phi) - mem)/timestep;`,
  rest: [0, 0, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0],
  initial: [],
  view: { reagent: 'mem', low: 0, high: 1, tint: 'm' },
};

/**
 * Phase-field Bubbles 3 (islands stay islands): one phase φ as in version 1, aiming for no two islands ever joining, whatever
 * they are (two bubbles meeting, or the halves of one that's been cut). The halves of a cut stay two; bubbles still growing
 * fast into each other can still merge (the blur h, taking ~50 steps to respond, lags a fast front). Version 1's gap push only tilted the double well, which is
 * weak beside diffusion, and its edges were about 10 cells wide, so two within about 12 cells filled the gap between them
 * even with nothing pushing. Here the edge is sharper (a stronger well, less diffusion: about 4 cells, so gaps of 8 hold
 * by themselves; any sharper and it pins to the grid, bubbles staying rectangles), and a gap is drained directly: outside (φ low) where the blur h is above a half, which only happens
 * where edges face each other, φ is pulled down at a rate beating diffusion, so the gap holds and the bubbles dock.
 */
export const PF_BUBBLES_3: RuleDef = {
  name: 'Phase-field Bubbles 3 (islands stay islands)',
  description: 'Bubbles as one phase field φ (1 inside, 0 outside), whose edges move by their own curvature (smoothing '
    + 'bulges rather than buckling) and by the pressure of the content m inside (its excess over target), so a bubble\'s '
    + 'size follows its content. Where two edges face each other across a narrow gap, the gap is drained (drain), so '
    + 'a bubble cut in two (Erase across it) stays two, each rounding up at the size its half of the content sets, docked '
    + 'along a flat wall. Work in progress: bubbles still growing fast into each other can still merge. Seed paints a '
    + 'bubble (content 3). View mem (the membrane) tinted by m.',
  reagents: ['phi', 'm', 'h', 'g', 'gm', 'mphi', 'mem'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_h', value: 0.2, min: 0, max: 0.24 },
    { name: 'h_decay', value: 0.02, min: 0.002, max: 0.5 },
    { name: 'drain', value: 6, min: 0, max: 12 },
    { name: 'gap_margin', value: 0.05, min: 0, max: 0.5 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content spreads inside a bubble',
    m_inward: 'How strongly content is drawn in with a retreating edge, so a shrinking bubble keeps it',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_h: 'How far the blur h, used to spot gaps between bubbles, spreads',
    h_decay: 'How fast the blur h follows phi; lower makes it spread wider and respond slower',
    drain: 'How fast a narrow gap between facing edges is emptied, keeping islands apart',
    gap_margin: 'How far h must sit above a half before a gap is drained; raise it to drain only tighter gaps',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure out (its excess over target), capped so the double well keeps two phases
float lambda = clamp(pressure*(m - target), -0.45, 0.45);
// a gap: outside (phi low) yet the blur h above a half: only where edges face each other across it does h add up past
// a half outside them (at a lone edge h reaches a half only at the edge itself); none at all where phi is over a half,
// so it can't eat into a bubble (where h is near 1 too)
float gap = max(h - 0.5 - gap_margin, 0.0)*(1.0 - smoothstep(0.1, 0.5, phi));
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in; and a gap is drained directly (not through the well, which
// diffusion from both sides would beat), so islands never join
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda) - drain*gap*phi;
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (exactly 0 below 0.3, so phi's
// faint tail outside doesn't let it seep away), written as (lap(g m) + g lap m - m lap g)/2, which sums to zero over the
// grid (no content made or lost)
// and drawn up phi's slope (flux m_inward m grad phi, as (lap(m phi) - phi lap m + m lap phi)/2, also summing to zero),
// so content at a retreating edge goes in with it rather than being stranded outside (which drained a shrinking
// bubble, so it shrank further, until it was gone)
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
// h: phi blurred over a few cells (relaxes to the local phi, spreads); a narrow gap between two bubbles stays high
delta_h = D_h*laplacian_h + h_decay*(phi - h);
delta_g = (smoothstep(0.3, 0.7, phi) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// the membrane, for the view: where phi crosses
delta_mem = (4.0*phi*(1.0 - phi) - mem)/timestep;`,
  rest: [0, 0, 0, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0],
  initial: [],
  view: { reagent: 'mem', low: 0, high: 1, tint: 'm' },
};

/**
 * Phase-field Bubbles 4 (substrate): version 3's phase field and content, with Gray-Scott's way of keeping membranes apart in
 * place of a gap detector. Bubbles eat a substrate u, fed in from outside, and an edge needs substrate to advance: where it
 * runs short of a lone edge's share (u_edge) the edge is held back. Between two bubbles facing each other the substrate is
 * eaten from both sides, so both edges are held back across the gap, the edges themselves feeling it, not just the gap's
 * middle (version 3's drain acted only there, too late: the edges, still pushed out by full content pressure, ran together).
 * Measured: area in proportion to content (3, 6, 12 from one stamp: 3389, 6877, 13841 cells); a cut bubble stays two; 23
 * stamped bubbles end as 22, round and apart. Starve harder (8) and the bubbles finger and break up (the diffusion-limited
 * growth that makes Gray-Scott membranes buckle); cram them (content 8 in the foam) and pressure wins, merging them.
 */
export const PF_BUBBLES_4: RuleDef = {
  name: 'Phase-field Bubbles 4 (substrate)',
  description: 'Bubbles as one phase field φ (1 inside, 0 outside), whose edges move by their own curvature (smoothing '
    + 'bulges rather than buckling) and by the pressure of the content m inside, so size follows content. As in Gray-Scott, '
    + 'bubbles eat a substrate u fed in from outside, and an edge needs substrate to advance: between two bubbles it\'s '
    + 'eaten from both sides, holding both edges back, so neighbours keep a gap rather than merging, and a bubble cut in two '
    + '(Erase across it) stays two. Work in progress: crammed (lots of content) they still merge. Seed paints a bubble '
    + '(content 3). View mem (the membrane) tinted by m; u shows the substrate.',
  reagents: ['phi', 'm', 'u', 'g', 'gm', 'mphi', 'mem'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_u', value: 0.2, min: 0, max: 0.24 },
    { name: 'u_feed', value: 0.01, min: 0.001, max: 0.1 },
    { name: 'u_eat', value: 0.3, min: 0, max: 1 },
    { name: 'u_edge', value: 0.15, min: 0, max: 1 },
    { name: 'starve', value: 3, min: 0, max: 20 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content spreads inside a bubble',
    m_inward: 'How strongly content is drawn in with a retreating edge, so a shrinking bubble keeps it',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_u: 'How fast the substrate spreads',
    u_feed: 'How fast substrate is fed back toward 1 everywhere',
    u_eat: 'How fast bubbles eat the substrate inside them',
    u_edge: 'Substrate an edge needs to advance freely; below this the edge is held back',
    starve: 'How hard an edge short of substrate is held back; higher keeps neighbours further apart',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure out (its excess over target); held back where the substrate is short of a lone
// edge's share (between two bubbles, eaten from both sides); capped so the double well keeps two phases
float lambda = clamp(pressure*(m - target) - starve*max(u_edge - u, 0.0), -0.45, 0.45);
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
// the substrate: fed toward 1, eaten inside bubbles, spreading
delta_u = D_u*laplacian_u + u_feed*(1.0 - u) - u_eat*phi*u;
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (0 below 0.02: open a little into
// the edge's outer tail, so the inward pull below has diffusion to damp it there, else it rings into a checkerboard), as
// (lap(g m) + g lap m - m lap g)/2, which sums to zero over the grid; and drawn up phi's slope (flux m_inward m grad phi,
// as (lap(m phi) - phi lap m + m lap phi)/2, also summing to zero), so content at a retreating edge goes in with it
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
delta_g = (smoothstep(0.02, 0.5, phi) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// the membrane, for the view: where phi crosses
delta_mem = (4.0*phi*(1.0 - phi) - mem)/timestep;`,
  rest: [0, 0, 1, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0],
  initial: [{ chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } }],
  view: { reagent: 'mem', low: 0, high: 1, tint: 'm' },
};

/**
 * Phase-field Bubbles 5 (fed pressure): version 4, with the content's outward push needing substrate too. In version 4 a
 * crammed bubble's pressure beat the starving and neighbours merged; here the push out is scaled by the substrate at the
 * edge (u over u_supply, up to 1), so an edge facing a neighbour across a depleted gap can't be pushed into it however
 * crammed the bubble. Pulling in (pressure below target) is never held back.
 */
export const PF_BUBBLES_5: RuleDef = {
  name: 'Phase-field Bubbles 5 (fed pressure)',
  description: 'Bubbles as one phase field φ (1 inside, 0 outside), whose edges move by their own curvature (smoothing '
    + 'bulges rather than buckling) and by the pressure of the content m inside, so size follows content. As in Gray-Scott, '
    + 'bubbles eat a substrate u fed in from outside, and an edge needs substrate to advance: between two bubbles it\'s '
    + 'eaten from both sides, holding both edges back; and the content\'s push out needs substrate too, so even crammed '
    + 'bubbles can\'t be pushed into each other: neighbours keep a gap rather than merging, and a bubble cut in two '
    + '(Erase across it) stays two. Seed paints a bubble '
    + '(content 3). View mem (the membrane) tinted by m; u shows the substrate.',
  reagents: ['phi', 'm', 'u', 'g', 'gm', 'mphi', 'mem'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_u', value: 0.2, min: 0, max: 0.24 },
    { name: 'u_feed', value: 0.01, min: 0.001, max: 0.1 },
    { name: 'u_eat', value: 0.3, min: 0, max: 1 },
    { name: 'u_edge', value: 0.15, min: 0, max: 1 },
    { name: 'starve', value: 3, min: 0, max: 20 },
    { name: 'u_supply', value: 0.3, min: 0.01, max: 1 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content spreads inside a bubble',
    m_inward: 'How strongly content is drawn in with a retreating edge, so a shrinking bubble keeps it',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_u: 'How fast the substrate spreads',
    u_feed: 'How fast substrate is fed back toward 1 everywhere',
    u_eat: 'How fast bubbles eat the substrate inside them',
    u_edge: 'Substrate an edge needs to advance freely; below this the edge is held back',
    starve: 'How hard an edge short of substrate is held back; higher keeps neighbours further apart',
    u_supply: 'Substrate needed for content to push the edge out at full strength; less substrate pushes less',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure (its excess over target), its push out scaled by the substrate there (u over
// u_supply, up to 1: no pushing into a depleted gap, however crammed), its pull in never held back; held back further
// where the substrate is short of a lone edge's share (between two bubbles, eaten from both sides); capped so the double
// well keeps two phases. Content pushes only where phi is already an edge (over 0.1): the little that seeps into phi's faint
// tail outside would otherwise grow specks there
float P = pressure*(m - target)*smoothstep(0.05, 0.15, phi);
float lambda = clamp(max(P, 0.0)*min(u/u_supply, 1.0) + min(P, 0.0) - starve*max(u_edge - u, 0.0), -0.45, 0.45);
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
// the substrate: fed toward 1, eaten inside bubbles, spreading
delta_u = D_u*laplacian_u + u_feed*(1.0 - u) - u_eat*phi*u;
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (0 below 0.02: open a little into
// the edge's outer tail, so the inward pull below has diffusion to damp it there, else it rings into a checkerboard), as
// (lap(g m) + g lap m - m lap g)/2, which sums to zero over the grid; and drawn up phi's slope (flux m_inward m grad phi,
// as (lap(m phi) - phi lap m + m lap phi)/2, also summing to zero), so content at a retreating edge goes in with it
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
delta_g = (smoothstep(0.02, 0.5, phi) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// the membrane, for the view: where phi crosses
delta_mem = (4.0*phi*(1.0 - phi) - mem)/timestep;`,
  rest: [0, 0, 1, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0],
  initial: [{ chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } }],
  view: { reagent: 'mem', low: 0, high: 1, tint: 'm' },
};

/**
 * Phase-field Bubbles 6 (lava lamp): version 5's bubbles, each also carrying heat T, held in and spread evenly like its
 * content (so a bubble has one temperature, and its heat goes where it goes). Warm bubbles rise and cool ones sink: φ is
 * moved by tilting its edge out where it faces the way it's going and in where it faces away (buoy·T), its content and
 * heat following (they spread into the cells it opens and are drawn in from those it leaves). The environment, warmth (static, paintable), heats a bubble where it's
 * positive and cools it where it's negative, and heat leaks away slowly everywhere: a heater at the bottom, a cooler at
 * the top, and bubbles rise, cool, sink, warm, and rise again. A moving bubble's front starves as it nears another (the
 * substrate between them eaten from both sides), so they bump rather than merge.
 * Work in progress: warm bubbles rise, but deform into cups as they go and leave faint trails. Found on the way: carrying φ
 * by advection rippled ahead of the sharp edge and the well grew the ripples into droplets (hence the edge tilt); heating
 * faster than heat mixes through a bubble (~4500 steps across 30 cells) pulls its warm part away from the rest.
 */
export const PF_BUBBLES_6: RuleDef = {
  name: 'Phase-field Bubbles 6 (lava lamp)',
  description: 'A lava lamp of bubbles. Each carries heat T (one temperature per bubble) and is buoyant: warm ones rise, '
    + 'cool ones sink (buoy; gravity along gx, gy, y up: (0, −1) is down). Warmth (paintable) heats a bubble where it\'s positive and cools it '
    + 'where negative, and heat leaks away slowly (T_leak): with a heater at the bottom and a cooler at the top they '
    + 'circulate. Work in progress: rising bubbles deform into cups and leave faint trails. As in version 5: bubbles as one phase field φ (1 inside, 0 outside), whose edges move by their own curvature (smoothing '
    + 'bulges rather than buckling) and by the pressure of the content m inside, so size follows content. As in Gray-Scott, '
    + 'bubbles eat a substrate u fed in from outside, and an edge needs substrate to advance: between two bubbles it\'s '
    + 'eaten from both sides, holding both edges back; and the content\'s push out needs substrate too, so even crammed '
    + 'bubbles can\'t be pushed into each other: neighbours keep a gap rather than merging, and a bubble cut in two '
    + '(Erase across it) stays two. Seed paints a bubble '
    + '(content 3). View mem (the membrane) tinted by m; u shows the substrate.',
  reagents: ['phi', 'm', 'u', 'g', 'gm', 'mphi', 'mem', 'T', 'gT', 'Tphi', 'warmth'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_u', value: 0.2, min: 0, max: 0.24 },
    { name: 'u_feed', value: 0.01, min: 0.001, max: 0.1 },
    { name: 'u_eat', value: 0.3, min: 0, max: 1 },
    { name: 'u_edge', value: 0.15, min: 0, max: 1 },
    { name: 'starve', value: 3, min: 0, max: 20 },
    { name: 'u_supply', value: 0.3, min: 0.01, max: 1 },
    { name: 'buoy', value: 0.3, min: 0, max: 0.45 },
    { name: 'gx', value: 0, min: -1, max: 1 },
    { name: 'gy', value: -1, min: -1, max: 1 },
    { name: 'heat', value: 0.0003, min: 0, max: 0.005 },
    { name: 'T_leak', value: 0.00003, min: 0, max: 0.001 },
    { name: 'T_max', value: 1, min: 0.1, max: 4 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content and heat spread inside a bubble',
    m_inward: 'How strongly content and heat are drawn in with a retreating edge, so a shrinking bubble keeps them',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_u: 'How fast the substrate spreads',
    u_feed: 'How fast substrate is fed back toward 1 everywhere',
    u_eat: 'How fast bubbles eat the substrate inside them',
    u_edge: 'Substrate an edge needs to advance freely; below this the edge is held back',
    starve: 'How hard an edge short of substrate is held back; higher keeps neighbours further apart',
    u_supply: 'Substrate needed for content to push the edge out at full strength; less substrate pushes less',
    buoy: 'How strongly warm bubbles rise and cool ones sink',
    gx: 'Sideways part of gravity\'s direction',
    gy: 'Up-down part of gravity\'s direction; -1 is down',
    heat: 'How fast painted warmth heats a bubble (or cools it, where warmth is negative)',
    T_leak: 'How fast a bubble\'s heat fades back toward neutral',
    T_max: 'Caps the temperature that drives buoyancy, so hotter bubbles don\'t move faster',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure (its excess over target), its push out scaled by the substrate there (u over
// u_supply, up to 1: no pushing into a depleted gap, however crammed), its pull in never held back; held back further
// where the substrate is short of a lone edge's share (between two bubbles, eaten from both sides); capped so the double
// well keeps two phases. Content pushes only where phi is already an edge (over 0.1): the little that seeps into phi's faint
// tail outside would otherwise grow specks there
float P = pressure*(m - target)*smoothstep(0.05, 0.15, phi);
// And buoyancy moves the edge: tilted out where it faces the way the bubble's going (warm: against gravity gx, gy, y up
// as the gradients, so (0, -1) is down; cool: with it), in where it faces away: the front grows, the back shrinks, so
// the bubble moves, its edge keeping its shape (carrying phi along instead rippled ahead of a sharp edge, and the well
// grew the ripples into droplets). Where it faces: grad phi points in, so -grad phi/|grad phi| is the outward normal.
float Tb = clamp(T, -T_max, T_max);
float gl = sqrt(x_gradient_phi*x_gradient_phi + y_gradient_phi*y_gradient_phi);
// (only on the edge proper, phi over 0.1: in its faint tail the direction is noise, and the push grew droplets there)
float facing = -(x_gradient_phi*(-gx) + y_gradient_phi*(-gy))/max(gl, 0.02)*smoothstep(0.05, 0.15, phi);
float lambda = clamp(max(P, 0.0)*min(u/u_supply, 1.0) + min(P, 0.0) - starve*max(u_edge - u, 0.0) + buoy*Tb*facing, -0.45, 0.45);
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
// the substrate: fed toward 1, eaten inside bubbles, spreading
delta_u = D_u*laplacian_u + u_feed*(1.0 - u) - u_eat*phi*u;
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (0 below 0.02: open a little into
// the edge's outer tail, so the inward pull below has diffusion to damp it there, else it rings into a checkerboard), as
// (lap(g m) + g lap m - m lap g)/2, which sums to zero over the grid; and drawn up phi's slope (flux m_inward m grad phi,
// as (lap(m phi) - phi lap m + m lap phi)/2, also summing to zero), so content at a retreating edge goes in with it
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
delta_g = (smoothstep(0.02, 0.5, phi) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// the membrane, for the view: where phi crosses
delta_mem = (4.0*phi*(1.0 - phi) - mem)/timestep;
// heat: spread inside and pulled in at a retreating edge, as content; heated or cooled by the warmth where the bubble is,
// leaking slowly toward 0 (neutral, neither rising nor sinking)
delta_T = D_m*0.5*(laplacian_gT + g*laplacian_T - T*laplacian_g) - m_inward*0.5*(laplacian_Tphi - phi*laplacian_T + T*laplacian_phi) + g*(heat*warmth - T_leak*T);
delta_gT = (g*T - gT)/timestep;
delta_Tphi = (T*phi - Tphi)/timestep;
// the environment: still, as painted
delta_warmth = 0.0;`,
  rest: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [{ chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } }],
  view: { reagent: 'phi', low: 0, high: 1, tint: 'T', customOff: ['Tphi', 'warmth'] },
};

/**
 * Phase-field Bubbles 7 (lava lamp, even heating): version 6, with the warmth heating or cooling only a bubble's solid inside
 * (φ over a half), its heat spreading out to the edge from there. In version 6 it acted out into the edge's faint tail too,
 * where heat mixes slowest: tail cells overheated (or overcooled), were pushed hardest, and budded off as dots.
 */
export const PF_BUBBLES_7: RuleDef = {
  name: 'Phase-field Bubbles 7 (lava lamp, even heating)',
  description: 'A lava lamp of bubbles. Each carries heat T (one temperature per bubble) and is buoyant: warm ones rise, '
    + 'cool ones sink (buoy; gravity along gx, gy, y up: (0, −1) is down). Warmth (paintable) heats a bubble where it\'s positive and cools it '
    + 'where negative, and heat leaks away slowly (T_leak): with a heater at the bottom and a cooler at the top they '
    + 'circulate. Work in progress: rising bubbles deform into cups and leave faint trails. As in version 5: bubbles as one phase field φ (1 inside, 0 outside), whose edges move by their own curvature (smoothing '
    + 'bulges rather than buckling) and by the pressure of the content m inside, so size follows content. As in Gray-Scott, '
    + 'bubbles eat a substrate u fed in from outside, and an edge needs substrate to advance: between two bubbles it\'s '
    + 'eaten from both sides, holding both edges back; and the content\'s push out needs substrate too, so even crammed '
    + 'bubbles can\'t be pushed into each other: neighbours keep a gap rather than merging, and a bubble cut in two '
    + '(Erase across it) stays two. Seed paints a bubble '
    + '(content 3). View mem (the membrane) tinted by m; u shows the substrate.',
  reagents: ['phi', 'm', 'u', 'g', 'gm', 'mphi', 'mem', 'T', 'gT', 'Tphi', 'warmth'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_u', value: 0.2, min: 0, max: 0.24 },
    { name: 'u_feed', value: 0.01, min: 0.001, max: 0.1 },
    { name: 'u_eat', value: 0.3, min: 0, max: 1 },
    { name: 'u_edge', value: 0.15, min: 0, max: 1 },
    { name: 'starve', value: 3, min: 0, max: 20 },
    { name: 'u_supply', value: 0.3, min: 0.01, max: 1 },
    { name: 'buoy', value: 0.3, min: 0, max: 0.45 },
    { name: 'gx', value: 0, min: -1, max: 1 },
    { name: 'gy', value: -1, min: -1, max: 1 },
    { name: 'heat', value: 0.0003, min: 0, max: 0.005 },
    { name: 'T_leak', value: 0.00003, min: 0, max: 0.001 },
    { name: 'T_max', value: 1, min: 0.1, max: 4 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content and heat spread inside a bubble',
    m_inward: 'How strongly content and heat are drawn in with a retreating edge, so a shrinking bubble keeps them',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_u: 'How fast the substrate spreads',
    u_feed: 'How fast substrate is fed back toward 1 everywhere',
    u_eat: 'How fast bubbles eat the substrate inside them',
    u_edge: 'Substrate an edge needs to advance freely; below this the edge is held back',
    starve: 'How hard an edge short of substrate is held back; higher keeps neighbours further apart',
    u_supply: 'Substrate needed for content to push the edge out at full strength; less substrate pushes less',
    buoy: 'How strongly warm bubbles rise and cool ones sink',
    gx: 'Sideways part of gravity\'s direction',
    gy: 'Up-down part of gravity\'s direction; -1 is down',
    heat: 'How fast painted warmth heats a bubble (or cools it, where warmth is negative)',
    T_leak: 'How fast a bubble\'s heat fades back toward neutral',
    T_max: 'Caps the temperature that drives buoyancy, so hotter bubbles don\'t move faster',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure (its excess over target), its push out scaled by the substrate there (u over
// u_supply, up to 1: no pushing into a depleted gap, however crammed), its pull in never held back; held back further
// where the substrate is short of a lone edge's share (between two bubbles, eaten from both sides); capped so the double
// well keeps two phases. Content pushes only where phi is already an edge (over 0.1): the little that seeps into phi's faint
// tail outside would otherwise grow specks there
float P = pressure*(m - target)*smoothstep(0.05, 0.15, phi);
// And buoyancy moves the edge: tilted out where it faces the way the bubble's going (warm: against gravity gx, gy, y up
// as the gradients, so (0, -1) is down; cool: with it), in where it faces away: the front grows, the back shrinks, so
// the bubble moves, its edge keeping its shape (carrying phi along instead rippled ahead of a sharp edge, and the well
// grew the ripples into droplets). Where it faces: grad phi points in, so -grad phi/|grad phi| is the outward normal.
float Tb = clamp(T, -T_max, T_max);
float gl = sqrt(x_gradient_phi*x_gradient_phi + y_gradient_phi*y_gradient_phi);
// (only on the edge proper, phi over 0.1: in its faint tail the direction is noise, and the push grew droplets there)
float facing = -(x_gradient_phi*(-gx) + y_gradient_phi*(-gy))/max(gl, 0.02)*smoothstep(0.05, 0.15, phi);
float lambda = clamp(max(P, 0.0)*min(u/u_supply, 1.0) + min(P, 0.0) - starve*max(u_edge - u, 0.0) + buoy*Tb*facing, -0.45, 0.45);
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
// the substrate: fed toward 1, eaten inside bubbles, spreading
delta_u = D_u*laplacian_u + u_feed*(1.0 - u) - u_eat*phi*u;
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (0 below 0.02: open a little into
// the edge's outer tail, so the inward pull below has diffusion to damp it there, else it rings into a checkerboard), as
// (lap(g m) + g lap m - m lap g)/2, which sums to zero over the grid; and drawn up phi's slope (flux m_inward m grad phi,
// as (lap(m phi) - phi lap m + m lap phi)/2, also summing to zero), so content at a retreating edge goes in with it
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
delta_g = (smoothstep(0.02, 0.5, phi) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// the membrane, for the view: where phi crosses
delta_mem = (4.0*phi*(1.0 - phi) - mem)/timestep;
// heat: spread inside and pulled in at a retreating edge, as content; heated or cooled by the warmth on the bubble's solid
// inside only (phi over a half; out in the edge's tail, where heat mixes slowest, it overheated cells that budded off as
// dots), leaking slowly toward 0 (neutral, neither rising nor sinking)
delta_T = D_m*0.5*(laplacian_gT + g*laplacian_T - T*laplacian_g) - m_inward*0.5*(laplacian_Tphi - phi*laplacian_T + T*laplacian_phi) + smoothstep(0.5, 0.9, phi)*heat*warmth - g*T_leak*T;
delta_gT = (g*T - gT)/timestep;
delta_Tphi = (T*phi - Tphi)/timestep;
// the environment: still, as painted
delta_warmth = 0.0;`,
  rest: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [{ chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } }],
  view: { reagent: 'phi', low: 0, high: 1, tint: 'T', customOff: ['Tphi', 'warmth'] },
};

/**
 * Phase-field Bubbles 8 (lava lamp, no dots): version 7, with content and buoyancy pushing only on a real edge (φ over
 * 0.3, fully from 0.5). Moving bubbles leave a little content behind, and where φ's faint tail met it the push (from φ
 * 0.1 in versions 5-7) grew dots out of nothing, in rows across the open lamp. But an edge advances through cells below a
 * half, which this no longer pushes: the bubbles froze (version 9 goes another way).
 */
export const PF_BUBBLES_8: RuleDef = {
  name: 'Phase-field Bubbles 8 (lava lamp, no dots)',
  description: 'A lava lamp of bubbles. Each carries heat T (one temperature per bubble) and is buoyant: warm ones rise, '
    + 'cool ones sink (buoy; gravity along gx, gy, y up: (0, −1) is down). Warmth (paintable) heats a bubble where it\'s positive and cools it '
    + 'where negative, and heat leaks away slowly (T_leak): with a heater at the bottom and a cooler at the top they '
    + 'circulate. Work in progress: rising bubbles deform into cups and leave faint trails. As in version 5: bubbles as one phase field φ (1 inside, 0 outside), whose edges move by their own curvature (smoothing '
    + 'bulges rather than buckling) and by the pressure of the content m inside, so size follows content. As in Gray-Scott, '
    + 'bubbles eat a substrate u fed in from outside, and an edge needs substrate to advance: between two bubbles it\'s '
    + 'eaten from both sides, holding both edges back; and the content\'s push out needs substrate too, so even crammed '
    + 'bubbles can\'t be pushed into each other: neighbours keep a gap rather than merging, and a bubble cut in two '
    + '(Erase across it) stays two. Seed paints a bubble '
    + '(content 3). View mem (the membrane) tinted by m; u shows the substrate.',
  reagents: ['phi', 'm', 'u', 'g', 'gm', 'mphi', 'mem', 'T', 'gT', 'Tphi', 'warmth'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_u', value: 0.2, min: 0, max: 0.24 },
    { name: 'u_feed', value: 0.01, min: 0.001, max: 0.1 },
    { name: 'u_eat', value: 0.3, min: 0, max: 1 },
    { name: 'u_edge', value: 0.15, min: 0, max: 1 },
    { name: 'starve', value: 3, min: 0, max: 20 },
    { name: 'u_supply', value: 0.3, min: 0.01, max: 1 },
    { name: 'buoy', value: 0.3, min: 0, max: 0.45 },
    { name: 'gx', value: 0, min: -1, max: 1 },
    { name: 'gy', value: -1, min: -1, max: 1 },
    { name: 'heat', value: 0.0003, min: 0, max: 0.005 },
    { name: 'T_leak', value: 0.00003, min: 0, max: 0.001 },
    { name: 'T_max', value: 1, min: 0.1, max: 4 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content and heat spread inside a bubble',
    m_inward: 'How strongly content and heat are drawn in with a retreating edge, so a shrinking bubble keeps them',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_u: 'How fast the substrate spreads',
    u_feed: 'How fast substrate is fed back toward 1 everywhere',
    u_eat: 'How fast bubbles eat the substrate inside them',
    u_edge: 'Substrate an edge needs to advance freely; below this the edge is held back',
    starve: 'How hard an edge short of substrate is held back; higher keeps neighbours further apart',
    u_supply: 'Substrate needed for content to push the edge out at full strength; less substrate pushes less',
    buoy: 'How strongly warm bubbles rise and cool ones sink',
    gx: 'Sideways part of gravity\'s direction',
    gy: 'Up-down part of gravity\'s direction; -1 is down',
    heat: 'How fast painted warmth heats a bubble (or cools it, where warmth is negative)',
    T_leak: 'How fast a bubble\'s heat fades back toward neutral',
    T_max: 'Caps the temperature that drives buoyancy, so hotter bubbles don\'t move faster',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure (its excess over target), its push out scaled by the substrate there (u over
// u_supply, up to 1: no pushing into a depleted gap, however crammed), its pull in never held back; held back further
// where the substrate is short of a lone edge's share (between two bubbles, eaten from both sides); capped so the double
// well keeps two phases. Content pushes only on a real edge (phi over 0.3, fully from 0.5): content left behind by moving
// bubbles, met by phi's faint tail, would otherwise grow dots out of nothing
float P = pressure*(m - target)*smoothstep(0.3, 0.5, phi);
// And buoyancy moves the edge: tilted out where it faces the way the bubble's going (warm: against gravity gx, gy, y up
// as the gradients, so (0, -1) is down; cool: with it), in where it faces away: the front grows, the back shrinks, so
// the bubble moves, its edge keeping its shape (carrying phi along instead rippled ahead of a sharp edge, and the well
// grew the ripples into droplets). Where it faces: grad phi points in, so -grad phi/|grad phi| is the outward normal.
float Tb = clamp(T, -T_max, T_max);
float gl = sqrt(x_gradient_phi*x_gradient_phi + y_gradient_phi*y_gradient_phi);
// (only on a real edge, phi over 0.3: in its faint tail the direction is noise, and the push grew droplets there)
float facing = -(x_gradient_phi*(-gx) + y_gradient_phi*(-gy))/max(gl, 0.02)*smoothstep(0.3, 0.5, phi);
float lambda = clamp(max(P, 0.0)*min(u/u_supply, 1.0) + min(P, 0.0) - starve*max(u_edge - u, 0.0) + buoy*Tb*facing, -0.45, 0.45);
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
// the substrate: fed toward 1, eaten inside bubbles, spreading
delta_u = D_u*laplacian_u + u_feed*(1.0 - u) - u_eat*phi*u;
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (0 below 0.02: open a little into
// the edge's outer tail, so the inward pull below has diffusion to damp it there, else it rings into a checkerboard), as
// (lap(g m) + g lap m - m lap g)/2, which sums to zero over the grid; and drawn up phi's slope (flux m_inward m grad phi,
// as (lap(m phi) - phi lap m + m lap phi)/2, also summing to zero), so content at a retreating edge goes in with it
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
delta_g = (smoothstep(0.02, 0.5, phi) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// the membrane, for the view: where phi crosses
delta_mem = (4.0*phi*(1.0 - phi) - mem)/timestep;
// heat: spread inside and pulled in at a retreating edge, as content; heated or cooled by the warmth on the bubble's solid
// inside only (phi over a half; out in the edge's tail, where heat mixes slowest, it overheated cells that budded off as
// dots), leaking slowly toward 0 (neutral, neither rising nor sinking)
delta_T = D_m*0.5*(laplacian_gT + g*laplacian_T - T*laplacian_g) - m_inward*0.5*(laplacian_Tphi - phi*laplacian_T + T*laplacian_phi) + smoothstep(0.5, 0.9, phi)*heat*warmth - g*T_leak*T;
delta_gT = (g*T - gT)/timestep;
delta_Tphi = (T*phi - Tphi)/timestep;
// the environment: still, as painted
delta_warmth = 0.0;`,
  rest: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [{ chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } }],
  view: { reagent: 'phi', low: 0, high: 1, tint: 'T', customOff: ['Tphi', 'warmth'] },
};

/**
 * Phase-field Bubbles 9 (lava lamp, ripening): version 7, with content seeping very slowly through the open lamp (its gate
 * never fully shut: leak). Moving bubbles leave a little content behind, and where φ's faint tail met it the push grew dots
 * out of nothing; seeping, it thins out below target, where it pulls rather than pushes, and finds its way back into
 * bubbles. A bubble's own content stays in (the inward pull at its edge). And small bubbles, whose content is under more
 * pressure, slowly lose it to bigger ones and dissolve, as small droplets do in an emulsion (Ostwald ripening). Measured:
 * in the lively lamp the dots still come (20 bubbles to about 50-60 islands, leak 0.002-0.03), budding off bubbles with their
 * own content rather than growing from stray content. Tried and taken out: evaporating content over a threshold, which took
 * the big bubbles too.
 */
export const PF_BUBBLES_9: RuleDef = {
  name: 'Phase-field Bubbles 9 (lava lamp, ripening)',
  description: 'A lava lamp of bubbles. Each carries heat T (one temperature per bubble) and is buoyant: warm ones rise, '
    + 'cool ones sink (buoy; gravity along gx, gy, y up: (0, −1) is down). Warmth (paintable) heats a bubble where it\'s positive and cools it '
    + 'where negative, and heat leaks away slowly (T_leak): with a heater at the bottom and a cooler at the top they '
    + 'circulate. Work in progress: rising bubbles deform into cups and leave faint trails. As in version 5: bubbles as one phase field φ (1 inside, 0 outside), whose edges move by their own curvature (smoothing '
    + 'bulges rather than buckling) and by the pressure of the content m inside, so size follows content. As in Gray-Scott, '
    + 'bubbles eat a substrate u fed in from outside, and an edge needs substrate to advance: between two bubbles it\'s '
    + 'eaten from both sides, holding both edges back; and the content\'s push out needs substrate too, so even crammed '
    + 'bubbles can\'t be pushed into each other: neighbours keep a gap rather than merging, and a bubble cut in two '
    + '(Erase across it) stays two. Seed paints a bubble '
    + '(content 3). View mem (the membrane) tinted by m; u shows the substrate.',
  reagents: ['phi', 'm', 'u', 'g', 'gm', 'mphi', 'mem', 'T', 'gT', 'Tphi', 'warmth'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'leak', value: 0.002, min: 0, max: 0.05 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_u', value: 0.2, min: 0, max: 0.24 },
    { name: 'u_feed', value: 0.01, min: 0.001, max: 0.1 },
    { name: 'u_eat', value: 0.3, min: 0, max: 1 },
    { name: 'u_edge', value: 0.15, min: 0, max: 1 },
    { name: 'starve', value: 3, min: 0, max: 20 },
    { name: 'u_supply', value: 0.3, min: 0.01, max: 1 },
    { name: 'buoy', value: 0.3, min: 0, max: 0.45 },
    { name: 'gx', value: 0, min: -1, max: 1 },
    { name: 'gy', value: -1, min: -1, max: 1 },
    { name: 'heat', value: 0.0003, min: 0, max: 0.005 },
    { name: 'T_leak', value: 0.00003, min: 0, max: 0.001 },
    { name: 'T_max', value: 1, min: 0.1, max: 4 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content and heat spread inside a bubble',
    m_inward: 'How strongly content and heat are drawn in with a retreating edge, so a shrinking bubble keeps them',
    leak: 'How much content seeps through the open lamp; lets small bubbles slowly lose content to big ones',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_u: 'How fast the substrate spreads',
    u_feed: 'How fast substrate is fed back toward 1 everywhere',
    u_eat: 'How fast bubbles eat the substrate inside them',
    u_edge: 'Substrate an edge needs to advance freely; below this the edge is held back',
    starve: 'How hard an edge short of substrate is held back; higher keeps neighbours further apart',
    u_supply: 'Substrate needed for content to push the edge out at full strength; less substrate pushes less',
    buoy: 'How strongly warm bubbles rise and cool ones sink',
    gx: 'Sideways part of gravity\'s direction',
    gy: 'Up-down part of gravity\'s direction; -1 is down',
    heat: 'How fast painted warmth heats a bubble (or cools it, where warmth is negative)',
    T_leak: 'How fast a bubble\'s heat fades back toward neutral',
    T_max: 'Caps the temperature that drives buoyancy, so hotter bubbles don\'t move faster',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure (its excess over target), its push out scaled by the substrate there (u over
// u_supply, up to 1: no pushing into a depleted gap, however crammed), its pull in never held back; held back further
// where the substrate is short of a lone edge's share (between two bubbles, eaten from both sides); capped so the double
// well keeps two phases. Content pushes only where phi is already an edge (over 0.1): the little that seeps into phi's faint
// tail outside would otherwise grow specks there
float P = pressure*(m - target)*smoothstep(0.05, 0.15, phi);
// And buoyancy moves the edge: tilted out where it faces the way the bubble's going (warm: against gravity gx, gy, y up
// as the gradients, so (0, -1) is down; cool: with it), in where it faces away: the front grows, the back shrinks, so
// the bubble moves, its edge keeping its shape (carrying phi along instead rippled ahead of a sharp edge, and the well
// grew the ripples into droplets). Where it faces: grad phi points in, so -grad phi/|grad phi| is the outward normal.
float Tb = clamp(T, -T_max, T_max);
float gl = sqrt(x_gradient_phi*x_gradient_phi + y_gradient_phi*y_gradient_phi);
// (only on the edge proper, phi over 0.1: in its faint tail the direction is noise, and the push grew droplets there)
float facing = -(x_gradient_phi*(-gx) + y_gradient_phi*(-gy))/max(gl, 0.02)*smoothstep(0.05, 0.15, phi);
float lambda = clamp(max(P, 0.0)*min(u/u_supply, 1.0) + min(P, 0.0) - starve*max(u_edge - u, 0.0) + buoy*Tb*facing, -0.45, 0.45);
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
// the substrate: fed toward 1, eaten inside bubbles, spreading
delta_u = D_u*laplacian_u + u_feed*(1.0 - u) - u_eat*phi*u;
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (0 below 0.02: open a little into
// the edge's outer tail, so the inward pull below has diffusion to damp it there, else it rings into a checkerboard), as
// (lap(g m) + g lap m - m lap g)/2, which sums to zero over the grid; and drawn up phi's slope (flux m_inward m grad phi,
// as (lap(m phi) - phi lap m + m lap phi)/2, also summing to zero), so content at a retreating edge goes in with it
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
// (never fully shut: leak lets content seep through the open lamp, very slowly)
delta_g = (max(smoothstep(0.02, 0.5, phi), leak) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// the membrane, for the view: where phi crosses
delta_mem = (4.0*phi*(1.0 - phi) - mem)/timestep;
// heat: spread inside and pulled in at a retreating edge, as content; heated or cooled by the warmth on the bubble's solid
// inside only (phi over a half; out in the edge's tail, where heat mixes slowest, it overheated cells that budded off as
// dots), leaking slowly toward 0 (neutral, neither rising nor sinking)
delta_T = D_m*0.5*(laplacian_gT + g*laplacian_T - T*laplacian_g) - m_inward*0.5*(laplacian_Tphi - phi*laplacian_T + T*laplacian_phi) + smoothstep(0.5, 0.9, phi)*heat*warmth - g*T_leak*T;
delta_gT = (g*T - gT)/timestep;
delta_Tphi = (T*phi - Tphi)/timestep;
// the environment: still, as painted
delta_warmth = 0.0;`,
  rest: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [{ chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } }],
  view: { reagent: 'phi', low: 0, high: 1, tint: 'T', customOff: ['Tphi', 'warmth'] },
};

/**
 * Phase-field Bubbles 10 (lava lamp, slipping past): version 9, with bubbles steering round each other. Each bit of edge is
 * tilted out a little where the substrate rises outward (open space ahead) and in where it falls (a neighbour near, the
 * substrate between them eaten from both sides). A lone bubble feels it evenly all round, so it doesn't move; one meeting
 * another head-on is turned toward the more open side, slipping past rather than pushing; crowded ones ease apart. Motion
 * (buoyancy and steering together) is capped below the speed at which a bubble leaves its content behind.
 * Measured (lab/pf-headon.ts, a warm bubble below a cool one): it doesn't slip them past. At steer 0.3 they jam, drifting
 * apart sideways 16 cells in 400k steps (version 9: 6); at 1-3 they stop short and hover. Each bubble's own halo of eaten
 * substrate dominates (the substrate rises outward all round its edge, so steering mostly pushes out evenly, like more
 * pressure); a neighbour is only a slight lopsidedness in it.
 */
export const PF_BUBBLES_10: RuleDef = {
  name: 'Phase-field Bubbles 10 (lava lamp, slipping past)',
  description: 'A lava lamp of bubbles. Each carries heat T (one temperature per bubble) and is buoyant: warm ones rise, '
    + 'cool ones sink (buoy; gravity along gx, gy, y up: (0, −1) is down). Warmth (paintable) heats a bubble where it\'s positive and cools it '
    + 'where negative, and heat leaks away slowly (T_leak): with a heater at the bottom and a cooler at the top they '
    + 'circulate. Work in progress: rising bubbles deform into cups and leave faint trails. As in version 5: bubbles as one phase field φ (1 inside, 0 outside), whose edges move by their own curvature (smoothing '
    + 'bulges rather than buckling) and by the pressure of the content m inside, so size follows content. As in Gray-Scott, '
    + 'bubbles eat a substrate u fed in from outside, and an edge needs substrate to advance: between two bubbles it\'s '
    + 'eaten from both sides, holding both edges back; and the content\'s push out needs substrate too, so even crammed '
    + 'bubbles can\'t be pushed into each other: neighbours keep a gap rather than merging, and a bubble cut in two '
    + '(Erase across it) stays two. Seed paints a bubble '
    + '(content 3). View mem (the membrane) tinted by m; u shows the substrate.',
  reagents: ['phi', 'm', 'u', 'g', 'gm', 'mphi', 'mem', 'T', 'gT', 'Tphi', 'warmth'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'leak', value: 0.002, min: 0, max: 0.05 },
    { name: 'steer', value: 0.3, min: 0, max: 2 },
    { name: 'move_max', value: 0.02, min: 0, max: 0.1 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_u', value: 0.2, min: 0, max: 0.24 },
    { name: 'u_feed', value: 0.01, min: 0.001, max: 0.1 },
    { name: 'u_eat', value: 0.3, min: 0, max: 1 },
    { name: 'u_edge', value: 0.15, min: 0, max: 1 },
    { name: 'starve', value: 3, min: 0, max: 20 },
    { name: 'u_supply', value: 0.3, min: 0.01, max: 1 },
    { name: 'buoy', value: 0.3, min: 0, max: 0.45 },
    { name: 'gx', value: 0, min: -1, max: 1 },
    { name: 'gy', value: -1, min: -1, max: 1 },
    { name: 'heat', value: 0.0003, min: 0, max: 0.005 },
    { name: 'T_leak', value: 0.00003, min: 0, max: 0.001 },
    { name: 'T_max', value: 1, min: 0.1, max: 4 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content and heat spread inside a bubble',
    m_inward: 'How strongly content and heat are drawn in with a retreating edge, so a shrinking bubble keeps them',
    leak: 'How much content seeps through the open lamp; lets small bubbles slowly lose content to big ones',
    steer: 'How strongly edges move toward open space and back from nearby bubbles',
    move_max: 'Top speed for an edge moved by buoyancy and steering; faster leaves a bubble\'s content behind',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_u: 'How fast the substrate spreads',
    u_feed: 'How fast substrate is fed back toward 1 everywhere',
    u_eat: 'How fast bubbles eat the substrate inside them',
    u_edge: 'Substrate an edge needs to advance freely; below this the edge is held back',
    starve: 'How hard an edge short of substrate is held back; higher keeps neighbours further apart',
    u_supply: 'Substrate needed for content to push the edge out at full strength; less substrate pushes less',
    buoy: 'How strongly warm bubbles rise and cool ones sink',
    gx: 'Sideways part of gravity\'s direction',
    gy: 'Up-down part of gravity\'s direction; -1 is down',
    heat: 'How fast painted warmth heats a bubble (or cools it, where warmth is negative)',
    T_leak: 'How fast a bubble\'s heat fades back toward neutral',
    T_max: 'Caps the temperature that drives buoyancy, so hotter bubbles don\'t move faster',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure (its excess over target), its push out scaled by the substrate there (u over
// u_supply, up to 1: no pushing into a depleted gap, however crammed), its pull in never held back; held back further
// where the substrate is short of a lone edge's share (between two bubbles, eaten from both sides); capped so the double
// well keeps two phases. Content pushes only where phi is already an edge (over 0.1): the little that seeps into phi's faint
// tail outside would otherwise grow specks there
float P = pressure*(m - target)*smoothstep(0.05, 0.15, phi);
// And buoyancy moves the edge: tilted out where it faces the way the bubble's going (warm: against gravity gx, gy, y up
// as the gradients, so (0, -1) is down; cool: with it), in where it faces away: the front grows, the back shrinks, so
// the bubble moves, its edge keeping its shape (carrying phi along instead rippled ahead of a sharp edge, and the well
// grew the ripples into droplets). Where it faces: grad phi points in, so -grad phi/|grad phi| is the outward normal.
float Tb = clamp(T, -T_max, T_max);
float gl = sqrt(x_gradient_phi*x_gradient_phi + y_gradient_phi*y_gradient_phi);
// (only on the edge proper, phi over 0.1: in its faint tail the direction is noise, and the push grew droplets there)
float facing = -(x_gradient_phi*(-gx) + y_gradient_phi*(-gy))/max(gl, 0.02)*smoothstep(0.05, 0.15, phi);
// Steering: tilted out where the substrate rises outward (open space), in where it falls (a neighbour near), along the
// outward normal -grad phi/|grad phi|, on the edge proper only; with buoyancy, capped at move_max (faster, a bubble leaves
// its content behind)
float open_ahead = -(x_gradient_phi*x_gradient_u + y_gradient_phi*y_gradient_u)/max(gl, 0.02)*smoothstep(0.05, 0.15, phi);
float move = clamp(buoy*Tb*facing + steer*open_ahead, -move_max, move_max);
float lambda = clamp(max(P, 0.0)*min(u/u_supply, 1.0) + min(P, 0.0) - starve*max(u_edge - u, 0.0) + move, -0.45, 0.45);
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
// the substrate: fed toward 1, eaten inside bubbles, spreading
delta_u = D_u*laplacian_u + u_feed*(1.0 - u) - u_eat*phi*u;
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (0 below 0.02: open a little into
// the edge's outer tail, so the inward pull below has diffusion to damp it there, else it rings into a checkerboard), as
// (lap(g m) + g lap m - m lap g)/2, which sums to zero over the grid; and drawn up phi's slope (flux m_inward m grad phi,
// as (lap(m phi) - phi lap m + m lap phi)/2, also summing to zero), so content at a retreating edge goes in with it
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
// (never fully shut: leak lets content seep through the open lamp, very slowly)
delta_g = (max(smoothstep(0.02, 0.5, phi), leak) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// the membrane, for the view: where phi crosses
delta_mem = (4.0*phi*(1.0 - phi) - mem)/timestep;
// heat: spread inside and pulled in at a retreating edge, as content; heated or cooled by the warmth on the bubble's solid
// inside only (phi over a half; out in the edge's tail, where heat mixes slowest, it overheated cells that budded off as
// dots), leaking slowly toward 0 (neutral, neither rising nor sinking)
delta_T = D_m*0.5*(laplacian_gT + g*laplacian_T - T*laplacian_g) - m_inward*0.5*(laplacian_Tphi - phi*laplacian_T + T*laplacian_phi) + smoothstep(0.5, 0.9, phi)*heat*warmth - g*T_leak*T;
delta_gT = (g*T - gT)/timestep;
delta_Tphi = (T*phi - Tphi)/timestep;
// the environment: still, as painted
delta_warmth = 0.0;`,
  rest: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [{ chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } }],
  view: { reagent: 'phi', low: 0, high: 1, tint: 'T', customOff: ['Tphi', 'warmth'] },
};

/**
 * Phase-field Bubbles 11 (lava lamp, swaying): version 9, with each bubble swaying gently side to side as it goes, as lava
 * lamp blobs do, so they rarely meet head-on and jam (version 10's steering couldn't get them past each other). Each carries
 * a slow oscillator (vx, vw), turning at sway_rate, held at unit size (a Stuart-Landau oscillator, so it neither dies out nor
 * grows) and spread through its inside, so the whole bubble sways together and cells it moves into take up its phase; its
 * sideways drift is vx. Bubbles start at their own phases (the scene's), so they sway out of step. Outside bubbles it fades.
 * (Room for it: the view-only membrane field is gone.) Measured: too slow to matter; below the speed at which a bubble
 * keeps its content, a sway moves it only a few cells each way (head-on: 12 cells apart sideways in 400k steps, still jammed).
 */
export const PF_BUBBLES_11: RuleDef = {
  name: 'Phase-field Bubbles 11 (lava lamp, swaying)',
  description: 'A lava lamp of bubbles. Each carries heat T (one temperature per bubble) and is buoyant: warm ones rise, '
    + 'cool ones sink (buoy; gravity along gx, gy, y up: (0, −1) is down). Warmth (paintable) heats a bubble where it\'s positive and cools it '
    + 'where negative, and heat leaks away slowly (T_leak): with a heater at the bottom and a cooler at the top they '
    + 'circulate. Work in progress: rising bubbles deform into cups and leave faint trails. As in version 5: bubbles as one phase field φ (1 inside, 0 outside), whose edges move by their own curvature (smoothing '
    + 'bulges rather than buckling) and by the pressure of the content m inside, so size follows content. As in Gray-Scott, '
    + 'bubbles eat a substrate u fed in from outside, and an edge needs substrate to advance: between two bubbles it\'s '
    + 'eaten from both sides, holding both edges back; and the content\'s push out needs substrate too, so even crammed '
    + 'bubbles can\'t be pushed into each other: neighbours keep a gap rather than merging, and a bubble cut in two '
    + '(Erase across it) stays two. Seed paints a bubble '
    + '(content 3). View mem (the membrane) tinted by m; u shows the substrate.',
  reagents: ['phi', 'm', 'u', 'g', 'gm', 'mphi', 'T', 'gT', 'Tphi', 'warmth', 'vx', 'vw'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'leak', value: 0.002, min: 0, max: 0.05 },
    { name: 'sway', value: 0.01, min: 0, max: 0.05 },
    { name: 'sway_rate', value: 0.00013, min: 0, max: 0.002 },
    { name: 'D_sway', value: 0.2, min: 0, max: 0.24 },
    { name: 'move_max', value: 0.022, min: 0, max: 0.1 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_u', value: 0.2, min: 0, max: 0.24 },
    { name: 'u_feed', value: 0.01, min: 0.001, max: 0.1 },
    { name: 'u_eat', value: 0.3, min: 0, max: 1 },
    { name: 'u_edge', value: 0.15, min: 0, max: 1 },
    { name: 'starve', value: 3, min: 0, max: 20 },
    { name: 'u_supply', value: 0.3, min: 0.01, max: 1 },
    { name: 'buoy', value: 0.3, min: 0, max: 0.45 },
    { name: 'gx', value: 0, min: -1, max: 1 },
    { name: 'gy', value: -1, min: -1, max: 1 },
    { name: 'heat', value: 0.0003, min: 0, max: 0.005 },
    { name: 'T_leak', value: 0.00003, min: 0, max: 0.001 },
    { name: 'T_max', value: 1, min: 0.1, max: 4 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content and heat spread inside a bubble',
    m_inward: 'How strongly content and heat are drawn in with a retreating edge, so a shrinking bubble keeps them',
    leak: 'How much content seeps through the open lamp; lets small bubbles slowly lose content to big ones',
    sway: 'How strongly each bubble sways side to side as it goes',
    sway_rate: 'How fast each bubble\'s sway swings back and forth',
    D_sway: 'How evenly the sway spreads through a bubble, so it sways as one',
    move_max: 'Top speed for an edge moved by buoyancy and sway; faster leaves a bubble\'s content behind',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_u: 'How fast the substrate spreads',
    u_feed: 'How fast substrate is fed back toward 1 everywhere',
    u_eat: 'How fast bubbles eat the substrate inside them',
    u_edge: 'Substrate an edge needs to advance freely; below this the edge is held back',
    starve: 'How hard an edge short of substrate is held back; higher keeps neighbours further apart',
    u_supply: 'Substrate needed for content to push the edge out at full strength; less substrate pushes less',
    buoy: 'How strongly warm bubbles rise and cool ones sink',
    gx: 'Sideways part of gravity\'s direction',
    gy: 'Up-down part of gravity\'s direction; -1 is down',
    heat: 'How fast painted warmth heats a bubble (or cools it, where warmth is negative)',
    T_leak: 'How fast a bubble\'s heat fades back toward neutral',
    T_max: 'Caps the temperature that drives buoyancy, so hotter bubbles don\'t move faster',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure (its excess over target), its push out scaled by the substrate there (u over
// u_supply, up to 1: no pushing into a depleted gap, however crammed), its pull in never held back; held back further
// where the substrate is short of a lone edge's share (between two bubbles, eaten from both sides); capped so the double
// well keeps two phases. Content pushes only where phi is already an edge (over 0.1): the little that seeps into phi's faint
// tail outside would otherwise grow specks there
float P = pressure*(m - target)*smoothstep(0.05, 0.15, phi);
// And buoyancy moves the edge: tilted out where it faces the way the bubble's going (warm: against gravity gx, gy, y up
// as the gradients, so (0, -1) is down; cool: with it), in where it faces away: the front grows, the back shrinks, so
// the bubble moves, its edge keeping its shape (carrying phi along instead rippled ahead of a sharp edge, and the well
// grew the ripples into droplets). Where it faces: grad phi points in, so -grad phi/|grad phi| is the outward normal.
float Tb = clamp(T, -T_max, T_max);
float gl = sqrt(x_gradient_phi*x_gradient_phi + y_gradient_phi*y_gradient_phi);
// (only on the edge proper, phi over 0.1: in its faint tail the direction is noise, and the push grew droplets there)
float facing = -(x_gradient_phi*(-gx) + y_gradient_phi*(-gy))/max(gl, 0.02)*smoothstep(0.05, 0.15, phi);
// Sway: the edge tilted out where it faces the way the bubble is swaying (its outward normal's x, times vx), in where
// it faces away; with buoyancy, capped at move_max (faster, a bubble leaves its content behind)
float nx = -x_gradient_phi/max(gl, 0.02)*smoothstep(0.05, 0.15, phi);
float move = clamp(buoy*Tb*facing + sway*vx*nx, -move_max, move_max);
float lambda = clamp(max(P, 0.0)*min(u/u_supply, 1.0) + min(P, 0.0) - starve*max(u_edge - u, 0.0) + move, -0.45, 0.45);
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
// the substrate: fed toward 1, eaten inside bubbles, spreading
delta_u = D_u*laplacian_u + u_feed*(1.0 - u) - u_eat*phi*u;
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (0 below 0.02: open a little into
// the edge's outer tail, so the inward pull below has diffusion to damp it there, else it rings into a checkerboard), as
// (lap(g m) + g lap m - m lap g)/2, which sums to zero over the grid; and drawn up phi's slope (flux m_inward m grad phi,
// as (lap(m phi) - phi lap m + m lap phi)/2, also summing to zero), so content at a retreating edge goes in with it
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
// (never fully shut: leak lets content seep through the open lamp, very slowly)
delta_g = (max(smoothstep(0.02, 0.5, phi), leak) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// the sway: an oscillator turning at sway_rate, held at unit size inside a bubble, spread through it (so the whole bubble
// sways together, and cells it moves into take up its phase); outside, it fades
float r2 = vx*vx + vw*vw;
delta_vx = g*(D_sway*laplacian_vx - sway_rate*vw + 0.002*(1.0 - r2)*vx) - (1.0 - g)*0.01*vx;
delta_vw = g*(D_sway*laplacian_vw + sway_rate*vx + 0.002*(1.0 - r2)*vw) - (1.0 - g)*0.01*vw;
// heat: spread inside and pulled in at a retreating edge, as content; heated or cooled by the warmth on the bubble's solid
// inside only (phi over a half; out in the edge's tail, where heat mixes slowest, it overheated cells that budded off as
// dots), leaking slowly toward 0 (neutral, neither rising nor sinking)
delta_T = D_m*0.5*(laplacian_gT + g*laplacian_T - T*laplacian_g) - m_inward*0.5*(laplacian_Tphi - phi*laplacian_T + T*laplacian_phi) + smoothstep(0.5, 0.9, phi)*heat*warmth - g*T_leak*T;
delta_gT = (g*T - gT)/timestep;
delta_Tphi = (T*phi - Tphi)/timestep;
// the environment: still, as painted
delta_warmth = 0.0;`,
  rest: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null, null, null, null, 1, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [{ chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } }],
  view: { reagent: 'phi', low: 0, high: 1, tint: 'T', customOff: ['Tphi', 'warmth', 'vx', 'vw'] },
};

/**
 * Phase-field Bubbles 12 (lava lamp, swirling): version 9, with the bubbles carried by a gentle swirling flow as well as
 * buoyancy, so they wander and slip round each other rather than meeting head-on and jamming (version 10's steering
 * couldn't get them past, and version 11's sway was too slow to matter). The flow is curl noise: the curl of a stream
 * function psi, (dpsi/dy, -dpsi/dx), which only swirls (nothing piles up or thins out), set by the scene and paintable.
 * psi slides slowly sideways (psi_drift), so the swirls change as it goes. A bubble is carried by tilting its edge out
 * where it faces along the flow and in where it faces against it; with buoyancy, capped below the speed at which a bubble
 * leaves its content behind.
 */
export const PF_BUBBLES_12: RuleDef = {
  name: 'Phase-field Bubbles 12 (lava lamp, swirling)',
  description: 'A lava lamp of bubbles. Each carries heat T (one temperature per bubble) and is buoyant: warm ones rise, '
    + 'cool ones sink (buoy; gravity along gx, gy, y up: (0, −1) is down). Warmth (paintable) heats a bubble where it\'s positive and cools it '
    + 'where negative, and heat leaks away slowly (T_leak): with a heater at the bottom and a cooler at the top they '
    + 'circulate. Work in progress: rising bubbles deform into cups and leave faint trails. As in version 5: bubbles as one phase field φ (1 inside, 0 outside), whose edges move by their own curvature (smoothing '
    + 'bulges rather than buckling) and by the pressure of the content m inside, so size follows content. As in Gray-Scott, '
    + 'bubbles eat a substrate u fed in from outside, and an edge needs substrate to advance: between two bubbles it\'s '
    + 'eaten from both sides, holding both edges back; and the content\'s push out needs substrate too, so even crammed '
    + 'bubbles can\'t be pushed into each other: neighbours keep a gap rather than merging, and a bubble cut in two '
    + '(Erase across it) stays two. Seed paints a bubble '
    + '(content 3). View mem (the membrane) tinted by m; u shows the substrate.',
  reagents: ['phi', 'm', 'u', 'g', 'gm', 'mphi', 'mem', 'T', 'gT', 'Tphi', 'warmth', 'psi'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'leak', value: 0.002, min: 0, max: 0.05 },
    { name: 'swirl', value: 0.25, min: 0, max: 2 },
    { name: 'psi_drift', value: 0.0005, min: 0, max: 0.01 },
    { name: 'move_max', value: 0.022, min: 0, max: 0.1 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_u', value: 0.2, min: 0, max: 0.24 },
    { name: 'u_feed', value: 0.01, min: 0.001, max: 0.1 },
    { name: 'u_eat', value: 0.3, min: 0, max: 1 },
    { name: 'u_edge', value: 0.15, min: 0, max: 1 },
    { name: 'starve', value: 3, min: 0, max: 20 },
    { name: 'u_supply', value: 0.3, min: 0.01, max: 1 },
    { name: 'buoy', value: 0.3, min: 0, max: 0.45 },
    { name: 'gx', value: 0, min: -1, max: 1 },
    { name: 'gy', value: -1, min: -1, max: 1 },
    { name: 'heat', value: 0.0003, min: 0, max: 0.005 },
    { name: 'T_leak', value: 0.00003, min: 0, max: 0.001 },
    { name: 'T_max', value: 1, min: 0.1, max: 4 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content and heat spread inside a bubble',
    m_inward: 'How strongly content and heat are drawn in with a retreating edge, so a shrinking bubble keeps them',
    leak: 'How much content seeps through the open lamp; lets small bubbles slowly lose content to big ones',
    swirl: 'How strongly the swirling flow carries bubbles along',
    psi_drift: 'How fast the swirl pattern slides sideways, so the swirls change over time',
    move_max: 'Top speed for an edge moved by buoyancy and swirl; faster leaves a bubble\'s content behind',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_u: 'How fast the substrate spreads',
    u_feed: 'How fast substrate is fed back toward 1 everywhere',
    u_eat: 'How fast bubbles eat the substrate inside them',
    u_edge: 'Substrate an edge needs to advance freely; below this the edge is held back',
    starve: 'How hard an edge short of substrate is held back; higher keeps neighbours further apart',
    u_supply: 'Substrate needed for content to push the edge out at full strength; less substrate pushes less',
    buoy: 'How strongly warm bubbles rise and cool ones sink',
    gx: 'Sideways part of gravity\'s direction',
    gy: 'Up-down part of gravity\'s direction; -1 is down',
    heat: 'How fast painted warmth heats a bubble (or cools it, where warmth is negative)',
    T_leak: 'How fast a bubble\'s heat fades back toward neutral',
    T_max: 'Caps the temperature that drives buoyancy, so hotter bubbles don\'t move faster',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure (its excess over target), its push out scaled by the substrate there (u over
// u_supply, up to 1: no pushing into a depleted gap, however crammed), its pull in never held back; held back further
// where the substrate is short of a lone edge's share (between two bubbles, eaten from both sides); capped so the double
// well keeps two phases. Content pushes only where phi is already an edge (over 0.1): the little that seeps into phi's faint
// tail outside would otherwise grow specks there
float P = pressure*(m - target)*smoothstep(0.05, 0.15, phi);
// And buoyancy moves the edge: tilted out where it faces the way the bubble's going (warm: against gravity gx, gy, y up
// as the gradients, so (0, -1) is down; cool: with it), in where it faces away: the front grows, the back shrinks, so
// the bubble moves, its edge keeping its shape (carrying phi along instead rippled ahead of a sharp edge, and the well
// grew the ripples into droplets). Where it faces: grad phi points in, so -grad phi/|grad phi| is the outward normal.
float Tb = clamp(T, -T_max, T_max);
float gl = sqrt(x_gradient_phi*x_gradient_phi + y_gradient_phi*y_gradient_phi);
// (only on the edge proper, phi over 0.1: in its faint tail the direction is noise, and the push grew droplets there)
float facing = -(x_gradient_phi*(-gx) + y_gradient_phi*(-gy))/max(gl, 0.02)*smoothstep(0.05, 0.15, phi);
// The swirl: the flow (dpsi/dy, -dpsi/dx), the edge tilted out where it faces along it (its outward normal
// -grad phi/|grad phi| dotted with the flow), in where it faces against it; on the edge proper only; with buoyancy, capped
// at move_max (faster, a bubble leaves its content behind)
float edge_on = smoothstep(0.05, 0.15, phi)/max(gl, 0.02);
float along = -(x_gradient_phi*y_gradient_psi - y_gradient_phi*x_gradient_psi)*edge_on;
float move = clamp(buoy*Tb*facing + swirl*along, -move_max, move_max);
float lambda = clamp(max(P, 0.0)*min(u/u_supply, 1.0) + min(P, 0.0) - starve*max(u_edge - u, 0.0) + move, -0.45, 0.45);
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
// the substrate: fed toward 1, eaten inside bubbles, spreading
delta_u = D_u*laplacian_u + u_feed*(1.0 - u) - u_eat*phi*u;
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (0 below 0.02: open a little into
// the edge's outer tail, so the inward pull below has diffusion to damp it there, else it rings into a checkerboard), as
// (lap(g m) + g lap m - m lap g)/2, which sums to zero over the grid; and drawn up phi's slope (flux m_inward m grad phi,
// as (lap(m phi) - phi lap m + m lap phi)/2, also summing to zero), so content at a retreating edge goes in with it
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
// (never fully shut: leak lets content seep through the open lamp, very slowly)
delta_g = (max(smoothstep(0.02, 0.5, phi), leak) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// the membrane, for the view: where phi crosses
delta_mem = (4.0*phi*(1.0 - phi) - mem)/timestep;
// heat: spread inside and pulled in at a retreating edge, as content; heated or cooled by the warmth on the bubble's solid
// inside only (phi over a half; out in the edge's tail, where heat mixes slowest, it overheated cells that budded off as
// dots), leaking slowly toward 0 (neutral, neither rising nor sinking)
delta_T = D_m*0.5*(laplacian_gT + g*laplacian_T - T*laplacian_g) - m_inward*0.5*(laplacian_Tphi - phi*laplacian_T + T*laplacian_phi) + smoothstep(0.5, 0.9, phi)*heat*warmth - g*T_leak*T;
delta_gT = (g*T - gT)/timestep;
delta_Tphi = (T*phi - Tphi)/timestep;
// the environment: still, as painted
delta_warmth = 0.0;
// the swirls' stream function, sliding slowly sideways (so the swirls change as it goes)
delta_psi = -psi_drift*x_gradient_psi;`,
  rest: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [{ chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } }],
  view: { reagent: 'phi', low: 0, high: 1, tint: 'T', customOff: ['Tphi', 'warmth', 'psi'] },
};

/**
 * Phase-field Bubbles 13 (lava lamp, swirling, dots warm too): version 12, with the warmth heating or cooling wherever there's
 * bubble (φ over 0.1), as in version 6. Since version 7 it acted only on a bubble's solid inside (φ over a half, fully from
 * 0.9), which small soft dots barely have, so they kept whatever temperature they budded off with: hot dots stuck at the
 * top, cold ones at the bottom.
 */
export const PF_BUBBLES_13: RuleDef = {
  name: 'Phase-field Bubbles 13 (lava lamp, swirling, dots warm too)',
  description: 'A lava lamp of bubbles. Each carries heat T (one temperature per bubble) and is buoyant: warm ones rise, '
    + 'cool ones sink (buoy; gravity along gx, gy, y up: (0, −1) is down). Warmth (paintable) heats a bubble where it\'s positive and cools it '
    + 'where negative, and heat leaks away slowly (T_leak): with a heater at the bottom and a cooler at the top they '
    + 'circulate. Work in progress: rising bubbles deform into cups and leave faint trails. As in version 5: bubbles as one phase field φ (1 inside, 0 outside), whose edges move by their own curvature (smoothing '
    + 'bulges rather than buckling) and by the pressure of the content m inside, so size follows content. As in Gray-Scott, '
    + 'bubbles eat a substrate u fed in from outside, and an edge needs substrate to advance: between two bubbles it\'s '
    + 'eaten from both sides, holding both edges back; and the content\'s push out needs substrate too, so even crammed '
    + 'bubbles can\'t be pushed into each other: neighbours keep a gap rather than merging, and a bubble cut in two '
    + '(Erase across it) stays two. Seed paints a bubble '
    + '(content 3). View mem (the membrane) tinted by m; u shows the substrate.',
  reagents: ['phi', 'm', 'u', 'g', 'gm', 'mphi', 'mem', 'T', 'gT', 'Tphi', 'warmth', 'psi'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'leak', value: 0.002, min: 0, max: 0.05 },
    { name: 'swirl', value: 0.25, min: 0, max: 2 },
    { name: 'psi_drift', value: 0.0005, min: 0, max: 0.01 },
    { name: 'move_max', value: 0.022, min: 0, max: 0.1 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_u', value: 0.2, min: 0, max: 0.24 },
    { name: 'u_feed', value: 0.01, min: 0.001, max: 0.1 },
    { name: 'u_eat', value: 0.3, min: 0, max: 1 },
    { name: 'u_edge', value: 0.15, min: 0, max: 1 },
    { name: 'starve', value: 3, min: 0, max: 20 },
    { name: 'u_supply', value: 0.3, min: 0.01, max: 1 },
    { name: 'buoy', value: 0.3, min: 0, max: 0.45 },
    { name: 'gx', value: 0, min: -1, max: 1 },
    { name: 'gy', value: -1, min: -1, max: 1 },
    { name: 'heat', value: 0.0003, min: 0, max: 0.005 },
    { name: 'T_leak', value: 0.00003, min: 0, max: 0.001 },
    { name: 'T_max', value: 1, min: 0.1, max: 4 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content and heat spread inside a bubble',
    m_inward: 'How strongly content and heat are drawn in with a retreating edge, so a shrinking bubble keeps them',
    leak: 'How much content seeps through the open lamp; lets small bubbles slowly lose content to big ones',
    swirl: 'How strongly the swirling flow carries bubbles along',
    psi_drift: 'How fast the swirl pattern slides sideways, so the swirls change over time',
    move_max: 'Top speed for an edge moved by buoyancy and swirl; faster leaves a bubble\'s content behind',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_u: 'How fast the substrate spreads',
    u_feed: 'How fast substrate is fed back toward 1 everywhere',
    u_eat: 'How fast bubbles eat the substrate inside them',
    u_edge: 'Substrate an edge needs to advance freely; below this the edge is held back',
    starve: 'How hard an edge short of substrate is held back; higher keeps neighbours further apart',
    u_supply: 'Substrate needed for content to push the edge out at full strength; less substrate pushes less',
    buoy: 'How strongly warm bubbles rise and cool ones sink',
    gx: 'Sideways part of gravity\'s direction',
    gy: 'Up-down part of gravity\'s direction; -1 is down',
    heat: 'How fast painted warmth heats a bubble (or cools it, where warmth is negative)',
    T_leak: 'How fast a bubble\'s heat fades back toward neutral',
    T_max: 'Caps the temperature that drives buoyancy, so hotter bubbles don\'t move faster',
  },
  paintable: [],
  formula: `// the drive at the edge: content pressure (its excess over target), its push out scaled by the substrate there (u over
// u_supply, up to 1: no pushing into a depleted gap, however crammed), its pull in never held back; held back further
// where the substrate is short of a lone edge's share (between two bubbles, eaten from both sides); capped so the double
// well keeps two phases. Content pushes only where phi is already an edge (over 0.1): the little that seeps into phi's faint
// tail outside would otherwise grow specks there
float P = pressure*(m - target)*smoothstep(0.05, 0.15, phi);
// And buoyancy moves the edge: tilted out where it faces the way the bubble's going (warm: against gravity gx, gy, y up
// as the gradients, so (0, -1) is down; cool: with it), in where it faces away: the front grows, the back shrinks, so
// the bubble moves, its edge keeping its shape (carrying phi along instead rippled ahead of a sharp edge, and the well
// grew the ripples into droplets). Where it faces: grad phi points in, so -grad phi/|grad phi| is the outward normal.
float Tb = clamp(T, -T_max, T_max);
float gl = sqrt(x_gradient_phi*x_gradient_phi + y_gradient_phi*y_gradient_phi);
// (only on the edge proper, phi over 0.1: in its faint tail the direction is noise, and the push grew droplets there)
float facing = -(x_gradient_phi*(-gx) + y_gradient_phi*(-gy))/max(gl, 0.02)*smoothstep(0.05, 0.15, phi);
// The swirl: the flow (dpsi/dy, -dpsi/dx), the edge tilted out where it faces along it (its outward normal
// -grad phi/|grad phi| dotted with the flow), in where it faces against it; on the edge proper only; with buoyancy, capped
// at move_max (faster, a bubble leaves its content behind)
float edge_on = smoothstep(0.05, 0.15, phi)/max(gl, 0.02);
float along = -(x_gradient_phi*y_gradient_psi - y_gradient_phi*x_gradient_psi)*edge_on;
float move = clamp(buoy*Tb*facing + swirl*along, -move_max, move_max);
float lambda = clamp(max(P, 0.0)*min(u/u_supply, 1.0) + min(P, 0.0) - starve*max(u_edge - u, 0.0) + move, -0.45, 0.45);
// Allen-Cahn: diffusion and the double well (stable at 0 and 1) make an edge a few cells wide that moves by its curvature;
// lambda tilts the well, moving it out (lambda > 0) or in
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
// the substrate: fed toward 1, eaten inside bubbles, spreading
delta_u = D_u*laplacian_u + u_feed*(1.0 - u) - u_eat*phi*u;
// content spreads inside, held in at the edge: div(g grad m), g a smooth step in phi (0 below 0.02: open a little into
// the edge's outer tail, so the inward pull below has diffusion to damp it there, else it rings into a checkerboard), as
// (lap(g m) + g lap m - m lap g)/2, which sums to zero over the grid; and drawn up phi's slope (flux m_inward m grad phi,
// as (lap(m phi) - phi lap m + m lap phi)/2, also summing to zero), so content at a retreating edge goes in with it
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
// (never fully shut: leak lets content seep through the open lamp, very slowly)
delta_g = (max(smoothstep(0.02, 0.5, phi), leak) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// the membrane, for the view: where phi crosses
delta_mem = (4.0*phi*(1.0 - phi) - mem)/timestep;
// heat: spread inside and pulled in at a retreating edge, as content; heated or cooled by the warmth wherever there's
// bubble (phi over 0.1: dots too, which a solid-inside-only rule passed by), leaking slowly toward 0 (neutral)
delta_T = D_m*0.5*(laplacian_gT + g*laplacian_T - T*laplacian_g) - m_inward*0.5*(laplacian_Tphi - phi*laplacian_T + T*laplacian_phi) + smoothstep(0.05, 0.15, phi)*heat*warmth - g*T_leak*T;
delta_gT = (g*T - gT)/timestep;
delta_Tphi = (T*phi - Tphi)/timestep;
// the environment: still, as painted
delta_warmth = 0.0;
// the swirls' stream function, sliding slowly sideways (so the swirls change as it goes)
delta_psi = -psi_drift*x_gradient_psi;`,
  rest: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [{ chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } }],
  view: { reagent: 'phi', low: 0, high: 1, tint: 'T', customOff: ['Tphi', 'warmth', 'psi'] },
};

/**
 * Smoke by Cornus Ammonis (Ready, Patterns/Smoke, rule "Flux-Curl"): an OpenCL kernel rule, ported by hand with the single-neighbour
 * operators. (a, b) is a vector field; each step it grows a little (amp), spreads a along x and b along y (ws), is pushed
 * by the Laplacian of c, and is turned by an angle set by its own curl, cs·sign(curl)·|curl|^sp. c is minus its
 * divergence; d is only for viewing (Ready's names: the kernel calls c p and d c). Ready's y axis points up, so its north is rdui's south (and so on): the stencils
 * are mirrored to match, so a pattern runs as it did there. smoothMonoid is the later version: the Laplacian push
 * follows the vector's direction (cos θ, sin θ) instead of the signs of a and b, and a and b are clamped to ±1.
 */
const smokeFormula = (smooth: boolean) => `// Ready's kernel, with its north/south swapped for rdui's y-down screen
float s2 = 0.70710678;
float curl = south_a - north_a - east_b + west_b + s2*(south_west_a + south_west_b) + s2*(south_east_a - south_east_b)
  + s2*(north_west_b - north_west_a) - s2*(north_east_b + north_east_a);
float turn = cs*sign(curl)*pow(fabs(curl), sp);
float wds = 2.0 + 4.0*s2;
float wa = west_a + east_a + s2*(north_west_a + north_east_a + south_east_a + south_west_a) - wds*a;
float wb = north_b + south_b + s2*(north_west_b + north_east_b + south_east_b + south_west_b) - wds*b;
float lap_c = (4.0*(north_c + south_c + east_c + west_c) + north_east_c + north_west_c + south_east_c + south_west_c - 20.0*c)/6.0;
float c2 = north_b - south_b - east_a + west_a + s2*(south_west_a - south_west_b) - s2*(south_east_a + south_east_b)
  + s2*(north_west_a + north_west_b) + s2*(north_east_b - north_east_a);
${smooth
    ? `float mag = sqrt(a*a + b*b);
float th = atan2(b, a);
float ta = amp*a + ws*wa - lps*cos(th)*lap_c + lps2*mag*cos(th)*c2;
float tb = amp*b + ws*wb - lps*sin(th)*lap_c + lps2*mag*sin(th)*c2;`
    : `float ta = amp*a + ws*wa - lps*sign(a)*lap_c + lps2*a*c2;
float tb = amp*b + ws*wb - lps*sign(b)*lap_c + lps2*b*c2;`}
float a2 = ta*cos(turn) - tb*sin(turn);
float b2 = ta*sin(turn) + tb*cos(turn);
${smooth ? `a2 = clamp(a2, -1.0, 1.0);
b2 = clamp(b2, -1.0, 1.0);
` : ''}float d2 = d_gain*(west_a + east_a + north_b + south_b + 2.0*s2*(north_west_a + north_west_b + south_east_a + south_east_b));
delta_a = (a2 - a)/timestep;
delta_b = (b2 - b)/timestep;
delta_c = (c2 - c)/timestep;
delta_d = (d2 - d)/timestep;`;

const SMOKE_HINTS: Record<string, string> = {
  cs: 'How hard the vector field turns where it curls: higher swirls more tightly',
  ws: 'How fast a spreads along x and b along y: higher smooths the smoke more',
  amp: 'Growth per step: above 1 the field strengthens until the turning and spreading hold it',
  sp: 'Power on the curl in the turning angle: low turns almost evenly wherever there is curl, high only where it is strong',
  lps: 'How hard the field is pushed by the Laplacian of c (its divergence): higher makes sharper ridges',
  lps2: 'How much the field grows (or, negative, shrinks) where it converges',
  d_gain: 'Scale of d, the viewing channel (it doesn\'t act back): the smoke fades to tiny values, so it is shown magnified',
};

export const SMOKE: RuleDef = {
  name: 'Smoke (Flux-Curl)',
  description:
    'Smoke by Cornus Ammonis, from Ready (a kernel rule, ported): a vector field (a, b) that grows a little each step, spreads a along x and b '
    + 'along y, is pushed by the Laplacian of its divergence c, and turns by an angle set by its own curl. Swirls of smoke roll up '
    + 'and wind round each other. Exact to the Ready kernel (Ready\'s y up, mirrored for rdui), not scaled by cell size.',
  reagents: ['a', 'b', 'c', 'd'],
  params: [
    { name: 'cs', value: 0.256, min: 0, max: 1 },
    { name: 'ws', value: 0.128, min: 0, max: 0.2 },
    { name: 'amp', value: 1.001, min: 0.99, max: 1.01 },
    { name: 'sp', value: 0.2, min: 0, max: 2 },
    { name: 'lps', value: 0.04, min: 0, max: 0.1 },
    { name: 'lps2', value: -0.01, min: -0.1, max: 0.1 },
    { name: 'd_gain', value: 1e6, min: 0, max: 1e7 },
  ],
  paramHints: SMOKE_HINTS,
  paintable: ['cs', 'amp'],
  discrete: true,
  formula: smokeFormula(false),
  size: { width: 1024, height: 512 },
  rest: [0, 0, 0, 0],
  seed: [1, 1, null, null],
  seedNoise: [0, 0, 0, 0],
  initial: (['a', 'b'] as const).map((chem): Overlay => ({ chem, op: 'overwrite', fill: { type: 'white_noise', low: -1, high: 1 }, shape: { type: 'everywhere' } })),
  // as Ready showed it (its d): the smoke settles at a ~ 1e-7, magnified by d_gain; the custom palette's ranges follow it (auto)
  view: { reagent: 'd', low: -1.5, high: 4, stepsPerFrame: 3, customAuto: true },
};

export const SMOKE_SMOOTH: RuleDef = {
  ...SMOKE,
  name: 'Smoke (smooth monoid)',
  description:
    'The later Smoke by Cornus Ammonis, from Ready (smoke-smooth_monoid, ported): as Flux-Curl, but the push from the Laplacian of c follows the '
    + 'vector\'s direction rather than the signs of a and b, so it has no favoured axes, and a and b are clamped to ±1.',
  params: SMOKE.params.map((p) => p.name === 'lps' ? { ...p, value: 0.034 } : p.name === 'lps2' ? { ...p, value: -0.08 } : p),
  formula: smokeFormula(true),
  view: { reagent: 'd', low: -300, high: 300, stepsPerFrame: 3, customAuto: true },
};

export const SMOKE_WIDE: RuleDef = {
  ...SMOKE,
  name: 'Smoke (wide)',
  description:
    'Smoke (Flux-Curl) on a wider neighbourhood: each of the kernel\'s eight neighbours is the mean of a box of cells reach '
    + 'away, so the smoke\'s features come out about reach times larger. The cell\'s own value is still its own, so the finest '
    + 'grain is damped as before. At reach 1 it is the original rule exactly.',
  params: [...SMOKE.params, { name: 'reach', value: 4, min: 1, max: 12 }],
  paramHints: { ...SMOKE_HINTS, reach: 'How far the neighbours reach, in cells (each the mean of a box about that wide): features grow about in proportion; 1 is the original' },
  reach: 'reach',
  view: { reagent: 'd', low: -4, high: 4, stepsPerFrame: 3, customAuto: true },
};

/**
 * Smoke stirring Gray-Scott (a hybrid, Dan's idea): the Smoke kernel (a, b, c, d as in SMOKE) runs alongside Gray-Scott
 * (u, v) and a history h of v. The smoke stirs the chemistry: u and v are carried along its flow's direction (normalised,
 * so it works at any smoke amplitude) at `stir` cells a step. The chemistry feeds the smoke: its growth rises where v is
 * (v_to_amp) and where v has been (h_to_amp), so smoke breeds round the spots and their trails. The smoke is clamped
 * to ±smoke_clamp so the feedback can't run away. Ready's y is up, the smoke's b is down the screen: the flow is (a, b)
 * in rdui's y-down terms, and rdui's y_gradient points up.
 */
export const SMOKE_GS: RuleDef = {
  name: 'Smoke + Gray-Scott',
  description:
    'A hybrid: the Smoke kernel stirs Gray-Scott, and Gray-Scott feeds the smoke. u and v are carried along the smoke\'s flow '
    + '(its direction, at `stir` cells a step); where v is, and where it has been (the history h), the smoke grows faster '
    + '(v_to_amp, h_to_amp), so smoke breeds round the spots and their trails and stirs them in turn. The smoke is the wide '
    + 'kind (reach), so its flow is coherent over several spots.',
  reagents: ['a', 'b', 'c', 'd', 'u', 'v', 'h'],
  params: [
    ...SMOKE.params,
    { name: 'reach', value: 4, min: 1, max: 12 },
    { name: 'smoke_clamp', value: 1, min: 0.01, max: 10 },
    { name: 'D_u', value: 0.3, min: 0, max: 0.37 },
    { name: 'D_v', value: 0.15, min: 0, max: 0.37 },
    { name: 'F', value: 0.0367, min: 0, max: 0.1 },
    { name: 'k', value: 0.0649, min: 0.03, max: 0.075 },
    { name: 'stir', value: 0.2, min: 0, max: 1 },
    { name: 'v_to_amp', value: 0.01, min: -0.05, max: 0.05 },
    { name: 'h_gain', value: 0.01, min: 0, max: 0.1 },
    { name: 'h_decay', value: 0.002, min: 0, max: 0.05 },
    { name: 'D_h', value: 0.05, min: 0, max: 0.3 },
    { name: 'h_to_amp', value: 0, min: -0.05, max: 0.05 },
  ],
  paramHints: {
    ...SMOKE_HINTS,
    reach: 'How far the smoke\'s neighbours reach, in cells (as Smoke (wide)): its swirls, and the flow that stirs the chemistry, come out about that many times larger',
    smoke_clamp: 'Most the smoke (a and b) may reach: keeps the chemistry\'s feedback from running away',
    D_u: 'How fast the substrate u spreads', D_v: 'How fast the activator v spreads',
    F: 'Gray-Scott feed: how fast u is topped up (and v washed out)', k: 'Gray-Scott kill: how fast v decays',
    stir: 'How fast the smoke carries u and v along its flow, in cells a step: 0 leaves Gray-Scott unstirred',
    v_to_amp: 'How much v speeds the smoke\'s growth: smoke breeds round the spots (negative: spots smother it)',
    h_gain: 'How fast v builds up the history h', h_decay: 'How fast the history h fades', D_h: 'How fast the history h spreads',
    h_to_amp: 'How much the history h speeds the smoke\'s growth: smoke breeds along the spots\' trails',
  },
  paintable: ['F', 'k', 'stir'],
  discrete: true,
  reach: 'reach',
  formula: `float amp_l = amp + v_to_amp*v + h_to_amp*h;
${smokeFormula(false).replace(/amp\*/g, 'amp_l*').replace('float d2 =', 'a2 = clamp(a2, -smoke_clamp, smoke_clamp);\nb2 = clamp(b2, -smoke_clamp, smoke_clamp);\nfloat d2 =')}
// the chemistry, carried along the smoke's flow (a right, b down; rdui's y_gradient points up): its direction averaged
// over the nine boxes the neighbours are (reach wide), so it's coherent across a spot rather than flipping cell to cell
float ma = a + north_a + north_east_a + east_a + south_east_a + south_a + south_west_a + west_a + north_west_a;
float mb = b + north_b + north_east_b + east_b + south_east_b + south_b + south_west_b + west_b + north_west_b;
float fl = sqrt(ma*ma + mb*mb) + 1e-30;
float fx = stir*ma/fl;
float fy = stir*mb/fl;
delta_u = D_u*laplacian_u - u*v*v + F*(1.0 - u) - (fx*x_gradient_u - fy*y_gradient_u);
delta_v = D_v*laplacian_v + u*v*v - (F + k)*v - (fx*x_gradient_v - fy*y_gradient_v);
delta_h = h_gain*v - h_decay*h + D_h*laplacian_h;`,
  size: { width: 512, height: 512 },
  rest: [0, 0, 0, 0, 1, 0, 0],
  seed: [null, null, null, null, 0.5, 0.25, null],
  seedNoise: [0, 0, 0, 0, 0, 0.25, 0],
  initial: [
    ...(['a', 'b'] as const).map((chem): Overlay => ({ chem, op: 'overwrite', fill: { type: 'white_noise', low: -1, high: 1 }, shape: { type: 'everywhere' } })),
    { chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 40, minSize: 3, maxSize: 8, seed: 1 } },
    { chem: 'v', op: 'overwrite', fill: { type: 'white_noise', low: 0.25, high: 0.35 }, shape: { type: 'spots', count: 40, minSize: 3, maxSize: 8, seed: 1 } },
  ],
  view: { reagent: 'v', low: 0, high: 0.4, tint: 'd', stepsPerFrame: 4, customOff: ['a', 'b', 'c', 'h'] },
};

/** Smoke's kernel with its reagents renamed (a, b, c, d → the given four), for hybrids whose other half uses those names. */
function renamedSmoke(smooth: boolean, [x, y, div, view]: [string, string, string, string]) {
  const to: Record<string, string> = { a: x, b: y, c: div, d: view };
  return smokeFormula(smooth)
    .replace(/\b(delta|north|north_east|east|south_east|south|south_west|west|north_west)_([abcd])\b/g, (_, op, r) => `${op}_${to[r]}`)
    .replace(/\b([abcd])\b/g, (r) => to[r]);
}

/**
 * Smoke stirring GS History+Wave (a hybrid, Dan's idea): wide smoke (sx, sy; its divergence sdiv, its view sview) runs
 * alongside Dan's History+Wave Gray-Scott (a, b, history c, wave d with velocity e; its formula and parameter names
 * as in GS_HISTORY_WAVE). The smoke stirs: a, b and the history c are carried along its flow (averaged over the reach
 * boxes so it's coherent across a feature), so trails are swept like smoke. The chemistry feeds the smoke: its growth
 * rises with b, with the history c, and with the wave's displacement from its rest (b_to_smoke, c_to_smoke,
 * wave_to_smoke). Smoke clamped to ±smoke_clamp.
 */
export const SMOKE_HW: RuleDef = {
  name: 'Smoke + GS History+Wave',
  description:
    'A hybrid: wide smoke stirs Dan\'s GS History+Wave, and it feeds the smoke. The chemistry (a, b) and its history '
    + 'trail c are carried along the smoke\'s flow (stir, stir_c), so trails are swept like smoke; the smoke grows faster '
    + 'with b, with the history and with the wave (b_to_smoke, c_to_smoke, wave_to_smoke). The smoke\'s own reagents are '
    + 'sx, sy (its flow), sdiv and sview.',
  reagents: ['a', 'b', 'c', 'd', 'e', 'sx', 'sy', 'sdiv', 'sview'],
  params: [
    ...GS_HISTORY_WAVE.params,
    ...SMOKE.params.map((p) => (p.name === 'd_gain' ? { ...p, name: 'sview_gain' } : p)),
    { name: 'reach', value: 3, min: 1, max: 12 },
    { name: 'smoke_clamp', value: 1, min: 0.01, max: 10 },
    { name: 'stir', value: 0.2, min: 0, max: 1 },
    { name: 'stir_c', value: 1, min: 0, max: 2 },
    { name: 'stir_smooth', value: 1, min: 0, max: 2 },
    { name: 'b_to_smoke', value: 0.01, min: -0.05, max: 0.05 },
    { name: 'c_to_smoke', value: 0, min: -0.05, max: 0.05 },
    { name: 'wave_to_smoke', value: 0, min: -0.05, max: 0.05 },
  ],
  paramHints: {
    ...GS_HISTORY_WAVE.paramHints,
    ...Object.fromEntries(Object.entries(SMOKE_HINTS).map(([k, v]) => [k === 'd_gain' ? 'sview_gain' : k, v.replace(/\bd\b/g, 'sview')])),
    reach: 'How far the smoke\'s neighbours reach, in cells (as Smoke (wide)): its swirls, and the flow that stirs, come out about that many times larger',
    smoke_clamp: 'Most the smoke (sx and sy) may reach: keeps the chemistry\'s feedback from running away',
    stir: 'How fast the smoke carries a, b and the history along its flow, in cells a step: 0 leaves the chemistry unstirred',
    stir_c: 'How much of the stirring the history c gets (1: as much as a and b; 0: trails stay where they were laid)',
    stir_smooth: 'Smooths the stirred history as it moves (1: as much as an upwind scheme would): damps fine ripples the stirring can leave, at the cost of some sharpness',
    b_to_smoke: 'How much b speeds the smoke\'s growth: smoke breeds round the spots',
    c_to_smoke: 'How much the history c speeds the smoke\'s growth: smoke breeds along the trails',
    wave_to_smoke: 'How much the wave (its displacement from rest) speeds the smoke\'s growth: smoke rides the wakes',
  },
  paintable: ['F', 'k', 'stir'],
  discrete: true,
  reach: 'reach',
  formula: `${GS_HISTORY_WAVE.formula}
// the smoke, its growth raised by the chemistry
float amp_l = amp + b_to_smoke*b + c_to_smoke*c + wave_to_smoke*(d - wave_DC_value);
${renamedSmoke(false, ['sx', 'sy', 'sdiv', 'sview']).replace(/amp\*/g, 'amp_l*').replace(/d_gain/g, 'sview_gain').replace('float d2 =', 'a2 = clamp(a2, -smoke_clamp, smoke_clamp);\nb2 = clamp(b2, -smoke_clamp, smoke_clamp);\nfloat d2 =')}
// the chemistry and its history, carried along the smoke's flow (sx right, sy down; rdui's y_gradient points up), its
// direction averaged over the nine reach boxes so it's coherent across a feature
float ma = sx + north_sx + north_east_sx + east_sx + south_east_sx + south_sx + south_west_sx + west_sx + north_west_sx;
float mb = sy + north_sy + north_east_sy + east_sy + south_east_sy + south_sy + south_west_sy + west_sy + north_west_sy;
float fl = sqrt(ma*ma + mb*mb) + 1e-30;
float fx = stir*ma/fl;
float fy = stir*mb/fl;
delta_a = delta_a - (fx*x_gradient_a - fy*y_gradient_a);
delta_b = delta_b - (fx*x_gradient_b - fy*y_gradient_b);
delta_c = delta_c - stir_c*(fx*x_gradient_c - fy*y_gradient_c) + stir_smooth*0.5*stir*stir_c*laplacian_c;`,
  size: { width: 256, height: 256 },
  rest: [0.65, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [0.5, 0.25, null, null, null, null, null, null, null],
  seedNoise: [0, 0.25, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    ...GS_HISTORY_WAVE.initial,
    ...(['sx', 'sy'] as const).map((chem): Overlay => ({ chem, op: 'overwrite', fill: { type: 'white_noise', low: -1, high: 1 }, shape: { type: 'everywhere' } })),
  ],
  view: { reagent: 'c', low: 0, high: 1, tint: 'b', stepsPerFrame: 10, customOff: ['d', 'e', 'sx', 'sy', 'sdiv', 'sview'] },
};

/**
 * Smoke with a history of its strength (Dan's idea, step one; then SMOKE_HISTORY_WAVE): the Smoke kernel (a, b, c, d) and h,
 * which builds up where the smoke is strong (its magnitude |(a, b)|, magnified by mag_gain as d is, since smoke lives at
 * ~1e-7), fades and spreads. h can feed back: speeding the smoke's growth (h_to_amp) or its turning (h_to_cs). Reach as
 * Smoke (wide), 1 by default (the plain kernel).
 */
function smokeHistory(wave: boolean, cap = false): RuleDef {
  const waveFormula = wave
    ? `
// a damped wave (displacement w, velocity wv) the smoke's strength drives; w moves with the new velocity (as in
// GS History+Wave), which keeps it stable for wave_c2 up to 0.5
delta_wv = wave_c2*laplacian_w - wave_damp*wv - wave_spring*w + m_to_wave*m;
delta_w = wv + delta_wv;`
    : '';
  return {
    name: (wave ? 'Smoke + History + Wave' : 'Smoke + History') + (cap ? ' 2' : ''),
    description:
      'Smoke with a history h of its strength: h builds up where the smoke is strong (its magnitude, magnified by mag_gain), '
      + 'fades and spreads, so it shows where the smoke has been. h can feed back on the smoke\'s growth (h_to_amp) and turning (h_to_cs).'
      + (wave ? ' A damped wave (w, its velocity wv), driven by the smoke\'s strength (m_to_wave), spreads out from it, and can '
        + 'feed back on its growth (wave_to_amp).' : ''),
    reagents: ['a', 'b', 'c', 'd', 'h', ...(wave ? ['w', 'wv'] : [])],
    params: [
      ...SMOKE.params,
      { name: 'reach', value: 1, min: 1, max: 12 },
      { name: 'smoke_clamp', value: 10, min: 0.01, max: 10 },
      { name: 'mag_gain', value: 1e6, min: 0, max: 1e7 },
      ...(cap ? [{ name: 'm_cap', value: 5e4, min: 1, max: 1e6 }] : []),
      { name: 'h_gain', value: 0.01, min: 0, max: 0.1 },
      { name: 'h_decay', value: 0.01, min: 0, max: 0.1 },
      { name: 'D_h', value: 0.05, min: 0, max: 0.3 },
      { name: 'h_half', value: 1, min: 0.01, max: 100 },
      { name: 'h_to_amp', value: 0, min: -0.002, max: 0.002 },
      { name: 'h_to_cs', value: 0, min: -1, max: 2 },
      { name: 'h_twist', value: 0, min: -0.5, max: 0.5 },
      { name: 'h_push', value: 0, min: -1, max: 1 },
      ...(wave ? [
        { name: 'wave_c2', value: 0.2, min: 0, max: 0.5 },
        { name: 'wave_damp', value: 0.002, min: 0, max: 0.05 },
        { name: 'wave_spring', value: 0.001, min: 0, max: 0.05 },
        { name: 'm_to_wave', value: 0.001, min: 0, max: 0.01 },
        { name: 'wave_to_amp', value: 0, min: -0.01, max: 0.01 },
      ] : []),
    ],
    paramHints: {
      ...SMOKE_HINTS,
      reach: 'How far the smoke\'s neighbours reach, in cells (as Smoke (wide)): 1 is the plain kernel; larger makes larger smoke',
      smoke_clamp: 'Most the smoke (a and b) may reach: keeps feedback from running away',
      ...(cap ? { m_cap: 'Most the magnified strength may count for: the random start is ~1e6, far stronger than smoke runs, and would kick the history and wave hard (the wave then rings for ~3500 steps)' } : {}),
      mag_gain: 'How much the smoke\'s strength is magnified before the history (and wave) take it up: smoke lives at ~1e-7',
      h_gain: 'How fast the smoke\'s strength builds up the history h',
      h_decay: 'How fast the history h fades',
      D_h: 'How fast the history h spreads',
      h_half: 'The history at which its feedback is half on: the feedback uses h/(h + h_half), from 0 to 1, so it can\'t run away',
      h_to_amp: 'How much the history speeds the smoke\'s growth (negative: slows it where the smoke has been). amp is ~1.001, so small values matter',
      h_to_cs: 'How much the history changes the smoke\'s turning: cs times (1 + h_to_cs·hn)',
      h_twist: 'Turns the flow by this angle (radians a step) where the history is: old trails curl the smoke one way (negative: the other)',
      h_push: 'Pushes the flow down the history\'s slope, away from where the smoke has been (negative: towards it, so it follows its trails)',
      ...(wave ? {
        wave_c2: 'Wave speed squared: higher spreads the wave faster (above 0.5 it goes unstable)',
        wave_damp: 'How fast the wave dies away',
        wave_spring: 'Pulls the wave back to 0: the smoke\'s strength only ever pushes it one way, so without this it drifts up for ever',
        m_to_wave: 'How hard the smoke\'s strength drives the wave',
        wave_to_amp: 'How much the wave\'s displacement speeds (or, negative, slows) the smoke\'s growth, saturating (w/(1 + |w|)): the smoke rides its own wakes',
      } : {}),
    },
    paintable: ['cs', 'amp'],
    discrete: true,
    reach: 'reach',
    formula: `// the smoke's strength, magnified (it lives at ~1e-7)
float m = ${cap ? 'min(mag_gain*sqrt(a*a + b*b), m_cap)' : 'mag_gain*sqrt(a*a + b*b)'};
// the history's feedback, saturating (0 to 1) so it can't run away
float hn = h/(fabs(h) + h_half);
float amp_l = amp + h_to_amp*hn${wave ? ' + wave_to_amp*w/(1.0 + fabs(w))' : ''};
float cs_l = cs*(1.0 + h_to_cs*hn);
${smokeFormula(false).replace(/amp\*/g, 'amp_l*').replace(/\bcs\*/g, 'cs_l*')
    .replace('float a2 =', '// pushed down the history\'s slope (a right, b down; rdui\'s y_gradient points up), in the smoke\'s own tiny units\nta = ta - h_push*x_gradient_h/mag_gain;\ntb = tb + h_push*y_gradient_h/mag_gain;\nturn = turn + h_twist*hn;\nfloat a2 =')
    .replace('float d2 =', 'a2 = clamp(a2, -smoke_clamp, smoke_clamp);\nb2 = clamp(b2, -smoke_clamp, smoke_clamp);\nfloat d2 =')}
// its history: built up by its strength, fading and spreading
delta_h = h_gain*m - h_decay*h + D_h*laplacian_h;${waveFormula}`,
    size: { width: 512, height: 512 },
    rest: [0, 0, 0, 0, 0, ...(wave ? [0, 0] : [])],
    seed: [1, 1, null, null, null, ...(wave ? [null, null] : [])],
    seedNoise: [0, 0, 0, 0, 0, ...(wave ? [0, 0] : [])],
    initial: SMOKE.initial,
    view: { reagent: 'h', low: 0, high: 1, stepsPerFrame: 3, customAuto: true, customOff: ['a', 'b', 'c', ...(wave ? ['wv'] : [])] },
  };
}
export const SMOKE_HISTORY = smokeHistory(false);
export const SMOKE_HISTORY_WAVE = smokeHistory(true);
/** As SMOKE_HISTORY_WAVE, with the magnified strength capped (m_cap) so the random start doesn't set the wave ringing. */
export const SMOKE_HISTORY_WAVE_2 = smokeHistory(true, true);

/**
 * Momentum Bubbles (contraptions, step one; Dan's idea): Phase-field Bubbles 13's bubbles without heat or swirl, each
 * carrying a momentum p = (px, py) (a complex number px + i·py; y up, as the gradients), kept in and spread inside as its
 * content and heat are (gated px, py and pulled in with a retreating edge). Nothing hidden: a bubble moves because of
 * what it holds, at velocity p/m (momentum over content), so bubbles that join add their momenta and go at their
 * content-weighted mean velocity. It moves as buoyancy moved the lava lamp's: the edge tilted out where it faces along
 * the velocity, in where it faces away, capped at move_max (faster, a bubble leaves its content behind). p_drag slows
 * every bubble alike (0: they go for ever).
 */
export const MOMENTUM_BUBBLES: RuleDef = {
  name: 'Momentum Bubbles',
  description: 'Bubbles that carry momentum. Each holds a momentum p = (px, py) (think px + i·py; y up) spread through it '
    + 'as its content m is, and moves at velocity p/m: so nothing is hidden, a bubble goes because of what it holds, and '
    + 'two that join add their momenta. Otherwise as Phase-field Bubbles 13 without heat: the edge moves by curvature and '
    + 'content pressure, bubbles eat a substrate u and keep a gap rather than merge. Seed paints a still bubble; '
    + 'scenes stamp moving ones. View phi tinted by px.',
  reagents: ['phi', 'm', 'u', 'g', 'gm', 'mphi', 'px', 'py', 'gpx', 'gpy', 'pxphi', 'pyphi'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_phi', value: 0.1, min: 0, max: 0.24 },
    { name: 'well', value: 0.2, min: 0.005, max: 1 },
    { name: 'D_m', value: 0.2, min: 0, max: 0.24 },
    { name: 'm_inward', value: 0.2, min: 0, max: 1 },
    { name: 'leak', value: 0.002, min: 0, max: 0.05 },
    { name: 'pressure', value: 0.3, min: 0, max: 2 },
    { name: 'target', value: 1, min: 0.1, max: 4 },
    { name: 'D_u', value: 0.2, min: 0, max: 0.24 },
    { name: 'u_feed', value: 0.01, min: 0.001, max: 0.1 },
    { name: 'u_eat', value: 0.3, min: 0, max: 1 },
    { name: 'u_edge', value: 0.15, min: 0, max: 1 },
    { name: 'starve', value: 3, min: 0, max: 20 },
    { name: 'u_supply', value: 0.3, min: 0.01, max: 1 },
    { name: 'p_gain', value: 1, min: 0, max: 4 },
    { name: 'move_max', value: 0.014, min: 0, max: 0.1 },
    { name: 'p_drag', value: 0, min: 0, max: 0.001 },
  ],
  paramHints: {
    D_phi: 'How fast phi spreads; higher gives wider, softer bubble edges',
    well: 'How strongly cells settle fully inside or outside a bubble; higher gives sharper edges',
    D_m: 'How fast content and momentum spread inside a bubble',
    m_inward: 'How strongly content and momentum are drawn in with a retreating edge, so a moving bubble keeps them',
    leak: 'How much content (and momentum) seeps through the open sea; lets small bubbles slowly lose content to big ones',
    pressure: 'How hard content above target pushes the edge out (content below target pulls it in)',
    target: 'Content level a bubble settles at; raise it for smaller bubbles',
    D_u: 'How fast the substrate spreads',
    u_feed: 'How fast substrate is fed back toward 1 everywhere',
    u_eat: 'How fast bubbles eat the substrate inside them',
    u_edge: 'Substrate an edge needs to advance freely; below this the edge is held back',
    starve: 'How hard an edge short of substrate is held back; higher keeps neighbours further apart',
    u_supply: 'Substrate needed for content to push the edge out at full strength; less substrate pushes less',
    p_gain: 'How far a bubble\'s velocity (p/m) tilts its edge: how fast a given momentum moves it',
    move_max: 'Top speed (as edge tilt); above ~0.015 a bubble leaves its content behind in a trail of dots',
    p_drag: 'How fast every bubble\'s momentum fades: 0 and they go for ever',
  },
  paintable: [],
  momentum: { x: 'px', y: 'py', mass: 'm', speed: 0.06 },
  formula: `// the drive at the edge, as Phase-field Bubbles 13: content pressure (pushing out only with substrate, pulling in
// always), held back where the substrate is short (between two bubbles), on the edge proper only (phi over 0.1)
float P = pressure*(m - target)*smoothstep(0.05, 0.15, phi);
// Momentum moves the edge: the velocity p/m dotted with the outward normal (-grad phi/|grad phi|; y up, as p), so the
// front grows and the back shrinks; on the edge proper only, capped at move_max
float gl = sqrt(x_gradient_phi*x_gradient_phi + y_gradient_phi*y_gradient_phi);
float edge_on = smoothstep(0.05, 0.15, phi)/max(gl, 0.02);
float mm = max(m, 0.1);
float move = clamp(-p_gain*(x_gradient_phi*px + y_gradient_phi*py)/mm*edge_on, -move_max, move_max);
float lambda = clamp(max(P, 0.0)*min(u/u_supply, 1.0) + min(P, 0.0) - starve*max(u_edge - u, 0.0) + move, -0.45, 0.45);
delta_phi = D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);
delta_u = D_u*laplacian_u + u_feed*(1.0 - u) - u_eat*phi*u;
// content: spread inside, held in at the edge, drawn up phi's slope with a retreating edge (both summing to zero)
delta_m = D_m*0.5*(laplacian_gm + g*laplacian_m - m*laplacian_g) - m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);
delta_g = (max(smoothstep(0.02, 0.5, phi), leak) - g)/timestep;
delta_gm = (g*m - gm)/timestep;
delta_mphi = (m*phi - mphi)/timestep;
// momentum: carried exactly as content is (so it goes where the content goes, and adds when bubbles join), fading by p_drag
delta_px = D_m*0.5*(laplacian_gpx + g*laplacian_px - px*laplacian_g) - m_inward*0.5*(laplacian_pxphi - phi*laplacian_px + px*laplacian_phi) - p_drag*px;
delta_py = D_m*0.5*(laplacian_gpy + g*laplacian_py - py*laplacian_g) - m_inward*0.5*(laplacian_pyphi - phi*laplacian_py + py*laplacian_phi) - p_drag*py;
delta_gpx = (g*px - gpx)/timestep;
delta_gpy = (g*py - gpy)/timestep;
delta_pxphi = (px*phi - pxphi)/timestep;
delta_pyphi = (py*phi - pyphi)/timestep;`,
  rest: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 3, null, null, null, null, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    // three bubbles: still, going right, going up-left
    ...([[0.5, 0.5, 0, 0], [0.25, 0.3, 0.06, 0], [0.75, 0.75, -0.04, 0.04]] as const).flatMap(([cx, cy, vx, vy]): Overlay[] => [
      { chem: 'phi', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'circle', cx, cy, r: 0.05 } },
      { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: 10 }, shape: { type: 'circle', cx, cy, r: 0.05 } },
      { chem: 'px', op: 'overwrite', fill: { type: 'constant', value: vx * 10 }, shape: { type: 'circle', cx, cy, r: 0.05 } },
      { chem: 'py', op: 'overwrite', fill: { type: 'constant', value: vy * 10 }, shape: { type: 'circle', cx, cy, r: 0.05 } },
    ]),
  ],
  size: { width: 256, height: 256 },
  // (custom palette exponent 1: dots, gates and faint channels all show; higher hides them)
  view: { reagent: 'phi', low: 0, high: 1, tint: 'px', stepsPerFrame: 200, customGamma: 1, customOff: ['g', 'gm', 'mphi', 'gpx', 'gpy', 'pxphi', 'pyphi'] },
};

/**
 * Momentum Bubbles 2 (carried insides): version 1, with a bubble's content and momentum carried along at its velocity
 * p/m (carry), conservatively: content by the flux g·p (content times velocity is p), momentum by g·p·p/m, both gated by
 * g so nothing is carried out into the sea. The front gains content and pushes out, the back runs short and pulls in:
 * the bubble goes because its insides go, not only by its edge's tilt, and can go faster without leaving dots.
 * Central differences from the neighbours (rdui's north is up, as y in p).
 */
export const MOMENTUM_BUBBLES_2: RuleDef = {
  ...MOMENTUM_BUBBLES,
  name: 'Momentum Bubbles 2 (carried insides)',
  description: MOMENTUM_BUBBLES.description.replace('Bubbles that carry momentum.', 'Bubbles that carry momentum, their insides carried along with them (carry).'),
  params: [...MOMENTUM_BUBBLES.params, { name: 'carry', value: 1, min: 0, max: 4 }],
  paramHints: {
    ...MOMENTUM_BUBBLES.paramHints,
    carry: 'How fast a bubble\'s content and momentum are carried along at its velocity (p/m): the front fills and pushes out, the back empties and pulls in, so the bubble goes because its insides go. 0 is version 1 (only the edge\'s tilt moves it)',
  },
  formula: MOMENTUM_BUBBLES.formula
    .replace('delta_m = D_m', `// carried along at the velocity p/m inside the bubble: content by the flux g·p, momentum by g·p·p/m (central differences;
// north is up, as y in p)
float ie = east_g/max(east_m, 0.1);
float iw = west_g/max(west_m, 0.1);
float in_ = north_g/max(north_m, 0.1);
float is_ = south_g/max(south_m, 0.1);
float div_m = 0.5*(east_g*east_px - west_g*west_px) + 0.5*(north_g*north_py - south_g*south_py);
float div_px = 0.5*(east_px*east_px*ie - west_px*west_px*iw) + 0.5*(north_px*north_py*in_ - south_px*south_py*is_);
float div_py = 0.5*(east_py*east_px*ie - west_py*west_px*iw) + 0.5*(north_py*north_py*in_ - south_py*south_py*is_);
delta_m = -carry*div_m + D_m`)
    .replace('delta_px = D_m', 'delta_px = -carry*div_px + D_m')
    .replace('delta_py = D_m', 'delta_py = -carry*div_py + D_m'),
};

/**
 * Momentum Bubbles 3 (carried whole): version 2, with the bubble itself (phi) carried along at its velocity too
 * (carry_phi), so its back edge goes as fast as its front rather than trailing a soft comet tail. Upwind differences (each
 * cell takes from the side the flow comes from): central ones ripple at a sharp edge, and the well grows ripples into droplets.
 * Content and momentum go donor-cell too, ungated, so they go where phi goes. ~75x version 1's speed; bubbles that meet
 * join, adding their momenta. The edge tilt (p_gain) is off by default.
 */
export const MOMENTUM_BUBBLES_3: RuleDef = {
  ...MOMENTUM_BUBBLES_2,
  name: 'Momentum Bubbles 3 (carried whole)',
  view: { ...MOMENTUM_BUBBLES.view, stepsPerFrame: 20 },
  description: MOMENTUM_BUBBLES.description.replace('Bubbles that carry momentum.', 'Bubbles that carry momentum, carried along whole, insides (carry) and edge (carry_phi).'),
  // the edge's tilt (p_gain) is off: carried whole, the bubble needs no other push
  params: [...MOMENTUM_BUBBLES_2.params.map((p) => (p.name === 'p_gain' ? { ...p, value: 0 } : p)), { name: 'carry_phi', value: 1, min: 0, max: 4 }],
  paramHints: {
    ...MOMENTUM_BUBBLES_2.paramHints,
    carry_phi: 'How fast the bubble itself (phi) is carried along at its velocity: 1 keeps its back edge up with its insides, so it leaves no tail; 0 leaves only the insides carried',
  },
  formula: MOMENTUM_BUBBLES.formula
    .replace('delta_phi = D_phi*laplacian_phi', `// the velocity p/m (y up, as p), here and next door
float vx = px/max(m, 0.1);
float vy = py/max(m, 0.1);
float evx = east_px/max(east_m, 0.1);
float wvx = west_px/max(west_m, 0.1);
float nvy = north_py/max(north_m, 0.1);
float svy = south_py/max(south_m, 0.1);
// the bubble carried along at it, upwind
float adv = max(vx, 0.0)*(phi - west_phi) + min(vx, 0.0)*(east_phi - phi) + max(vy, 0.0)*(phi - south_phi) + min(vy, 0.0)*(north_phi - phi);
delta_phi = -carry_phi*adv + D_phi*laplacian_phi`)
    .replace('delta_m = D_m', `// content and momentum carried at it, through each cell's faces, each face taking from the cell the flow comes from
// (donor cell): the totals are kept exactly, and the content goes where phi goes (gating by g stranded it at the back,
// where phi had gone and g closed)
float div_m = max(vx, 0.0)*m + min(evx, 0.0)*east_m - max(wvx, 0.0)*west_m - min(vx, 0.0)*m + max(vy, 0.0)*m + min(nvy, 0.0)*north_m - max(svy, 0.0)*south_m - min(vy, 0.0)*m;
float div_px = max(vx, 0.0)*px + min(evx, 0.0)*east_px - max(wvx, 0.0)*west_px - min(vx, 0.0)*px + max(vy, 0.0)*px + min(nvy, 0.0)*north_px - max(svy, 0.0)*south_px - min(vy, 0.0)*px;
float div_py = max(vx, 0.0)*py + min(evx, 0.0)*east_py - max(wvx, 0.0)*west_py - min(vx, 0.0)*py + max(vy, 0.0)*py + min(nvy, 0.0)*north_py - max(svy, 0.0)*south_py - min(vy, 0.0)*py;
delta_m = -carry*div_m + D_m`)
    .replace('delta_px = D_m', 'delta_px = -carry*div_px + D_m')
    .replace('delta_py = D_m', 'delta_py = -carry*div_py + D_m'),
};

/**
 * Momentum Bubbles 4 (speed limit): version 3, with each part of the velocity p/m capped at ±v_max. The carrying is
 * only stable while the content's spreading and the flow together move under a cell a step (4·D_m + |vx| + |vy| ≤ 1,
 * so |vx| + |vy| ≤ 0.2 at D_m 0.2): pushed harder (Push at strength 5 is 0.3 px a step), version 3 blows up.
 */
export const MOMENTUM_BUBBLES_4: RuleDef = {
  ...MOMENTUM_BUBBLES_3,
  name: 'Momentum Bubbles 4 (speed limit)',
  params: [...MOMENTUM_BUBBLES_3.params, { name: 'v_max', value: 0.1, min: 0, max: 0.2 }],
  paramHints: {
    ...MOMENTUM_BUBBLES_3.paramHints,
    v_max: 'Top speed, in cells a step, across and up (each): pushed past it a bubble goes no faster (and keeps the extra momentum). Above ~0.1 with D_m 0.2 the carrying can go unstable',
  },
  formula: MOMENTUM_BUBBLES_3.formula.replace(/= (\w+)\/max\((\w+), 0\.1\);/g, '= clamp($1/max($2, 0.1), -v_max, v_max);'),
};

/**
 * Momentum Bubbles 5 (shoving): version 4, with each bubble's momentum pushed up the substrate's slope (u_push·g·grad u,
 * y up): towards fresh substrate, away from crowding. A bubble alone has substrate all round, so the pushes cancel;
 * between two pressed together it's eaten from both sides, so each is shoved away from the other (they bounce), and a
 * crowd that has eaten its substrate down is flung apart when it's let out. It doesn't work: a bubble eats its own
 * substrate, so u is low inside and higher just outside every edge, and the push drags the whole edge outward, tearing
 * the bubble (0.03 and up) rather than moving it. See version 6.
 */
export const MOMENTUM_BUBBLES_5: RuleDef = {
  ...MOMENTUM_BUBBLES_4,
  name: 'Momentum Bubbles 5 (shoving)',
  params: [...MOMENTUM_BUBBLES_4.params, { name: 'u_push', value: 0.01, min: 0, max: 0.1 }],
  paramHints: {
    ...MOMENTUM_BUBBLES_4.paramHints,
    u_push: 'How hard a bubble is pushed toward fresh substrate: bubbles pressed together (eating the gap between them) shove each other apart',
  },
  formula: MOMENTUM_BUBBLES_4.formula
    .replace('delta_px = -carry*div_px', 'delta_px = u_push*g*x_gradient_u - carry*div_px')
    .replace('delta_py = -carry*div_py', 'delta_py = u_push*g*y_gradient_u - carry*div_py'),
};

/**
 * Momentum Bubbles 6 (shoving, from starved sea): version 4, with each bubble's momentum pushed away from starved sea:
 * outside bubbles (1 − phi), where the substrate is below what an edge needs (u_edge), s = (1 − phi)·max(u_edge − u, 0),
 * and the push is down its slope (−u_push·g·grad s, y up, from the neighbours). Round a lone bubble the sea is fed (s
 * is 0), so nothing pushes; in the gap between two pressed together it's eaten from both sides, so each is shoved away.
 * (Version 5 pushed up u's own slope, which is steep at every edge, and tore bubbles apart.) It doesn't work either:
 * head-on bubbles still merge at 0.1, and break up above it; even apart they lose content faster than without it, so
 * the sea right round a lone bubble is starved too (below u_edge), and the push still acts on every edge.
 */
export const MOMENTUM_BUBBLES_6: RuleDef = {
  ...MOMENTUM_BUBBLES_4,
  name: 'Momentum Bubbles 6 (shoving)',
  params: [...MOMENTUM_BUBBLES_4.params, { name: 'u_push', value: 0.1, min: 0, max: 1 }],
  paramHints: {
    ...MOMENTUM_BUBBLES_4.paramHints,
    u_push: 'How hard bubbles are shoved away from starved sea (substrate below u_edge outside bubbles, as in the gap between two pressed together): they bounce rather than smoosh',
  },
  formula: MOMENTUM_BUBBLES_4.formula
    .replace('delta_px = -carry*div_px', `// starved sea, here and next door, and the push down its slope
float sE = (1.0 - east_phi)*max(u_edge - east_u, 0.0);
float sW = (1.0 - west_phi)*max(u_edge - west_u, 0.0);
float sN = (1.0 - north_phi)*max(u_edge - north_u, 0.0);
float sS = (1.0 - south_phi)*max(u_edge - south_u, 0.0);
delta_px = -u_push*g*0.5*(sE - sW) - carry*div_px`)
    .replace('delta_py = -carry*div_py', 'delta_py = -u_push*g*0.5*(sN - sS) - carry*div_py'),
};

/**
 * Momentum Bubbles 7 (bag): version 4's bubbles, and bags: a second kind of phase field B, with its own content mb held
 * in and spread as a bubble's is (so its area follows its content), still (no momentum). Where the two kinds overlap
 * each is pushed out (repel, as Phase-field Bubbles 2's kinds), so bubbles dock against a bag rather than merge with it.
 * Stamped as a ring, a bag can only get bigger round by getting thinner, and a phase field can't hold a film much
 * thinner than its edge: bubbles crowded inside should stretch it until it tears (the test this version is for).
 * Crowded bubbles can't push (short of substrate), so crowd (their excess content, spread a few cells) presses the bag
 * via squeeze. Found: bag content 4 holds 16 bubbles (ring ~18 cells thick, squeeze barely dents it); content 2-2.5
 * makes a thin ring that breaks into four arcs at the diagonals by ~5000 steps with or without squeeze (the grid
 * pinches thin diagonal films), so it doesn't burst from fullness yet. Content at target (1) collapses.
 */
export const MOMENTUM_BUBBLES_7: RuleDef = {
  ...MOMENTUM_BUBBLES_4,
  name: 'Momentum Bubbles 7 (bag)',
  description: MOMENTUM_BUBBLES_4.description + ' Bags (B, with content mb): a second kind, still, that bubbles dock against '
    + 'rather than merge with; a ring of it holds bubbles in, and stretched thin enough it tears.',
  reagents: [...MOMENTUM_BUBBLES_4.reagents, 'B', 'mb', 'gb', 'gmb', 'mbB', 'crowd'],
  params: [
    ...MOMENTUM_BUBBLES_4.params,
    { name: 'repel', value: 1, min: 0, max: 4 },
    { name: 'bag_pressure', value: 0.3, min: 0, max: 2 },
    { name: 'bag_target', value: 1, min: 0.1, max: 4 },
    { name: 'squeeze', value: 0.05, min: 0, max: 0.5 },
    { name: 'crowd_rate', value: 0.01, min: 0.001, max: 0.1 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_4.paramHints,
    repel: 'How hard bubbles and bags push each other out where they overlap: they dock rather than merge',
    bag_pressure: 'How hard a bag\'s content above bag_target pushes its edge out (below, pulls it in): how firmly it keeps its area',
    bag_target: 'Content level a bag settles at: its area is its content over this',
    crowd_rate: 'How fast the crowd signal follows the bubbles\' squash, and fades: lower spreads it further (about sqrt(0.2/crowd_rate) cells)',
    squeeze: 'How much harder squashed bubbles (content over target: crowded, they can\'t grow) push on a bag: a full bag is stretched, and thinned, by the crowd inside',
  },
  rest: [...MOMENTUM_BUBBLES_4.rest, 0, 0, 0, 0, 0, 0],
  seed: [...MOMENTUM_BUBBLES_4.seed, null, null, null, null, null, null],
  seedNoise: [...MOMENTUM_BUBBLES_4.seedNoise, 0, 0, 0, 0, 0, 0],
  // (Dan: it didn't start right: only substrate, the bag and bubbles having been stamped by its lab script) a ring of bag
  // (content 4) holding a 4×4 grid of bubbles, four of them given a shove, so they press on it till it tears
  initial: (() => {
    const circle = (chem: string, value: number, cx: number, cy: number, r: number): Overlay => ({ chem, op: 'overwrite', fill: { type: 'constant', value }, shape: { type: 'circle', cx, cy, r } });
    const ro = 0.3, ri = 0.27, k = 4, sp = (2 * ri * 0.75) / k, dr = 0.03;
    const push: Record<string, [number, number]> = { '0,0': [0.5, 0.3], '3,1': [-0.5, 0.2], '1,3': [0.2, -0.5], '2,2': [0.4, 0.4] };
    const init: Overlay[] = [MOMENTUM_BUBBLES_4.initial[0], circle('B', 1, 0.5, 0.5, ro), circle('mb', 4, 0.5, 0.5, ro), circle('B', 0, 0.5, 0.5, ri), circle('mb', 0, 0.5, 0.5, ri)];
    for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
      const cx = 0.5 + (i - (k - 1) / 2) * sp, cy = 0.5 + (j - (k - 1) / 2) * sp, [px, py] = push[`${i},${j}`] ?? [0, 0];
      init.push(circle('phi', 1, cx, cy, dr), circle('m', 10, cx, cy, dr), circle('px', px, cx, cy, dr), circle('py', py, cx, cy, dr));
    }
    return init;
  })(),
  formula: MOMENTUM_BUBBLES_4.formula
    .replace('delta_phi = -carry_phi*adv + D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);',
      '// (pushed out where a bag is, so bubbles dock against bags)\ndelta_phi = -carry_phi*adv + D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda) - repel*phi*B*B;')
    .replace('delta_u =', `// bags: a second kind, still; their content mb holds their area (pressure), spread and held in as a bubble's; pushed out
// where a bubble is
// and tilted in where squashed bubbles press (crowded bubbles can't push each other, short of substrate, but their
// content piles up over target): crowd is that excess, spread a few cells out (across the gap a bubble keeps from a bag)
// and fading; squeeze lets it press on the bag, in the clamped tilt, so it stays stable
float lambda_b = clamp(bag_pressure*(mb - bag_target)*smoothstep(0.05, 0.15, B) - squeeze*crowd, -0.45, 0.45);
delta_crowd = 0.2*laplacian_crowd + crowd_rate*(phi*max(m - target, 0.0) - crowd);
delta_B = D_phi*laplacian_B + well*B*(1.0 - B)*(B - 0.5 + lambda_b) - repel*B*phi*phi;
delta_mb = D_m*0.5*(laplacian_gmb + gb*laplacian_mb - mb*laplacian_gb) - m_inward*0.5*(laplacian_mbB - B*laplacian_mb + mb*laplacian_B);
delta_gb = (max(smoothstep(0.02, 0.5, B), leak) - gb)/timestep;
delta_gmb = (gb*mb - gmb)/timestep;
delta_mbB = (mb*B - mbB)/timestep;
delta_u =`),
  view: { ...MOMENTUM_BUBBLES_4.view, customOff: [...MOMENTUM_BUBBLES_4.view.customOff!, 'mb', 'gb', 'gmb', 'mbB'] },
};

/**
 * Momentum Bubbles 8 (aim): version 4, with aim: a still field a = (ax, ay) (y up; stamped by scenes, like warmth in the
 * lava lamp) that reprograms bubbles passing through. Where it is, a bubble's momentum swings toward the same size
 * along a's direction (|p|·â, at aim_rate·|a|): it keeps its speed and turns, however it came in, so it leaves the way
 * a points (a corner). aim_drag bleeds momentum there too (scaled by |a|): slow bubbles stall in it, fast ones get through.
 * Found: a corner turns a dot from 0° to −90° cleanly, but it keeps only ~1/3 of its momentum (the turned front and
 * unturned back average inside the bubble, and vectors pointing different ways shrink when averaged); sharper turns
 * (aim_rate 0.5) keep less (~1/6).
 */
export const MOMENTUM_BUBBLES_8: RuleDef = {
  ...MOMENTUM_BUBBLES_4,
  name: 'Momentum Bubbles 8 (aim)',
  description: MOMENTUM_BUBBLES_4.description + ' Aim (ax, ay; y up): still regions that turn bubbles passing through toward '
    + 'their direction, keeping their speed (aim_drag slows them there too, so slow ones stall).',
  reagents: [...MOMENTUM_BUBBLES_4.reagents, 'ax', 'ay'],
  params: [
    ...MOMENTUM_BUBBLES_4.params,
    { name: 'aim_rate', value: 0.05, min: 0, max: 0.5 },
    { name: 'aim_drag', value: 0, min: 0, max: 0.05 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_4.paramHints,
    aim_rate: 'How fast a bubble in an aim region turns toward its direction (per step, times the aim\'s strength |a|): high turns it sharply as it enters',
    aim_drag: 'How fast a bubble in an aim region loses momentum (times |a|): slow ones stall there, fast ones get through',
  },
  rest: [...MOMENTUM_BUBBLES_4.rest, 0, 0],
  seed: [...MOMENTUM_BUBBLES_4.seed, null, null],
  seedNoise: [...MOMENTUM_BUBBLES_4.seedNoise, 0, 0],
  formula: MOMENTUM_BUBBLES_4.formula
    .replace('delta_px = -carry*div_px', `// aim: the momentum turned toward the aim's direction, keeping its size; bled by aim_drag
float al = sqrt(ax*ax + ay*ay);
float pl = sqrt(px*px + py*py);
float tx = pl*ax/max(al, 1e-6);
float ty = pl*ay/max(al, 1e-6);
delta_px = aim_rate*al*(tx - px) - aim_drag*al*px - carry*div_px`)
    .replace('delta_py = -carry*div_py', 'delta_py = aim_rate*al*(ty - py) - aim_drag*al*py - carry*div_py')
    .replace(/$/, '\n// the aim regions: still, as stamped\ndelta_ax = 0.0;\ndelta_ay = 0.0;'),
  view: { ...MOMENTUM_BUBBLES_4.view, customOff: [...MOMENTUM_BUBBLES_4.view.customOff!, 'ay'] },
};

/**
 * Momentum Bubbles 9 (speed kept): version 8, with the momentum's size carried as a reagent of its own, s (a bubble's
 * speed, as content: s = m·|v|), carried and spread as content is, so it moves and joins with the bubble. p is rescaled
 * toward s along its own direction (renorm): directions averaging inside a bubble (its front turned by an aim region,
 * its back not yet) no longer shrink it, so a corner keeps the speed. Aim turns p toward s along a. When bubbles meet
 * head on their p cancels but their s adds; s eases toward |p| (s_relax), so such a collision still loses speed, slowly.
 * Push sets s with p. Found: the corner keeps the speed (momentum 124 in, 146 out). Moving bubbles still go soft and
 * stretch (their content ends up in a widening rim, ~14% in the sea), as in versions 3 and 4, losing ~1/3 of what's
 * inside in 3000 steps at 0.06 px a step; m_floor (the velocity's content floor) isn't the cause.
 */
export const MOMENTUM_BUBBLES_9: RuleDef = {
  ...MOMENTUM_BUBBLES_8,
  name: 'Momentum Bubbles 9 (speed kept)',
  description: MOMENTUM_BUBBLES_8.description + ' The speed s (the momentum\'s size, carried as content is) keeps a turned bubble going as fast.',
  reagents: [...MOMENTUM_BUBBLES_8.reagents, 's', 'gs', 'sphi'],
  params: [
    ...MOMENTUM_BUBBLES_8.params,
    { name: 'renorm', value: 0.1, min: 0, max: 1 },
    { name: 's_relax', value: 0.001, min: 0, max: 0.05 },
    { name: 'm_floor', value: 0.1, min: 0.0001, max: 0.5 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_8.paramHints,
    renorm: 'How fast the momentum is rescaled to the speed s along its own direction: directions mixing inside a bubble don\'t slow it',
    m_floor: 'Content below which a cell\'s velocity (p/m) is reckoned as if it had this much: too high and a bubble\'s thin tail moves slower than the bubble and is left behind (a wake)',
    s_relax: 'How fast the speed s eases toward the momentum\'s actual size: where momenta cancel (head-on collisions) the speed fades at this rate',
  },
  rest: [...MOMENTUM_BUBBLES_8.rest, 0, 0, 0],
  seed: [...MOMENTUM_BUBBLES_8.seed, null, null, null],
  seedNoise: [...MOMENTUM_BUBBLES_8.seedNoise, 0, 0, 0],
  momentum: { ...MOMENTUM_BUBBLES_8.momentum!, size: 's' },
  formula: MOMENTUM_BUBBLES_8.formula.replace(/max\((\w+), 0\.1\)/g, 'max($1, m_floor)')
    .replace('float tx = pl*ax/max(al, 1e-6);\nfloat ty = pl*ay/max(al, 1e-6);', `float tx = s*ax/max(al, 1e-6);
float ty = s*ay/max(al, 1e-6);
// and rescaled to the speed s along its own direction
float rx = s*px/max(pl, 1e-3) - px;
float ry = s*py/max(pl, 1e-3) - py;`)
    .replace('delta_px = aim_rate*al*(tx - px)', 'delta_px = renorm*rx + aim_rate*al*(tx - px)')
    .replace('delta_py = aim_rate*al*(ty - py)', 'delta_py = renorm*ry + aim_rate*al*(ty - py)')
    .replace(/$/, `
// the speed: carried, spread and held in as content is; easing toward the momentum's size
float div_s = max(vx, 0.0)*s + min(evx, 0.0)*east_s - max(wvx, 0.0)*west_s - min(vx, 0.0)*s + max(vy, 0.0)*s + min(nvy, 0.0)*north_s - max(svy, 0.0)*south_s - min(vy, 0.0)*s;
delta_s = -carry*div_s + D_m*0.5*(laplacian_gs + g*laplacian_s - s*laplacian_g) - m_inward*0.5*(laplacian_sphi - phi*laplacian_s + s*laplacian_phi) + s_relax*(pl - s);
delta_gs = (g*s - gs)/timestep;
delta_sphi = (s*phi - sphi)/timestep;`),
  view: { ...MOMENTUM_BUBBLES_8.view, customOff: [...MOMENTUM_BUBBLES_8.view.customOff!, 'gs', 'sphi'] },
};

/**
 * Momentum Bubbles 10 (catch and launch): version 9, with aim regions driving a bubble toward a target velocity rather
 * than turning it: a is the exit velocity (aim_speed·a: its direction where to go, its length how fast; Dan's complex
 * number). Motion off the aim's direction is braked (brake), whichever way a bubble came from; along it, a bubble going
 * faster than the target is braked too, and one going slower is pushed (accel, gently). With accel gentler than brake a
 * bubble is caught first and launched after, so it leaves the same way at the same speed however it came in. Inside a
 * region the speed s follows the bubble's actual speed (its rescaling of p is off there). Found: a dot heading right
 * into a region aimed down is caught at the region's edge and leaves straight down at 0.06 (momentum 124 in, 124
 * out); one going right at 0.1 through a region aimed right leaves at 0.065. Afterwards dots still soften (as version 9).
 */
export const MOMENTUM_BUBBLES_10: RuleDef = {
  ...MOMENTUM_BUBBLES_9,
  name: 'Momentum Bubbles 10 (catch and launch)',
  description: MOMENTUM_BUBBLES_9.description.replace(/ Aim \(ax, ay; y up\):.*?stall\)\./, ' Aim (ax, ay; y up): still regions that set the velocity of bubbles passing through: '
    + 'motion off its direction is braked, motion along it brought to aim_speed × |a|, so bubbles are caught and launched.'),
  params: [
    ...MOMENTUM_BUBBLES_9.params.filter((q) => q.name !== 'aim_rate' && q.name !== 'aim_drag'),
    { name: 'aim_speed', value: 0.06, min: 0, max: 0.1 },
    { name: 'brake', value: 0.05, min: 0, max: 0.5 },
    { name: 'accel', value: 0.005, min: 0, max: 0.1 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_9.paramHints,
    aim_speed: 'Exit speed (cells a step) for an aim of length 1: a region sends bubbles along a at aim_speed × |a|',
    brake: 'How fast a region brakes motion off its direction, and motion along it that\'s too fast',
    accel: 'How fast a region pushes a bubble going too slowly along its direction up to speed: gentler than brake, so bubbles are caught before they\'re launched',
  },
  formula: MOMENTUM_BUBBLES_9.formula
    .replace('float rx = s*px/max(pl, 1e-3) - px;', `// aim: the target velocity aim_speed·a (y up); in a region (on, from |a|), motion off its direction braked, along it
// braked if too fast, pushed (accel) if too slow
float on = min(al/0.1, 1.0);
float ux = ax/max(al, 1e-6);
float uy = ay/max(al, 1e-6);
float along = px*ux + py*uy;
float perpx = px - along*ux;
float perpy = py - along*uy;
float dal = along - m*aim_speed*al;
float d_along = -(brake*max(dal, 0.0) + accel*min(dal, 0.0));
float rx = s*px/max(pl, 1e-3) - px;`)
    .replace('delta_px = renorm*rx + aim_rate*al*(tx - px) - aim_drag*al*px - carry*div_px', 'delta_px = (1.0 - on)*renorm*rx + on*(-brake*perpx + d_along*ux) - carry*div_px')
    .replace('delta_py = renorm*ry + aim_rate*al*(ty - py) - aim_drag*al*py - carry*div_py', 'delta_py = (1.0 - on)*renorm*ry + on*(-brake*perpy + d_along*uy) - carry*div_py')
    .replace('+ s_relax*(pl - s);', '+ s_relax*(pl - s) + on*brake*(pl - s);'),
};

/**
 * Momentum Bubbles 11 (track): version 10, with aim (|a|, a region's strength) kept as a reagent to see by: the custom
 * palette shows it however the regions point (ax, ay go negative). For the square track: four regions at a square's
 * corners, each launching the dots it catches on to the next. Found: a dot of radius 0.05 (~13 cells) laps a 77-cell
 * square in ~7000 steps keeping ~87% of its content, about 2.5 laps before it's too soft; one of 0.03 comes apart
 * before the second gate (small dots soften much faster), though its content still goes round as a cloud.
 */
export const MOMENTUM_BUBBLES_11: RuleDef = {
  ...MOMENTUM_BUBBLES_10,
  name: 'Momentum Bubbles 11 (track)',
  reagents: [...MOMENTUM_BUBBLES_10.reagents, 'aim'],
  rest: [...MOMENTUM_BUBBLES_10.rest, 0],
  seed: [...MOMENTUM_BUBBLES_10.seed, null],
  seedNoise: [...MOMENTUM_BUBBLES_10.seedNoise, 0],
  formula: MOMENTUM_BUBBLES_10.formula + '\n// the regions\' strength, to see them by\ndelta_aim = (al - aim)/timestep;',
  view: { ...MOMENTUM_BUBBLES_10.view, customOff: [...MOMENTUM_BUBBLES_10.view.customOff!.filter((r) => r !== 'ay'), 'ax', 'ay', 's', 'py'] },
};

/**
 * Momentum Bubbles 12 (soft gates): version 11, with a gate's soft edge gripping more gently rather than aiming
 * slower. Before, the target speed was aim_speed·|a| while the grip was full from |a| = 0.1, so a bubble crossing a
 * gate's soft edge (|a| fading from 1 to 0) was braked toward almost nothing, losing about half its speed at each gate
 * on the track. Now |a| (up to 1) sets the grip (every rate times it), and the target speed is aim_speed, faster only
 * for |a| over 1. Found: on the round-gate track a dot keeps ~0.05 px a step round three corners (~5000 steps), but it
 * clips each gate's edge rather than going through it, so only part of it turns: it shears into a sausage at each
 * corner and tears at the third. Bubbles need to turn as a whole (momentum shared across a bubble faster).
 */
export const MOMENTUM_BUBBLES_12: RuleDef = {
  ...MOMENTUM_BUBBLES_11,
  name: 'Momentum Bubbles 12 (soft gates)',
  formula: MOMENTUM_BUBBLES_11.formula
    .replace('float on = min(al/0.1, 1.0);', '// the grip: up to 1 with |a| (a soft edge grips gently); the target speed aim_speed, faster for |a| over 1\nfloat on = min(al, 1.0);')
    .replace('float dal = along - m*aim_speed*al;', 'float dal = along - m*aim_speed*max(al, 1.0);'),
  paramHints: {
    ...MOMENTUM_BUBBLES_11.paramHints,
    aim_speed: 'Exit speed (cells a step): a region sends bubbles along a at aim_speed (faster where |a| is over 1; where it\'s under 1, as at a soft edge, it grips more gently)',
  },
};

/**
 * Momentum Bubbles 13 (trap): version 12, with a trap that collects bubbles and lets them go once it's full enough. The
 * trap (a still field, stamped as a smooth round hill) brakes everything in it whichever way it's going (trap_brake)
 * and draws it in up its slope (trap_pull), so bubbles slow, drift inward and stop. It senses how full it is: sense
 * eases toward phi inside it while spreading fast within it (and not out of it), so each cell holds about the whole
 * trap's share of bubble. full is a switch with two settled states: thrown once the share passes about full_at, and
 * back only once it falls below again. While full the trap lets go (no braking or pull) and any aim stamped inside it
 * (held off until then) launches what it collected. Found (Contraptions 14): three dots run a Hilbert track into the
 * trap and merge there; at full_at 0.6 it flips once all three are in (~58000 steps), launches the blob east (round
 * the frame into the first gate), flips back, and the blob runs the curve again and is caught again (~128000): a
 * repeating collect-and-release. A piece (~1/4) stays behind at each release.
 */
export const MOMENTUM_BUBBLES_13: RuleDef = {
  ...MOMENTUM_BUBBLES_12,
  name: 'Momentum Bubbles 13 (trap)',
  reagents: [...MOMENTUM_BUBBLES_12.reagents, 'trap', 'sense', 'tsense', 'full'],
  rest: [...MOMENTUM_BUBBLES_12.rest, 0, 0, 0, 0],
  seed: [...MOMENTUM_BUBBLES_12.seed, null, null, null, null],
  seedNoise: [...MOMENTUM_BUBBLES_12.seedNoise, 0, 0, 0, 0],
  params: [
    ...MOMENTUM_BUBBLES_12.params,
    { name: 'trap_brake', value: 0.003, min: 0, max: 0.05 },
    { name: 'trap_pull', value: 0.001, min: 0, max: 0.01 },
    { name: 'D_sense', value: 0.2, min: 0, max: 0.24 },
    { name: 'sense_rate', value: 0.0002, min: 0, max: 0.005 },
    { name: 'full_at', value: 0.25, min: 0, max: 1 },
    { name: 'full_gain', value: 20, min: 1, max: 100 },
    { name: 'full_rate', value: 0.02, min: 0, max: 0.2 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_12.paramHints,
    trap_brake: 'How fast a trap brakes whatever is in it, whichever way it\'s going (times the trap\'s strength)',
    trap_pull: 'How hard a trap draws bubbles in, up its slope toward its middle',
    D_sense: 'How fast what a trap senses spreads through it (not out of it): faster makes every cell hold the whole trap\'s share',
    sense_rate: 'How fast a trap\'s sense follows the bubbles in it: slower averages over more of the trap',
    full_at: 'The share of a trap filled with bubble at which it switches to full and lets go',
    full_gain: 'How sharply the full switch responds: it throws at about full_at + 0.5/full_gain and goes back at about full_at − 0.5/full_gain',
    full_rate: 'How fast the full switch flips once thrown',
  },
  formula: MOMENTUM_BUBBLES_12.formula
    .replace('float on = min(al, 1.0);', `// the trap: holding (until full), it brakes and draws in; any aim inside it (the release) acts once it's full
float hold = trap*(1.0 - full);
float on = min(al, 1.0)*(1.0 - hold);`)
    .replace('delta_px = (1.0 - on)*renorm*rx', 'delta_px = (1.0 - on)*(1.0 - hold)*renorm*rx - trap_brake*hold*px + trap_pull*hold*m*x_gradient_trap')
    .replace('delta_py = (1.0 - on)*renorm*ry', 'delta_py = (1.0 - on)*(1.0 - hold)*renorm*ry - trap_brake*hold*py + trap_pull*hold*m*y_gradient_trap')
    .replace('+ on*brake*(pl - s);', '+ on*brake*(pl - s) - trap_brake*hold*s;')
    + `
// the trap: still, as stamped
delta_trap = 0.0;
// what it senses: the share of it the bubbles fill, spread fast within it (and not out of it), so each cell holds about
// the whole trap's share
delta_sense = D_sense*0.5*(laplacian_tsense + trap*laplacian_sense - sense*laplacian_trap) + sense_rate*trap*(phi - sense);
delta_tsense = (trap*sense - tsense)/timestep;
// full: a switch settling at 0 or 1, thrown once the share passes full_at, back once it falls below
float lam = clamp(full_gain*(sense - full_at), -0.6, 0.6);
// (and nudged off 0 or 1 once the share is past either way, as those are resting points too)
delta_full = full_rate*trap*(full*(1.0 - full)*(full - 0.5 + lam) + max(lam - 0.5, 0.0)*(1.0 - full) + min(lam + 0.5, 0.0)*full);`,
  view: { ...MOMENTUM_BUBBLES_12.view, customOff: [...MOMENTUM_BUBBLES_12.view.customOff!, 'tsense', 'sense'] },
};

/**
 * Momentum Bubbles 14 (drawing trap): version 13, with a trap's release (any aim stamped inside it) held off wherever
 * the trap reaches at all (from 0.05 of its strength) until it's full, rather than in proportion to its strength: so a
 * trap can be a smooth hill all the way to its middle, whose slope (and so its pull) reaches everywhere in it, drawing
 * bubbles to its middle, without its release acting on the faint outskirts. Pull stronger (trap_pull 0.002).
 */
export const MOMENTUM_BUBBLES_14: RuleDef = {
  ...MOMENTUM_BUBBLES_13,
  name: 'Momentum Bubbles 14 (drawing trap)',
  params: MOMENTUM_BUBBLES_13.params.map((q) => (q.name === 'trap_pull' ? { ...q, value: 0.002 } : q)),
  formula: MOMENTUM_BUBBLES_13.formula.replace(
    'float on = min(al, 1.0)*(1.0 - hold);',
    '// (the release held off wherever the trap reaches, until it\'s full)\nfloat on = min(al, 1.0)*(1.0 - smoothstep(0.0, 0.05, trap)*(1.0 - full));',
  ),
};

/**
 * Momentum Bubbles 15 (funnel trap): version 14, with a trap that steers rather than brakes and pulls. Before, its
 * braking and its pull both faded with its strength, so bubbles that slowed near a trap's faint edge sat there. Now,
 * everywhere it reaches (from 0.02 of its strength), a trap brings bubbles toward a velocity up its slope (to its
 * middle) at trap_speed, easing to nothing at its middle (trap_speed·(1 − trap)), at rate trap_brake: a funnel that
 * draws in whatever is near and stops it in the middle, whichever way it came. Inside any region or trap the speed s
 * follows the bubble's actual speed quickly (at renorm), so what leaves one keeps the speed it leaves with. All a trap
 * does happens where it reaches (reach: from 0.01 of its strength): its sense spreads evenly over all of that and its
 * switch is thrown across all of it, so when it's full the whole of it lets go (before, its faint edge never heard,
 * and held a launched blob back). And a full trap uses up what it sensed (sense_drain), so it closes again once its
 * batch has left rather than staying open while dots stream through, and counts afresh. It counts over all it reaches
 * (small dots don't clump in its middle but keep apart round it, each starving the next), slowly enough (sense_rate
 * 0.0003) that the count spreads evenly over it; and it's a floodgate: it opens once the count passes full_at and stays open until it falls
 * to empty_at, so a passing dot's bump can't open a patch of it, and once open it lets all it gathered go.
 */
export const MOMENTUM_BUBBLES_15: RuleDef = {
  ...MOMENTUM_BUBBLES_14,
  name: 'Momentum Bubbles 15 (funnel trap)',
  reagents: [...MOMENTUM_BUBBLES_14.reagents, 'reach'],
  rest: [...MOMENTUM_BUBBLES_14.rest, 0],
  seed: [...MOMENTUM_BUBBLES_14.seed, null],
  seedNoise: [...MOMENTUM_BUBBLES_14.seedNoise, 0],
  view: { ...MOMENTUM_BUBBLES_14.view, customOff: [...MOMENTUM_BUBBLES_14.view.customOff!, 'reach'] },
  params: [
    ...MOMENTUM_BUBBLES_14.params.filter((q) => q.name !== 'trap_pull').map((q) => (q.name === 'trap_brake' ? { ...q, value: 0.005 } : q.name === 'sense_rate' ? { ...q, value: 0.0003 } : q.name === 'full_gain' ? { ...q, value: 100, max: 3000 } : q)),
    { name: 'trap_speed', value: 0.02, min: 0, max: 0.1 },
    { name: 'sense_drain', value: 0.0005, min: 0, max: 0.01 },
    { name: 'empty_at', value: 0.004, min: 0, max: 1 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_14.paramHints,
    trap_brake: 'How fast a trap brings what\'s in it to its funnel velocity (in toward its middle, easing to nothing there), whichever way it was going',
    trap_speed: 'How fast a trap draws bubbles in toward its middle at its edge (cells a step): it eases to nothing at the middle',
    empty_at: 'Once open, a trap stays open until its count falls to this (below full_at): a floodgate, letting all it gathered go',
    sense_drain: 'How fast a full trap uses up what it sensed: it closes again once what it let go has left (rather than staying open while dots stream through), and counts afresh',
  },
  formula: MOMENTUM_BUBBLES_14.formula
    .replace('float hold = trap*(1.0 - full);', `float hold = reach*(1.0 - full);
// the funnel: in up the trap's slope, trap_speed at its edge, easing to nothing at its middle
float tg = sqrt(x_gradient_trap*x_gradient_trap + y_gradient_trap*y_gradient_trap);
float fv = m*trap_speed*(1.0 - min(trap, 1.0))/max(tg, 1e-6);`)
    .replace('- trap_brake*hold*px + trap_pull*hold*m*x_gradient_trap', '+ trap_brake*hold*(fv*x_gradient_trap - px)')
    .replace('- trap_brake*hold*py + trap_pull*hold*m*y_gradient_trap', '+ trap_brake*hold*(fv*y_gradient_trap - py)')
    // (and inside any region or trap, s follows the bubble's actual speed quickly, so a bubble keeps the speed it
    // leaves with: following at brake, slow now, a blob launched from a trap left with s near 0 and renorm stopped it)
    .replace('+ on*brake*(pl - s) - trap_brake*hold*s;', '+ max(on, hold)*renorm*(pl - s);')
    // (everything a trap does, where it reaches: its sense spread evenly over it and its switch thrown across all of it,
    // so when it's full the whole of it lets go: before, its faint edge never heard and held a launched blob back)
    .replace('float on = min(al, 1.0)*(1.0 - smoothstep(0.0, 0.05, trap)*(1.0 - full));', 'float on = min(al, 1.0)*(1.0 - reach*(1.0 - full));')
    .replace('D_sense*0.5*(laplacian_tsense + trap*laplacian_sense - sense*laplacian_trap)', 'D_sense*0.5*(laplacian_tsense + reach*laplacian_sense - sense*laplacian_reach)')
    .replace('delta_tsense = (trap*sense - tsense)/timestep;', 'delta_tsense = (reach*sense - tsense)/timestep;')
    // (and what it sensed used up while it's full, so it closes once its batch has left, and counts afresh)
    // (counted over all it reaches, rim too: small dots don't clump in its middle but keep apart round it, each starving
    // the next; slowly enough that the count spreads over it evenly)
    .replace('+ sense_rate*trap*(phi - sense);', '+ sense_rate*reach*(phi - sense) - sense_drain*full*sense;')
    // (a floodgate: it opens once the count passes full_at and stays open until it falls to empty_at, so a dot's
    // passing bump can't open it, and once open it lets all go)
    .replace('float lam = clamp(full_gain*(sense - full_at), -0.6, 0.6);', 'float lam = clamp(full_gain*(sense - full_at + (full_at - empty_at)*clamp(full, 0.0, 1.0)), -0.6, 0.6);')
    .replace('delta_full = full_rate*trap*(', 'delta_full = full_rate*reach*(')
    + `
// where the trap reaches (from 0.01 of its strength)
delta_reach = (smoothstep(0.0, 0.01, trap) - reach)/timestep;`,
};

/**
 * Momentum Bubbles 16 (capacitor): version 12, with a trap that soaks dots up rather than holding them (small dots
 * can't be held: stopped, they dissolve or drift apart). A trap (a still field, stamped as a smooth hill) draws bubbles
 * in gently (a funnel: in up its slope at trap_speed, easing to nothing in its middle, at rate trap_brake), and its
 * middle soaks up what reaches it (absorb): their content becomes charge, which is never lost and spreads evenly over
 * the trap and its exit (a second still field, stamped where the trap lets go), so it keeps a natural total. Once the
 * charge passes about full_at, a countdown (timer) runs in its middle; when it's done the trap fires (full, a latch
 * thrown in the middle and spreading over all of it and its exit): its charge becomes content at the exit, filled out as a bubble and already moving along the exit's aim (ax, ay) at launch,
 * until the charge falls to empty_at, when it closes and counts afresh. Also from version 15: in a region or trap the
 * speed s follows the bubble's actual speed quickly, so a bubble keeps the speed it leaves with.
 */
export const MOMENTUM_BUBBLES_16: RuleDef = {
  ...MOMENTUM_BUBBLES_12,
  name: 'Momentum Bubbles 16 (capacitor)',
  reagents: [...MOMENTUM_BUBBLES_12.reagents, 'trap', 'exit', 'reach', 'charge', 'tcharge', 'timer', 'full', 'tfull'],
  rest: [...MOMENTUM_BUBBLES_12.rest, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [...MOMENTUM_BUBBLES_12.seed, null, null, null, null, null, null, null, null],
  seedNoise: [...MOMENTUM_BUBBLES_12.seedNoise, 0, 0, 0, 0, 0, 0, 0, 0],
  params: [
    ...MOMENTUM_BUBBLES_12.params,
    { name: 'trap_brake', value: 0.005, min: 0, max: 0.05 },
    { name: 'trap_speed', value: 0.01, min: 0, max: 0.1 },
    { name: 'absorb', value: 0.01, min: 0, max: 0.1 },
    { name: 'D_charge', value: 0.2, min: 0, max: 0.24 },
    { name: 'full_at', value: 0.03, min: 0, max: 1 },
    { name: 'empty_at', value: 0.004, min: 0, max: 1 },
    { name: 'count_rate', value: 0.001, min: 0, max: 0.02 },
    { name: 'full_gain', value: 1000, min: 1, max: 3000 },
    { name: 'full_rate', value: 0.02, min: 0, max: 0.2 },
    { name: 'emit_rate', value: 0.05, min: 0, max: 0.2 },
    { name: 'emit_phi', value: 0.05, min: 0, max: 0.2 },
    { name: 'launch', value: 0.05, min: 0, max: 0.1 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_12.paramHints,
    trap_brake: 'How fast a trap brings what\'s in it to its funnel velocity (in toward its middle, easing to nothing there), whichever way it was going',
    trap_speed: 'How fast a trap draws bubbles in toward its middle at its edge (cells a step): it eases to nothing at the middle',
    absorb: 'How fast a trap\'s middle soaks up the bubbles that reach it, their content becoming its charge',
    D_charge: 'How fast a trap\'s charge spreads over it (and its exit, and nowhere else)',
    full_at: 'The charge (per cell, spread over the trap) at which a trap starts its countdown to fire: about 0.007 a dot on the Hilbert circuits',
    empty_at: 'Once firing, a trap keeps letting its charge out until it falls to this',
    count_rate: 'How fast a charged trap counts down to firing (about 1/count_rate steps)',
    full_gain: 'How sharply a firing trap closes as its charge falls to empty_at',
    full_rate: 'How fast a trap\'s full latch flips',
    emit_rate: 'How fast a firing trap lets its charge out at its exit, as content',
    emit_phi: 'How fast that content is filled out as a bubble',
    launch: 'How fast (cells a step) what a trap lets out leaves along its exit\'s aim',
  },
  formula: `// the trap (version 16, capacitor): where it reaches (tin; not over its exit) it holds bubbles in a gentle funnel until
// it fires; its middle soaks them up into charge; firing, its charge comes out at its exit as a moving bubble
float tin = smoothstep(0.0, 0.01, trap);
float hold = tin*(1.0 - full)*(1.0 - min(2.0*exit, 1.0));
float soak = absorb*smoothstep(0.3, 0.6, trap)*(1.0 - full);
float emit = emit_rate*full*exit;
float tgl = sqrt(x_gradient_trap*x_gradient_trap + y_gradient_trap*y_gradient_trap);
float fv = m*trap_speed*(1.0 - min(trap, 1.0))/max(tgl, 1e-6);
` + MOMENTUM_BUBBLES_12.formula
    .replace('delta_phi = -carry_phi*adv', 'delta_phi = -soak*phi + emit_phi*full*exit*smoothstep(0.5, 2.0, m)*(1.0 - phi) - carry_phi*adv')
    .replace('delta_m = -carry*div_m', 'delta_m = -soak*m + emit*charge - carry*div_m')
    .replace('float on = min(al, 1.0);', '// (and the gates held off where the trap holds)\nfloat on = min(al, 1.0)*(1.0 - hold);')
    .replace('delta_px = (1.0 - on)*renorm*rx', 'delta_px = (1.0 - on)*(1.0 - hold)*renorm*rx + trap_brake*hold*(fv*x_gradient_trap - px) - soak*px + emit*charge*launch*ax')
    .replace('delta_py = (1.0 - on)*renorm*ry', 'delta_py = (1.0 - on)*(1.0 - hold)*renorm*ry + trap_brake*hold*(fv*y_gradient_trap - py) - soak*py + emit*charge*launch*ay')
    .replace('+ on*brake*(pl - s);', '+ max(on, hold)*renorm*(pl - s) - soak*s + emit*charge*launch;')
    + `
// the trap and its exit: still, as stamped; reach: where either is
delta_trap = 0.0;
delta_exit = 0.0;
delta_reach = (smoothstep(0.0, 0.01, trap + exit) - reach)/timestep;
// the charge: what it soaked up, spread over all it reaches (and not out of it), let out at the exit when firing
delta_charge = D_charge*0.5*(laplacian_tcharge + reach*laplacian_charge - charge*laplacian_reach) + soak*m - emit*charge;
delta_tcharge = (reach*charge - tcharge)/timestep;
// the countdown, and the decision, in the trap's middle only (where the charge gathers): up while charged past full_at
// (not firing), back down while not; reset by firing
float core = smoothstep(0.3, 0.6, trap);
float charged = smoothstep(0.8*full_at, 1.2*full_at, charge);
delta_timer = core*(count_rate*charged*(1.0 - full)*(1.0 - timer) - count_rate*(1.0 - charged)*timer - 0.01*full*timer);
// full: a latch, thrown in the middle when the countdown's done and let go when the charge has fallen to empty_at
// (nudged off 0 and 1, which are resting points too), spreading from there over all the trap reaches and its exit, so
// they all follow the middle (deciding everywhere, the exit, drained of charge first, never fired)
float lam = clamp(mix(20.0*(timer - 0.9), full_gain*(charge - empty_at), clamp(full, 0.0, 1.0)), -0.6, 0.6);
delta_full = D_charge*0.5*(laplacian_tfull + reach*laplacian_full - full*laplacian_reach) + full_rate*core*(full*(1.0 - full)*(full - 0.5 + lam) + max(lam - 0.5, 0.0)*(1.0 - full) + min(lam + 0.5, 0.0)*full);
delta_tfull = (reach*full - tfull)/timestep;`,
  view: { ...MOMENTUM_BUBBLES_12.view, customOff: [...MOMENTUM_BUBBLES_12.view.customOff!, 'reach', 'tcharge', 'tfull'] },
};

/**
 * Momentum Bubbles 17 (gathering trap): version 15, with a trap that gathers dots into one and lets it go whole. Small
 * dots stopped in a trap faded or kept apart (each starving the next of substrate), so the trap feeds substrate
 * (trap_feed) and draws them firmly to its middle, where they touch and join. It counts what's in its middle (where the
 * joined blob sits), decides there (a floodgate: open past full_at, closed again at empty_at), and the decision spreads
 * from its middle over all of it, so it lets go as a whole (deciding everywhere, its rim, holding less, lagged).
 */
export const MOMENTUM_BUBBLES_17: RuleDef = {
  ...MOMENTUM_BUBBLES_15,
  name: 'Momentum Bubbles 17 (gathering trap)',
  reagents: [...MOMENTUM_BUBBLES_15.reagents, 'tfull'],
  rest: [...MOMENTUM_BUBBLES_15.rest, 0],
  seed: [...MOMENTUM_BUBBLES_15.seed, null],
  seedNoise: [...MOMENTUM_BUBBLES_15.seedNoise, 0],
  params: [
    ...MOMENTUM_BUBBLES_15.params.map((q) => (q.name === 'trap_speed' ? { ...q, value: 0.02 } : q)),
    { name: 'trap_feed', value: 0.05, min: 0, max: 0.5 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_15.paramHints,
    trap_feed: 'How fast a trap feeds substrate to what it holds, so small dots in it neither fade nor starve each other apart, and join',
    full_at: 'The share of a trap\'s middle filled with bubble at which it opens and lets go',
  },
  formula: MOMENTUM_BUBBLES_15.formula
    .replace('delta_u = D_u*laplacian_u', '// (fed in a trap)\ndelta_u = trap_feed*trap*(1.0 - u) + D_u*laplacian_u')
    // (counted in its middle, where the joined blob sits)
    .replace('+ sense_rate*reach*(phi - sense) - sense_drain*full*sense;', '+ sense_rate*smoothstep(0.5, 0.8, trap)*(phi - sense) - sense_drain*full*sense;')
    .replace('delta_full = full_rate*reach*(', 'delta_full = D_sense*0.5*(laplacian_tfull + reach*laplacian_full - full*laplacian_reach) + full_rate*smoothstep(0.5, 0.8, trap)*(')
    + '\n// (the decision, made in the middle, spread over all the trap)\ndelta_tfull = (reach*full - tfull)/timestep;',
  view: { ...MOMENTUM_BUBBLES_15.view, customOff: [...MOMENTUM_BUBBLES_15.view.customOff!, 'tfull'] },
};

/**
 * Momentum Bubbles 18 (launching trap): version 17, with a cleaner launch. In 17 the decision spread out from the
 * trap's middle by diffusion, taking thousands of steps to reach its rim, so a launched blob was still held and drawn
 * back there, stalled at the exit, tore, and gathered everything still arriving (asked for ~5 dots, it let go ~12). Here
 * the decision (opened) floods out from the middle over all the trap within a few dozen steps (each cell the most open of
 * its neighbours, less a little), so all of it lets go at once. What it launches is marked free, the mark carried with
 * the bubble: while it lasts the trap neither holds nor draws it back, so the trap can shut again as soon as it has
 * left the middle (its count falling faster than it rises, sense_fall), braking harder (trap_brake 0.01) what comes
 * next, and the mark wears off once the bubble is out of the trap's reach (free_decay).
 */
export const MOMENTUM_BUBBLES_18: RuleDef = {
  ...MOMENTUM_BUBBLES_17,
  name: 'Momentum Bubbles 18 (launching trap)',
  reagents: [...MOMENTUM_BUBBLES_17.reagents, 'opened', 'free', 'gfree'],
  rest: [...MOMENTUM_BUBBLES_17.rest, 0, 0, 0],
  seed: [...MOMENTUM_BUBBLES_17.seed, null, null, null],
  seedNoise: [...MOMENTUM_BUBBLES_17.seedNoise, 0, 0, 0],
  params: [
    ...MOMENTUM_BUBBLES_17.params.map((q) => (q.name === 'trap_brake' ? { ...q, value: 0.01 } : q)),
    { name: 'sense_fall', value: 0.02, min: 0, max: 0.1 },
    { name: 'free_decay', value: 0.01, min: 0, max: 0.1 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_17.paramHints,
    sense_fall: 'How fast a trap\'s count falls once its middle empties (faster than it rises, so it shuts soon after letting go)',
    free_decay: 'How fast the free mark wears off a launched bubble once it\'s out of the trap\'s reach (inside it, 1/20 of this)',
  },
  view: { ...MOMENTUM_BUBBLES_17.view, customOff: [...MOMENTUM_BUBBLES_17.view.customOff!, 'gfree'] },
  formula: MOMENTUM_BUBBLES_17.formula
    // (held and released by opened, the decision flooded out from the middle)
    // (and a bubble marked free, launched, not held)
    .replace('float hold = reach*(1.0 - full);', 'float fr = min(free, 1.0);\nfloat hold = reach*(1.0 - opened)*(1.0 - fr);')
    .replace('float on = min(al, 1.0)*(1.0 - reach*(1.0 - full));', 'float on = min(al, 1.0)*(1.0 - reach*(1.0 - opened)*(1.0 - fr));')
    // (counted in its middle, rising at sense_rate, falling at sense_fall)
    .replace('+ sense_rate*smoothstep(0.5, 0.8, trap)*(phi - sense)', '+ smoothstep(0.5, 0.8, trap)*(sense_rate*max(phi - sense, 0.0) + sense_fall*min(phi - sense, 0.0))')
    + `
// opened: the decision, made in the middle (full there), flooding out over all the trap within a few dozen steps (each
// cell the most open of its neighbours, less a little), and ebbing as fast once the middle closes
delta_opened = (reach*max(smoothstep(0.5, 0.8, trap)*smoothstep(0.5, 0.9, full), max(max(north_opened, south_opened), max(east_opened, west_opened)) - 0.01) - opened)/timestep;
// free: marked on what an open trap launches, carried with the bubble (upwind, as phi) and spread through it as content
// is (held in at its edge: wiped at the edge, it drained out of a blob in ~70 steps), wearing off at free_decay once out
// of the trap's reach (1/20 of that in it)
float advf = max(vx, 0.0)*(free - west_free) + min(vx, 0.0)*(east_free - free) + max(vy, 0.0)*(free - south_free) + min(vy, 0.0)*(north_free - free);
delta_free = -carry_phi*advf + D_m*0.5*(laplacian_gfree + g*laplacian_free - free*laplacian_g) + 0.05*opened*smoothstep(0.3, 0.7, phi)*(1.0 - free) - free_decay*(1.0 - 0.95*reach)*free;
delta_gfree = (g*free - gfree)/timestep;`,
};

/**
 * Road tips (Momentum Bubbles 19): Momentum Bubbles 18's solitons as the growing tips of a road network, no gates or
 * traps. Each tip coasts straight at its own speed, laying road behind it (road: 0 to 1 as laid, then ageing toward 2)
 * and the road's direction (rdx, rdy). A clock carried in each tip ticks over every road length (clock_rate) and drops a
 * bud on the road beneath it; once the tip has gone, the bud ripens (ripen) and hatches a new soliton heading off at
 * right angles to the road, to the side the paintable side field says, and is spent. A tip that has gone a little way
 * and runs onto old road dies there, ending in a T-junction.
 */
export const MOMENTUM_BUBBLES_19: RuleDef = {
  ...MOMENTUM_BUBBLES_18,
  name: 'Momentum Bubbles 19 (road tips)',
  description:
    'Solitons as the growing tips of a road network: each coasts straight, laying road (road, the network: 1 laid, ' +
    'ageing toward 2) and its direction behind it, and every road length (clock_rate) drops a bud that, once the tip has ' +
    'gone, ripens and hatches a new tip heading off at right angles, to the side the side field says (paintable). A tip ' +
    'that has gone a little way and runs onto old road dies there: a T-junction.',
  reagents: [...MOMENTUM_BUBBLES_18.reagents, 'road', 'rdx', 'rdy', 'clock', 'bud'],
  rest: [...MOMENTUM_BUBBLES_18.rest, 0, 0, 0, 0, 0],
  seed: [...MOMENTUM_BUBBLES_18.seed, null, null, null, null, null],
  seedNoise: [...MOMENTUM_BUBBLES_18.seedNoise, 0, 0, 0, 0, 0],
  params: [
    ...MOMENTUM_BUBBLES_18.params.map((q) => (q.name === 'aim_speed' ? { ...q, value: 0.03 } : q)),
    { name: 'tip_speed', value: 0.03, min: 0, max: 0.08 },
    { name: 'clock_rate', value: 0.0005, min: 0, max: 0.005 },
    { name: 'ripen', value: 0.002, min: 0, max: 0.02 },
    { name: 'birth', value: 0.02, min: 0, max: 0.2 },
    { name: 'child_m', value: 3, min: 1, max: 20 },
    { name: 'kill', value: 0.02, min: 0, max: 0.2 },
    { name: 'age_rate', value: 0.0003, min: 0, max: 0.005 },
    { name: 'side', value: 0.5, min: 0, max: 1 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_18.paramHints,
    tip_speed: 'How fast a new tip sets off (cells a step)',
    aim_speed: 'How fast a tip is held to going along its heading (cells a step)',
    clock_rate: 'How often a tip drops a bud: once every 1/clock_rate steps, so its road length is about tip_speed/clock_rate (its clock, its age in road lengths)',
    ripen: 'How fast a bud ripens once its tip has gone, before it hatches (it takes about 1/ripen steps)',
    birth: 'How fast a ripe bud hatches into a new tip',
    child_m: 'The content a new tip hatches with, per cell (a soliton holds about 3 in its middle)',
    kill: 'How fast a tip dies on old road (once it has gone a little way)',
    age_rate: 'How fast road ages (from laid, 1, toward old, 2): tips die only on old road, not their own fresh trail',
    side: 'Which side of the road a bud hatches toward: under a half one side, over it the other (painted as smooth noise to start)',
  },
  paintable: ['side'],
  view: { reagent: 'road', low: 0, high: 1, customGamma: 1 },
  formula: MOMENTUM_BUBBLES_18.formula
    // (a ripe bud hatches a tip; a tip dies on old road)
    .replace('delta_phi = -carry_phi*adv + D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda);',
      `// a ripe bud (1.8-2) hatching; a tip that has gone a little way (its clock past 0.3) dying on old road
float hatch = smoothstep(1.8, 1.95, bud)*(1.0 - smoothstep(2.05, 2.2, bud));
float dying = kill*smoothstep(0.5, 0.9, road - 1.0)*smoothstep(0.25, 0.35, clock);
delta_phi = -carry_phi*adv + D_phi*laplacian_phi + well*phi*(1.0 - phi)*(phi - 0.5 + lambda) + birth*hatch*(1.0 - phi) - dying*phi;`)
    .replace('- m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi);',
      '- m_inward*0.5*(laplacian_mphi - phi*laplacian_m + m*laplacian_phi) + birth*hatch*(child_m - m) - dying*m;')
    .replace('- p_drag*px;', `- p_drag*px + 0.05*hatch*(m*tip_speed*bx - px) - dying*px;`)
    .replace('- p_drag*py;', `- p_drag*py + 0.05*hatch*(m*tip_speed*by - py) - dying*py;`)
    .replace('float rx = s*px/max(pl, 1e-3) - px;',
      `float rx = s*px/max(pl, 1e-3) - px;
// a hatching tip's heading: at right angles to the road it hatches on, to side's side
float rdl = sqrt(rdx*rdx + rdy*rdy) + 1e-6;
// (one side or the other, full strength: a weak push near a half let the tip leave askew)
float sd = clamp(100.0*(side - 0.5), -1.0, 1.0);
float bx = -sd*rdy/rdl;
float by = sd*rdx/rdl;`)
    // (the aim regions are each tip's heading here: set as it hatches, carried with it)
    .replace('delta_ax = 0.0;\ndelta_ay = 0.0;', `// the aim: each tip's heading, set as it hatches (at right angles to the road, to side's side), one value through the
// tip, each cell in it taking the strongest of its own and its neighbours' (carried upwind as phi, it leaked out of a
// 3-cell tip within a few hundred steps and the tip wandered off askew); 0 outside tips. The aim's grip holds the tip to it
float hax = ax;
float hay = ay;
float hl = ax*ax + ay*ay;
float wn = step(hl, north_ax*north_ax + north_ay*north_ay);
hax = mix(hax, north_ax, wn); hay = mix(hay, north_ay, wn); hl = mix(hl, north_ax*north_ax + north_ay*north_ay, wn);
float ws = step(hl, south_ax*south_ax + south_ay*south_ay);
hax = mix(hax, south_ax, ws); hay = mix(hay, south_ay, ws); hl = mix(hl, south_ax*south_ax + south_ay*south_ay, ws);
float we = step(hl, east_ax*east_ax + east_ay*east_ay);
hax = mix(hax, east_ax, we); hay = mix(hay, east_ay, we); hl = mix(hl, east_ax*east_ax + east_ay*east_ay, we);
float ww = step(hl, west_ax*west_ax + west_ay*west_ay);
hax = mix(hax, west_ax, ww); hay = mix(hay, west_ay, ww);
float inside = smoothstep(0.05, 0.15, phi);
delta_ax = (inside*mix(hax, bx, hatch) - ax)/timestep;
delta_ay = (inside*mix(hay, by, hatch) - ay)/timestep;`)
    .replace('+ s_relax*(pl - s)', '+ s_relax*(pl - s) + 0.05*hatch*(m*tip_speed - s)')
    + `
// road: laid where a tip is (to 1), then ageing toward 2; and the way it was laid (the tip's heading)
delta_road = 0.05*smoothstep(0.1, 0.3, phi)*max(1.0 - road, 0.0) + age_rate*smoothstep(0.5, 0.9, road)*max(2.0 - road, 0.0);
// (held once a bud there is ripening: turning toward the new tip as it formed, it tilted the tip's heading ~5°)
float lay = 0.05*smoothstep(0.1, 0.3, phi)*smoothstep(0.03, 0.1, pl)*(1.0 - smoothstep(1.1, 1.3, bud));
delta_rdx = lay*(px/max(pl, 1e-4) - rdx);
delta_rdy = lay*(py/max(pl, 1e-4) - rdy);
// clock: the tip's age, in road lengths, one value through it, each cell in it taking the most of its own and its
// neighbours' (so the cells it moves into pick it up, and all of it ticks together), ticking up at clock_rate; 0 outside
// tips (a reset at 1 settled just short of it, held there by the neighbours, and dropped buds all the way)
float cm = max(max(clock, max(north_clock, south_clock)), max(east_clock, west_clock));
delta_clock = (smoothstep(0.05, 0.15, phi)*(cm + clock_rate) - clock)/timestep;
// bud: dropped (to 1) under a tip for a while each time its clock passes a whole number (from 1); ripening toward 2 once the tip has gone;
// hatching from 1.8, then spent (3) as soon as its new tip has formed (slower, it went on feeding phi in as the tip left,
// and a second tip budded off behind it)
// (briefly, so it's a spot, not a streak along the road, whose far end pulled the new tip askew as it hatched)
float drop = smoothstep(0.98, 1.0, clock)*(1.0 - smoothstep(0.004, 0.006, clock - floor(clock)));
delta_bud = 0.3*drop*smoothstep(0.1, 0.3, phi)*max(1.0 - bud, 0.0) + ripen*smoothstep(0.5, 0.9, bud)*(1.0 - smoothstep(0.02, 0.08, phi))*max(2.0 - bud, 0.0) + 0.3*hatch*smoothstep(0.3, 0.5, phi)*(3.0 - bud)
  // (and spent through all of it once any is, so the rest of the bud doesn't ripen again and hatch more)
  + 0.5*smoothstep(0.5, 0.9, bud)*smoothstep(2.5, 2.9, max(max(north_bud, south_bud), max(east_bud, west_bud)))*(3.0 - bud);`,
};

/** A formula with reagent `from` renamed `to` in every name it's used by (delta_, laplacian_, north_...), not in longer
 * names (params like from_rate) or comments. */
function renameReagent(formula: string, from: string, to: string): string {
  const re = new RegExp(`(?<![A-Za-z0-9])${from}(?![A-Za-z0-9_])`, 'g');
  return formula.split('\n').map((line) => {
    const at = line.indexOf('//');
    return at < 0 ? line.replace(re, to) : line.slice(0, at).replace(re, to) + line.slice(at);
  }).join('\n');
}

/**
 * Road tips 2 (Momentum Bubbles 20): Momentum Bubbles 19, with tips that die where they cross any established road
 * running another way (fresh too, not only old road: tips crossed fresh roads and ran into each other, merging into
 * ragged clumps), and a minimum block size: near (the trap's unused sense reagent, renamed), a blur of old road
 * reaching about sqrt(D_near/near_rate) cells, spends a ripe bud without hatching where it's over near_max.
 */
export const MOMENTUM_BUBBLES_20: RuleDef = {
  ...MOMENTUM_BUBBLES_19,
  name: 'Momentum Bubbles 20 (road tips 2)',
  description:
    'Road tips, tidier: as Momentum Bubbles 19, solitons grow a road network (road), each tip dropping buds that hatch new ' +
    'tips at right angles, but a tip dies wherever it crosses a road running another way, fresh or old, so streets end in ' +
    'T-junctions rather than crossing and running into each other; and a bud too near old road (near, over near_max) ' +
    'is spent without hatching, so blocks stop dividing once they\'re small.',
  reagents: MOMENTUM_BUBBLES_19.reagents.map((r) => (r === 'sense' ? 'near' : r)),
  params: [
    ...MOMENTUM_BUBBLES_19.params.map((q) => (q.name === 'kill' ? { ...q, value: 0.05 } : q)),
    { name: 'D_near', value: 0.2, min: 0, max: 0.25 },
    { name: 'near_rate', value: 0.0005, min: 0.00005, max: 0.01 },
    { name: 'near_max', value: 0.06, min: 0, max: 0.3 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_19.paramHints,
    kill: 'How fast a tip dies on a road running another way, or on old road (once it has gone a little way)',
    D_near: 'How fast near spreads out from old road',
    near_rate: 'How fast near follows the old road (with D_near, its reach: about sqrt(D_near/near_rate) cells)',
    near_max: 'How near old road a bud can be and still hatch: lower, bigger blocks',
  },
  formula: renameReagent(MOMENTUM_BUBBLES_19.formula, 'sense', 'near')
    .replace(/delta_near = [^\n]*\n/, '// near: how near old road this is (a blur of it), so buds near it are spent without hatching: a minimum block size\ndelta_near = D_near*laplacian_near + near_rate*(smoothstep(0.3, 0.7, road - 1.0) - near);\n')
    .replace('float hatch = smoothstep(1.8, 1.95, bud)*(1.0 - smoothstep(2.05, 2.2, bud));',
      `float crowded = smoothstep(near_max, 1.5*near_max, near);
float ripe = smoothstep(1.8, 1.95, bud)*(1.0 - smoothstep(2.05, 2.2, bud));
float hatch = ripe*(1.0 - crowded);
// crossing: on an established road (|rd| near 1) running another way from this tip's heading (its own trail runs its way)
float rdn = sqrt(rdx*rdx + rdy*rdy);
float hdl = sqrt(ax*ax + ay*ay) + 1e-6;
float crossing = smoothstep(0.6, 0.8, rdn)*(1.0 - smoothstep(0.5, 0.8, abs(rdx*ax + rdy*ay)/(rdn*hdl + 1e-6)))*smoothstep(0.3, 0.6, hdl);`)
    .replace('float dying = kill*smoothstep(0.5, 0.9, road - 1.0)*smoothstep(0.25, 0.35, clock);',
      'float dying = kill*max(smoothstep(0.5, 0.9, road - 1.0), crossing)*smoothstep(0.25, 0.35, clock);')
    .replace('+ 0.3*hatch*smoothstep(0.3, 0.5, phi)*(3.0 - bud)\n',
      '+ 0.3*hatch*smoothstep(0.3, 0.5, phi)*(3.0 - bud) + 0.3*ripe*crowded*(3.0 - bud)\n'),
};

/**
 * Road tips 3 (Momentum Bubbles 21): Momentum Bubbles 20 with main roads wide and side roads thinner, and less regular
 * splitting. Each tip carries a width (the trap's unused full, renamed; the first tip's stamped), one value through the
 * tip as its clock is; a tip hatches at thin × the width of the road it hatches from. street (the trap's unused tfull,
 * renamed) is the streets as they'd be drawn: laid at the tip's width along its middle and widened out from there, a cell
 * a step down to nothing (a soft cell at its edge). pace (paintable, fine noise) speeds or slows each tip's clock where
 * it is (0.4 to 1.6 times), so road lengths vary.
 */
export const MOMENTUM_BUBBLES_21: RuleDef = {
  ...MOMENTUM_BUBBLES_20,
  name: 'Momentum Bubbles 21 (road tips 3)',
  description:
    'Road tips with wide main roads and thinner side roads: as Momentum Bubbles 20, solitons grow a road network, but each ' +
    'tip carries a width, and the tips it hatches are thinner (thin times its width), so streets (street, the drawn map) ' +
    'are widest on the first road and thinner at each branching. Where buds drop varies too (pace, paintable, fine noise: ' +
    'faster or slower clocks), so blocks vary in length.',
  reagents: MOMENTUM_BUBBLES_20.reagents.map((r) => (r === 'full' ? 'width' : r === 'tfull' ? 'street' : r)),
  params: [
    ...MOMENTUM_BUBBLES_20.params,
    { name: 'thin', value: 0.6, min: 0.2, max: 1 },
    { name: 'pace', value: 0.5, min: 0, max: 1 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_20.paramHints,
    thin: 'How much thinner each branching\'s roads are than the road they branch from (times its width)',
    pace: 'How fast tips\' clocks run here (0: 0.4 times clock_rate, 1: 1.6 times), so roads are longer or shorter between branchings (painted as fine noise to start)',
  },
  paintable: ['side', 'pace'],
  view: { reagent: 'street', low: 0, high: 1, customGamma: 1 },
  formula: renameReagent(renameReagent(MOMENTUM_BUBBLES_20.formula, 'full', 'width'), 'tfull', 'street')
    .replace(/delta_width = [^\n]*\n/, `// width: the tip's (its road's half width, in cells), one value through it as its clock is; a hatching tip thin times the
// width of the road it hatches from (street there, at the road's middle)
float wm = max(max(width, max(north_width, south_width)), max(east_width, west_width));
delta_width = (smoothstep(0.05, 0.15, phi)*mix(wm, thin*street, hatch) - width)/timestep;
`)
    .replace(/delta_street = [^\n]*\n/, `// street: the streets as drawn, laid at the tip's width along its middle and widened from there, a cell a step lower
// each cell out (so each road is about twice its width across, with a soft cell at its edge)
float sm = max(max(north_street, south_street), max(east_street, west_street));
delta_street = (max(max(street, smoothstep(0.2, 0.4, phi)*width), sm - 1.0) - street)/timestep;
`)
    .replace('delta_clock = (smoothstep(0.05, 0.15, phi)*(cm + clock_rate) - clock)/timestep;',
      'delta_clock = (smoothstep(0.05, 0.15, phi)*(cm + clock_rate*(0.4 + 1.2*pace)) - clock)/timestep;'),
};

/**
 * Road tips 4 (Momentum Bubbles 22): Momentum Bubbles 21 with roads that aren't all square to each other: each tip
 * hatches turned a little off the right angle, by wander × (2·bend − 1) radians, bend paintable (smooth noise), then runs
 * straight. (Turning a tip's heading as it went, even by 3e-5 radians a step, drained its content until it died.)
 */
export const MOMENTUM_BUBBLES_22: RuleDef = {
  ...MOMENTUM_BUBBLES_21,
  name: 'Momentum Bubbles 22 (road tips 4)',
  description:
    'Road tips with roads not all square to each other: as Momentum Bubbles 21 (wide main roads, thinner side roads, ' +
    'varied spacing), but each tip hatches turned a little off the right angle, one way or the other as the bend field ' +
    'says (paintable), so roads run a little askew of each other.',
  params: [
    ...MOMENTUM_BUBBLES_21.params,
    { name: 'wander', value: 0.1, min: 0, max: 0.5 },
    { name: 'bend', value: 0.5, min: 0, max: 1 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_21.paramHints,
    wander: 'How far off the right angle a tip can hatch (radians, at bend 0 or 1: 0.1 is about 6°)',
    bend: 'Which way and how far off the right angle tips hatch here (0: one way, 1: the other, a half: square; painted as smooth noise to start)',
  },
  paintable: [...MOMENTUM_BUBBLES_21.paintable, 'bend'],
  formula: MOMENTUM_BUBBLES_21.formula
    .replace('delta_ax = (inside*mix(hax, bx, hatch) - ax)/timestep;\ndelta_ay = (inside*mix(hay, by, hatch) - ay)/timestep;',
      `// (hatching turned a little off the right angle, as bend says)
float turn = wander*(2.0*bend - 1.0);
delta_ax = (inside*mix(hax, bx*cos(turn) - by*sin(turn), hatch) - ax)/timestep;
delta_ay = (inside*mix(hay, bx*sin(turn) + by*cos(turn), hatch) - ay)/timestep;`),
};

/**
 * Road tips 5 (Momentum Bubbles 23): roads as wide as the tips that lay them, big tips for main roads, which meander.
 * A soliton of 3 cells holds together moving only near the grid's axes (at 22° it falls apart within ~2500 steps, in
 * Momentum Bubbles 18 too), but a big bubble travels any way (radius 10 at 22°: ~16% of its content over 6000 steps),
 * so here a road's width is its tip's size: the first tip is big (radius ~16), and each bud drops only in the middle of
 * its tip, a patch thin times its radius, so each branching's tips are smaller, down to the 3-cell soliton. depth (the
 * trap's unused tsense, renamed) is each cell's distance in from its tip's edge, and width the tip's radius (its deepest
 * cell, one value through it). A tip's heading turns as it goes, by meander × width × (2·bend − 1) radians a step, so
 * big tips wind and the small ones (under radius 3) run straight on the axes. Tips are fed (tip_feed: content eases up
 * toward child_m), as moving bubbles lose content to their wake. A big bud ripens only once its tip has left all of it
 * (cover, the display-only aim renamed: the most phi over the bud, flooded through it), so it hatches all at once: ripening
 * from the back as the tip left, its back hatched first, was marked spent, and only a scrap of it formed a tip. And once
 * ripe, cover is the least phi over it, and the bud is spent only when all of it is well formed: spent per cell, the
 * first edges to fill marked it all spent and broke off as two little tips, the rest fading. A tip's clock runs slower
 * the wider it is (by spacing/radius from radius spacing up), so wide roads branch less often, and a wide tip has time
 * to leave its parent's road before it can die crossing one (the first hatched mid-size tip, still on it, died);
 * and a tip's clock is held at 0 while it hatches (a big bud takes a few hundred steps to fill, and its clock ran on).
 * A big tip hatches with more content a cell (bud_m, from radius 2 to 5; child_m for the smallest): at 3 a cell a
 * radius-10 tip stalled, shed two little tips off its front and wore away; at 5 it grew bigger than its parent;
 * and it's filled only as its phi rises (refilled to the end, the content flowed out as it spread, and some grew as big as
 * their parents). Tips don't die over spent buds, where they hatched (a wide one, slow to leave its parent's road, was
 * killed at its back for crossing it). street is simply where tips have been: the drawn map.
 */
export const MOMENTUM_BUBBLES_23: RuleDef = {
  ...MOMENTUM_BUBBLES_21,
  name: 'Momentum Bubbles 23 (road tips 5)',
  description:
    'Road tips with roads as wide as their tips: the first tip is a big bubble, laying a wide main road that meanders ' +
    '(meander, bend), and every so often (pace) drops a bud in its middle that hatches a smaller tip at right angles, to ' +
    'the side the side field says; theirs are smaller again (thin), down to the smallest soliton, whose roads run dead ' +
    'straight. Tips die where they cross a road running another way (T-junctions), and buds near old road are spent ' +
    '(near), so the map finishes. street is the drawn map.',
  reagents: MOMENTUM_BUBBLES_21.reagents.map((r) => (r === 'tsense' ? 'depth' : r === 'aim' ? 'cover' : r)),
  params: [
    ...MOMENTUM_BUBBLES_21.params,
    { name: 'meander', value: 0.000006, min: 0, max: 0.00005 },
    { name: 'bud_m', value: 4.3, min: 1, max: 8 },
    { name: 'spacing', value: 3, min: 1, max: 20 },
    { name: 'tip_feed', value: 0.002, min: 0, max: 0.02 },
    { name: 'bend', value: 0.5, min: 0, max: 1 },
  ],
  paramHints: {
    ...MOMENTUM_BUBBLES_21.paramHints,
    thin: 'How much smaller each branching\'s tips are than the tip that drops them (times its radius), and so their roads narrower',
    meander: 'How fast a tip\'s heading turns, per cell of its radius (radians a step at bend 0 or 1; tips under radius 3 don\'t turn)',
    bud_m: 'Content a cell a big tip hatches with (from radius 5; the smallest hatch with child_m)',
    spacing: 'Tips wider than this (radius) branch less often, by spacing/radius: wide roads have side roads further apart',
    tip_feed: 'How fast a tip\'s content is topped up toward child_m (moving bubbles lose content to their wake)',
    bend: 'Which way and how much roads turn here (0: one way, 1: the other, a half: straight; painted as smooth noise to start)',
  },
  paintable: [...MOMENTUM_BUBBLES_21.paintable, 'bend'],
  formula: renameReagent(renameReagent(MOMENTUM_BUBBLES_21.formula, 'tsense', 'depth'), 'aim', 'cover')
    // (the clock slower for wide tips)
    .replace('smoothstep(0.05, 0.15, phi)*(cm + clock_rate*(0.4 + 1.2*pace))', '(1.0 - smoothstep(0.0, 0.1, hatch))*smoothstep(0.05, 0.15, phi)*(cm + clock_rate*(0.4 + 1.2*pace)*min(spacing/max(width, 0.1), 1.0))')
    // (no dying over spent buds)
    .replace('*smoothstep(0.25, 0.35, clock);', '*smoothstep(0.25, 0.35, clock)*(1.0 - smoothstep(2.5, 2.9, bud));')
    // (big tips hatched with more content a cell)
    .replace('+ birth*hatch*(child_m - m)', '+ birth*hatch*(1.0 - phi)*(mix(child_m, bud_m, smoothstep(2.0, 5.0, width)) - m)')
    // (tips fed in their middles)
    .replace('+ birth*hatch*(child_m - m) - dying*m;', '+ birth*hatch*(child_m - m) - dying*m + tip_feed*smoothstep(0.3, 0.5, phi)*max(child_m - m, 0.0);')
    // (the heading turning as it goes, the more the bigger the tip; not under radius 3)
    .replace('delta_ax = (inside*mix(hax, bx, hatch) - ax)/timestep;\ndelta_ay = (inside*mix(hay, by, hatch) - ay)/timestep;',
      `float turn = meander*width*smoothstep(3.0, 5.0, width)*(2.0*bend - 1.0);
delta_ax = (inside*mix(hax - turn*hay, bx, hatch) - ax)/timestep;
delta_ay = (inside*mix(hay + turn*hax, by, hatch) - ay)/timestep;`)
    // (near from older road only: a wide road's own, aged ~0.4 by the time its buds ripen, counted as too near)
    .replace('near_rate*(smoothstep(0.3, 0.7, road - 1.0) - near)', 'near_rate*(smoothstep(0.6, 0.9, road - 1.0) - near)')
    .replace(/delta_depth = [^\n]*\n/, `// depth: each cell's distance in from its tip's edge (the least of its neighbours', plus one), 0 outside tips
float dmin = min(min(north_depth, south_depth), min(east_depth, west_depth));
delta_depth = (smoothstep(0.4, 0.6, phi)*min(dmin + 1.0, 60.0) - depth)/timestep;
`)
    .replace(/\/\/ width: the tip's[\s\S]*?delta_width = [^\n]*\n/, `// width: the tip's radius, its deepest cell, one value through it (each cell the most of its own depth and its
// neighbours' widths, less a little, so it follows the tip as it shrinks)
float wm = max(max(north_width, south_width), max(east_width, west_width));
delta_width = (smoothstep(0.05, 0.15, phi)*max(depth, wm - 0.02) - width)/timestep;
`)
    .replace(/\/\/ street: the streets as drawn[\s\S]*?delta_street = [^\n]*\n/, `// street: where tips have been, the drawn map (each road as wide as its tip)
delta_street = (max(street, smoothstep(0.2, 0.5, phi)) - street)/timestep;
`)
    // (cover: the most phi over each bud, so it ripens all at once; and spent once its new tip is well formed)
    .replace(/delta_cover = [^\n]*\n/, `// cover: over each bud, ripening, the most phi (flooded through it, ebbing 0.01 a step), so it ripens all at once when its tip
// has gone; ripe, the least (out of the bud counting as 1), so it's spent only once all of it has formed
float inb = smoothstep(0.5, 0.9, bud);
float ripeb = smoothstep(1.7, 1.8, bud);
float cmax = max(max(north_cover, south_cover), max(east_cover, west_cover));
float cmin = min(min(mix(1.0, north_cover, smoothstep(0.5, 0.9, north_bud)), mix(1.0, south_cover, smoothstep(0.5, 0.9, south_bud))),
  min(mix(1.0, east_cover, smoothstep(0.5, 0.9, east_bud)), mix(1.0, west_cover, smoothstep(0.5, 0.9, west_bud))));
delta_cover = (inb*mix(max(phi, cmax - 0.01), min(phi, cmin + 0.01), ripeb) - cover)/timestep;
`)
    .replace('ripen*smoothstep(0.5, 0.9, bud)*(1.0 - smoothstep(0.02, 0.08, phi))', 'ripen*smoothstep(0.5, 0.9, bud)*(1.0 - (1.0 - smoothstep(1.7, 1.8, bud))*smoothstep(0.02, 0.08, cover))')
    .replace('0.3*hatch*smoothstep(0.3, 0.5, phi)*(3.0 - bud)', '0.3*hatch*smoothstep(0.6, 0.8, cover)*(3.0 - bud)')
    // (buds dropped only in the tip's middle, a patch thin times its radius, so the new tip is smaller)
    .replace('delta_bud = 0.3*drop*smoothstep(0.1, 0.3, phi)*max(1.0 - bud, 0.0)',
      'float rchild = max(thin*width, 1.0);\ndelta_bud = 0.3*drop*smoothstep(0.1, 0.3, phi)*smoothstep(width - rchild - 0.5, width - rchild + 0.5, depth)*max(1.0 - bud, 0.0)'),
};

/**
 * Mud cracking: a drying layer stuck to its bed, as phase-field fracture (Francfort–Marigo / Bourdin; the AT1
 * threshold form of Pham et al.). Moisture m evaporates and the layer wants to shrink by shrink·(1 − m); its
 * displacement (ux, uy) relaxes towards balance against a spring to the bed (grip), so stress builds as it dries.
 * Damage d (0 intact, 1 cracked) grows where the stored stretch energy beats the toughness, never heals, and softens
 * the layer by g = (1 − d)², relieving the stress beside a crack: later cracks run into earlier ones at right angles.
 * The stress (sxx, syy, sxy) is kept as reagents so its divergence can be taken with the same gradients as the strain
 * (so the force is the energy's own, and cracks don't creep open); stab adds smoothing against the chequered modes
 * those gradients can't see, which would otherwise draw cracks along the diagonals (still seen with strong grip). q is a fixed disorder in toughness, so cracks start at weak spots. Cracks are smooth bands about crack_width cells wide.
 */
export const MUD_CRACKS: RuleDef = {
  name: 'Mud cracks',
  description:
    'A drying layer on a bed, as phase-field fracture: moisture m dries (dry), the layer shrinks with it (shrink), its displacement ux, uy ' +
    'relaxes against the stress and a spring to the bed (grip), and damage d grows where the stretch energy beats the toughness (AT1), ' +
    'softening the layer by (1 − d)². Cracks form in sequence, later ones meeting earlier ones at right angles. Paint dry to dry it ' +
    'where you like, grip to change the polygons\' size (stronger grip, smaller polygons) and toughness to make it harder to crack. ' +
    'Takes a while to start: the layer has to dry quite a lot before the first cracks.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy', 'q'],
  params: [
    { name: 'timestep', value: 0.08, min: 0, max: 0.15 },
    { name: 'dx', value: 1, min: 0.5, max: 2 },
    { name: 'dry', value: 0.0001, min: 0, max: 0.001 },
    { name: 'D_m', value: 0.3, min: 0, max: 1 },
    { name: 'shrink', value: 0.12, min: 0, max: 0.3 },
    { name: 'grip', value: 0.001, min: 0, max: 0.02 },
    { name: 'toughness', value: 0.04, min: 0.005, max: 0.2 },
    { name: 'crack_width', value: 1, min: 0.6, max: 4 },
    { name: 'crack_rate', value: 10, min: 0, max: 40 },
    { name: 'lam', value: 1, min: 0, max: 3 },
    { name: 'mu', value: 1, min: 0.2, max: 3 },
    { name: 'stab', value: 1.5, min: 0, max: 3 },
    { name: 'wet_cracks', value: 4, min: 0, max: 20 },
  ],
  paramHints: {
    dry: 'How fast the moisture evaporates (paint it to dry some places first; slower drying, longer straighter cracks)',
    D_m: 'How fast moisture spreads through the layer',
    shrink: 'How much the layer shrinks when fully dry',
    grip: 'The spring tying the layer to its bed: stronger grip, smaller polygons',
    toughness: 'How much stretch energy a crack takes (times the fixed disorder q)',
    crack_width: 'The width of a crack, in cells',
    crack_rate: 'How fast damage grows once over the threshold',
    lam: 'Lamé λ: resistance to change in area',
    mu: 'Shear modulus: resistance to change in shape',
    stab: 'Extra smoothing of the displacement: keeps the grid from going chequered and cracks from favouring the diagonals',
    wet_cracks: 'How much faster a crack dries than intact layer',
  },
  paintable: ['dry', 'grip', 'toughness'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03 },
  explore: ['grip', 'toughness', 'shrink'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
float4 e0 = shrink*(1.0 - mm);
float4 ax = x_gradient_ux + e0;
float4 ay = y_gradient_uy + e0;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux);
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
float4 drive = 2.0*(1.0 - d)*H - toughness*q*(0.375/crack_width - 0.75*crack_width*laplacian_d);
delta_d = min(crack_rate*max(drive, 0.0), (1.0 - d)/timestep);
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d);
delta_q = 0.0;`,
  rest: [1, 0, 0, 0, 0, 0, 0, 1],
  seed: [1, 0, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'q', op: 'overwrite', fill: { type: 'white_noise', low: 0.85, high: 1.15 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200 },
};

/** Mud cracks 2: as Mud cracks, its toughness disorder smooth (large features, still rough) and gentler. */
export const MUD_CRACKS_2: RuleDef = {
  name: 'Mud cracks 2 (smooth disorder)',
  description:
    'A drying layer on a bed, as phase-field fracture: moisture m dries (dry), the layer shrinks with it (shrink), its displacement ux, uy ' +
    'relaxes against the stress and a spring to the bed (grip), and damage d grows where the stretch energy beats the toughness (AT1), ' +
    'softening the layer by (1 − d)². Cracks form in sequence, later ones meeting earlier ones at right angles. Paint dry to dry it ' +
    'where you like, grip to change the polygons\' size (stronger grip, smaller polygons) and toughness to make it harder to crack. ' +
    'Version 2: the toughness disorder q is smooth, rough-edged noise (features ~48 cells) of ±8%, instead of ±15% from cell to cell. ' +
    'Takes a while to start: the layer has to dry quite a lot before the first cracks.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy', 'q'],
  params: [
    { name: 'timestep', value: 0.08, min: 0, max: 0.15 },
    { name: 'dx', value: 1, min: 0.5, max: 2 },
    { name: 'dry', value: 0.0001, min: 0, max: 0.001 },
    { name: 'D_m', value: 0.3, min: 0, max: 1 },
    { name: 'shrink', value: 0.12, min: 0, max: 0.3 },
    { name: 'grip', value: 0.001, min: 0, max: 0.02 },
    { name: 'toughness', value: 0.04, min: 0.005, max: 0.2 },
    { name: 'crack_width', value: 1, min: 0.6, max: 4 },
    { name: 'crack_rate', value: 10, min: 0, max: 40 },
    { name: 'lam', value: 1, min: 0, max: 3 },
    { name: 'mu', value: 1, min: 0.2, max: 3 },
    { name: 'stab', value: 1.5, min: 0, max: 3 },
    { name: 'wet_cracks', value: 4, min: 0, max: 20 },
  ],
  paramHints: {
    dry: 'How fast the moisture evaporates (paint it to dry some places first; slower drying, longer straighter cracks)',
    D_m: 'How fast moisture spreads through the layer',
    shrink: 'How much the layer shrinks when fully dry',
    grip: 'The spring tying the layer to its bed: stronger grip, smaller polygons',
    toughness: 'How much stretch energy a crack takes (times the fixed disorder q)',
    crack_width: 'The width of a crack, in cells',
    crack_rate: 'How fast damage grows once over the threshold',
    lam: 'Lamé λ: resistance to change in area',
    mu: 'Shear modulus: resistance to change in shape',
    stab: 'Extra smoothing of the displacement: keeps the grid from going chequered and cracks from favouring the diagonals',
    wet_cracks: 'How much faster a crack dries than intact layer',
  },
  paintable: ['dry', 'grip', 'toughness'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03 },
  explore: ['grip', 'toughness', 'shrink'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
float4 e0 = shrink*(1.0 - mm);
float4 ax = x_gradient_ux + e0;
float4 ay = y_gradient_uy + e0;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux);
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
float4 drive = 2.0*(1.0 - d)*H - toughness*q*(0.375/crack_width - 0.75*crack_width*laplacian_d);
delta_d = min(crack_rate*max(drive, 0.0), (1.0 - d)/timestep);
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d);
delta_q = 0.0;`,
  rest: [1, 0, 0, 0, 0, 0, 0, 1],
  seed: [1, 0, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'q', op: 'overwrite', fill: { type: 'smooth_noise', low: 0.92, high: 1.08, size: 48, octaves: 5, roughness: 0.55 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200 },
};

/**
 * Mud cracks 3: as Mud cracks 2, with wider cracks (crack_width 2, toughness doubled to keep the threshold), so their
 * edges are smooth bands rather than steps; a grain (a paintable angle, smooth noise to start) making cracks cheaper
 * across one direction than the other (aniso), so they wander as the grain turns; and seasons: every 1/season of
 * time it dries, then rains for the last `wet_part` of the cycle. Moist mud fills the cracks back in (heal), but each
 * cell remembers the worst damage it has had (scar) and is that much weaker (scar_weak), so the next drying can
 * reopen old cracks or find new ones. The toughness disorder is now in the paintable toughness itself.
 */
export const MUD_CRACKS_3: RuleDef = {
  name: 'Mud cracks 3 (seasons)',
  description:
    'Mud cracks with seasons: the layer dries and cracks, then rain wets it again and the cracks fill in, weaker than before, so the ' +
    'next drying reopens some and makes new ones. Cracks are smooth bands, and a grain (paint grain, an angle) makes cracks cheaper across ' +
    'one direction (aniso), so they wander as it turns. season 0 for one long drying. Paint dry, grip or toughness as in Mud cracks. ' +
    'Takes a while to start: the layer has to dry quite a lot before the first cracks.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy', 'scar'],
  params: [
    { name: 'timestep', value: 0.08, min: 0, max: 0.15 },
    { name: 'dx', value: 1, min: 0.5, max: 2 },
    { name: 'dry', value: 0.0001, min: 0, max: 0.001 },
    { name: 'D_m', value: 0.3, min: 0, max: 1 },
    { name: 'shrink', value: 0.12, min: 0, max: 0.3 },
    { name: 'grip', value: 0.001, min: 0, max: 0.02 },
    { name: 'toughness', value: 0.08, min: 0.01, max: 0.4 },
    { name: 'crack_width', value: 2, min: 0.8, max: 5 },
    { name: 'crack_rate', value: 10, min: 0, max: 40 },
    { name: 'lam', value: 1, min: 0, max: 3 },
    { name: 'mu', value: 1, min: 0.2, max: 3 },
    { name: 'stab', value: 1.5, min: 0, max: 3 },
    { name: 'wet_cracks', value: 4, min: 0, max: 20 },
    { name: 'grain', value: 0, min: 0, max: 3.1416 },
    { name: 'aniso', value: 0.5, min: 0, max: 0.95 },
    { name: 'season', value: 0.0001, min: 0, max: 0.0005 },
    { name: 'wet_part', value: 0.3, min: 0.05, max: 0.8 },
    { name: 'rain', value: 0.003, min: 0, max: 0.02 },
    { name: 'heal', value: 0.004, min: 0, max: 0.03 },
    { name: 'scar_weak', value: 0.3, min: 0, max: 0.9 },
  ],
  paramHints: {
    dry: 'How fast the moisture evaporates (paint it to dry some places first; slower drying, longer straighter cracks)',
    D_m: 'How fast moisture spreads through the layer',
    shrink: 'How much the layer shrinks when fully dry',
    grip: 'The spring tying the layer to its bed: stronger grip, smaller polygons',
    toughness: 'How much stretch energy a crack takes (painted with a little smooth noise to start)',
    crack_width: 'The width of a crack, in cells',
    crack_rate: 'How fast damage grows once over the threshold',
    lam: 'Lamé λ: resistance to change in area',
    mu: 'Shear modulus: resistance to change in shape',
    stab: 'Extra smoothing of the displacement: keeps the grid from going chequered and cracks from favouring the diagonals',
    wet_cracks: 'How much faster a crack dries than intact layer',
    grain: 'The grain\'s angle (radians): cracks run more easily along it (painted as smooth noise to start)',
    aniso: 'How strongly the grain steers cracks (0: not at all)',
    season: 'Seasons per unit of time: each dries, then rains (0: no seasons, one long drying)',
    wet_part: 'The part of each season that rains',
    rain: 'How fast rain wets the layer',
    heal: 'How fast moist mud fills cracks back in',
    scar_weak: 'How much weaker a healed crack is than mud that never cracked',
  },
  paintable: ['dry', 'grip', 'toughness', 'grain'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03, scar: 0.5 },
  explore: ['grip', 'toughness', 'aniso'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
float4 e0 = shrink*(1.0 - mm);
float4 ax = x_gradient_ux + e0;
float4 ay = y_gradient_uy + e0;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux);
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
// the crack's gradient cost, anisotropic along the grain: div(A grad d), A = 1 + aniso*(cos 2θ, sin 2θ; sin 2θ, -cos 2θ)
float4 h = 1.0/(dx*dx);
float4 dxx = (east_d + west_d - 2.0*d)*h;
float4 dyy = (north_d + south_d - 2.0*d)*h;
float4 dxy = 0.25*(north_east_d - north_west_d - south_east_d + south_west_d)*h;
float4 divA = laplacian_d + aniso*(cos(2.0*grain)*(dxx - dyy) + 2.0*sin(2.0*grain)*dxy);
float4 tough = toughness*(1.0 - scar_weak*scar);
float4 drive = 2.0*(1.0 - d)*H - tough*(0.375/crack_width - 0.75*crack_width*divA);
// seasons: dry, then rain for the last wet_part of each; moist mud fills the cracks back in
float4 phase = season*time - floor(season*time);
float4 raining = step(1.0 - wet_part, phase)*step(1e-9, season);
float4 filling = heal*smoothstep(0.6, 0.95, mm)*d;
delta_d = max(min(crack_rate*max(drive, 0.0), (1.0 - d)/timestep) - filling, -d/timestep);
delta_scar = max(d - scar, 0.0)/timestep;
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d)*(1.0 - raining) + rain*raining*(1.0 - mm);`,
  rest: [1, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 0, null, null, null, null, null, 0],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'toughness', op: 'multiply', fill: { type: 'smooth_noise', low: 0.92, high: 1.08, size: 48, octaves: 5, roughness: 0.55 }, shape: { type: 'everywhere' } },
    { chem: 'grain', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 6.2832, size: 96, octaves: 3, roughness: 0.4 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200 },
};

/**
 * Mud cracks 4: as Mud cracks 3, the weather continuous rather than in phases: showers swell and fade smoothly, at
 * each place's own point in the cycle (weather, a paintable offset, smooth noise to start), so cracks open here while
 * they heal there rather than all at once; and erosion: rain wears the crack walls away (erode, where d changes),
 * widening the cracks, before moist mud fills them back in. Old cracks' memory fades (scar_fade) and the grain turns
 * slowly (drift), so later cracks find new paths rather than always the old ones. The palette's exponent starts at 1.4.
 */
export const MUD_CRACKS_4: RuleDef = {
  name: 'Mud cracks 4 (showers)',
  description:
    'Mud cracks with weather that comes and goes: showers swell and fade, at different times in different places (weather, a paintable ' +
    'offset in the cycle), so mud dries and cracks here while it rains there. Rain wears the crack walls away (erode), widening them, and ' +
    'once it eases moist mud fills the cracks back in, weaker than before (scar), so they reopen or new ones form. A grain (paint grain, an ' +
    'angle) steers the cracks. season 0 for no weather. ' +
    'Takes a while to start: the layer has to dry quite a lot before the first cracks.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy', 'scar'],
  params: [
    { name: 'timestep', value: 0.08, min: 0, max: 0.15 },
    { name: 'dx', value: 1, min: 0.5, max: 2 },
    { name: 'dry', value: 0.0001, min: 0, max: 0.001 },
    { name: 'D_m', value: 0.3, min: 0, max: 1 },
    { name: 'shrink', value: 0.12, min: 0, max: 0.3 },
    { name: 'grip', value: 0.001, min: 0, max: 0.02 },
    { name: 'toughness', value: 0.08, min: 0.01, max: 0.4 },
    { name: 'crack_width', value: 2, min: 0.8, max: 5 },
    { name: 'crack_rate', value: 10, min: 0, max: 40 },
    { name: 'lam', value: 1, min: 0, max: 3 },
    { name: 'mu', value: 1, min: 0.2, max: 3 },
    { name: 'stab', value: 1.5, min: 0, max: 3 },
    { name: 'wet_cracks', value: 4, min: 0, max: 20 },
    { name: 'grain', value: 0, min: 0, max: 3.1416 },
    { name: 'aniso', value: 0.5, min: 0, max: 0.95 },
    { name: 'season', value: 0.0001, min: 0, max: 0.0005 },
    { name: 'wet_part', value: 0.3, min: 0.05, max: 0.8 },
    { name: 'weather', value: 0, min: 0, max: 1 },
    { name: 'erode', value: 0.003, min: 0, max: 0.03 },
    { name: 'rain', value: 0.003, min: 0, max: 0.02 },
    { name: 'heal', value: 0.004, min: 0, max: 0.03 },
    { name: 'scar_weak', value: 0.15, min: 0, max: 0.9 },
    { name: 'scar_fade', value: 0.0002, min: 0, max: 0.002 },
    { name: 'drift', value: 0.00005, min: -0.0005, max: 0.0005 },
  ],
  paramHints: {
    dry: 'How fast the moisture evaporates (paint it to dry some places first; slower drying, longer straighter cracks)',
    D_m: 'How fast moisture spreads through the layer',
    shrink: 'How much the layer shrinks when fully dry',
    grip: 'The spring tying the layer to its bed: stronger grip, smaller polygons',
    toughness: 'How much stretch energy a crack takes (painted with a little smooth noise to start)',
    crack_width: 'The width of a crack, in cells',
    crack_rate: 'How fast damage grows once over the threshold',
    lam: 'Lamé λ: resistance to change in area',
    mu: 'Shear modulus: resistance to change in shape',
    stab: 'Extra smoothing of the displacement: keeps the grid from going chequered and cracks from favouring the diagonals',
    wet_cracks: 'How much faster a crack dries than intact layer',
    grain: 'The grain\'s angle (radians): cracks run more easily along it (painted as smooth noise to start)',
    aniso: 'How strongly the grain steers cracks (0: not at all)',
    season: 'Weather cycles per unit of time: showers swell and fade (0: no weather, one long drying)',
    wet_part: 'The part of each cycle with rain',
    weather: 'Where this place is in the weather cycle (0–1): painted as smooth noise, so showers come at different times in different places',
    erode: 'How fast rain wears crack walls away, widening the cracks',
    rain: 'How fast rain wets the layer',
    heal: 'How fast moist mud fills cracks back in',
    scar_weak: 'How much weaker a healed crack is than mud that never cracked',
    scar_fade: 'How fast the memory of old cracks fades (so later cracks find new paths)',
    drift: 'How fast the grain turns (radians per unit of time), so later cracks run in new directions',
  },
  paintable: ['dry', 'grip', 'toughness', 'grain', 'weather'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03, scar: 0.5 },
  explore: ['grip', 'toughness', 'aniso'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
float4 e0 = shrink*(1.0 - mm);
float4 ax = x_gradient_ux + e0;
float4 ay = y_gradient_uy + e0;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux);
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
// the crack's gradient cost, anisotropic along the grain: div(A grad d), A = 1 + aniso*(cos 2θ, sin 2θ; sin 2θ, -cos 2θ)
float4 h = 1.0/(dx*dx);
float4 dxx = (east_d + west_d - 2.0*d)*h;
float4 dyy = (north_d + south_d - 2.0*d)*h;
float4 dxy = 0.25*(north_east_d - north_west_d - south_east_d + south_west_d)*h;
float4 th = grain + drift*time;
float4 divA = laplacian_d + aniso*(cos(2.0*th)*(dxx - dyy) + 2.0*sin(2.0*th)*dxy);
float4 tough = toughness*(1.0 - scar_weak*scar);
float4 drive = 2.0*(1.0 - d)*H - tough*(0.375/crack_width - 0.75*crack_width*divA);
// weather: showers swelling and fading (0-1), wet_part of each cycle, at this place's own point in it; rain wears the
// crack walls (where d changes) away, and once it eases moist mud fills the cracks back in
float4 cut = cos(3.1415927*wet_part);
float4 showers = step(1e-9, season)*pow(clamp((sin(6.2831853*(season*time + weather)) - cut)/(1.0 - cut), 0.0, 1.0), 2.0);
float4 eroding = erode*showers*sqrt(gradient_mag_squared_d + 1e-12)*(1.0 - d)/crack_width;
float4 filling = heal*smoothstep(0.6, 0.95, mm)*(1.0 - showers)*d;
delta_d = max(min(crack_rate*max(drive, 0.0) + eroding, (1.0 - d)/timestep) - filling, -d/timestep);
delta_scar = max(d - scar, 0.0)/timestep - scar_fade*scar;
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d) + rain*showers*(1.0 - mm);`,
  rest: [1, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 0, null, null, null, null, null, 0],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'toughness', op: 'multiply', fill: { type: 'smooth_noise', low: 0.92, high: 1.08, size: 48, octaves: 5, roughness: 0.55 }, shape: { type: 'everywhere' } },
    { chem: 'grain', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 6.2832, size: 96, octaves: 3, roughness: 0.4 }, shape: { type: 'everywhere' } },
    { chem: 'weather', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 1, size: 160, octaves: 3, roughness: 0.45 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200, customGamma: 1.4 },
};

export const MUD_CRACKS_5: RuleDef = {
  name: 'Mud cracks 5 (crumbly)',
  description:
    'Mud cracks with weather that comes and goes: showers swell and fade, at different times in different places (weather, a paintable ' +
    'offset in the cycle), so mud dries and cracks here while it rains there. Rain wears the crack walls away (erode), widening them, and ' +
    'once it eases moist mud fills the cracks back in, weaker than before (scar), so they reopen or new ones form. A grain (paint grain, an ' +
    'angle) steers the cracks. Crumbly mud (crumble, paintable) cracks along rougher paths and its crack walls keep crumbling away, ' +
    'unevenly, in rain or dry, so cracks that last grow ragged and wide. season 0 for no weather. ' +
    'Takes a while to start: the layer has to dry quite a lot before the first cracks.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy', 'scar'],
  params: [
    { name: 'timestep', value: 0.08, min: 0, max: 0.15 },
    { name: 'dx', value: 1, min: 0.5, max: 2 },
    { name: 'dry', value: 0.0001, min: 0, max: 0.001 },
    { name: 'D_m', value: 0.3, min: 0, max: 1 },
    { name: 'shrink', value: 0.12, min: 0, max: 0.3 },
    { name: 'grip', value: 0.001, min: 0, max: 0.02 },
    { name: 'toughness', value: 0.08, min: 0.01, max: 0.4 },
    { name: 'crack_width', value: 2, min: 0.8, max: 5 },
    { name: 'crack_rate', value: 10, min: 0, max: 40 },
    { name: 'lam', value: 1, min: 0, max: 3 },
    { name: 'mu', value: 1, min: 0.2, max: 3 },
    { name: 'stab', value: 1.5, min: 0, max: 3 },
    { name: 'wet_cracks', value: 4, min: 0, max: 20 },
    { name: 'grain', value: 0, min: 0, max: 3.1416 },
    { name: 'aniso', value: 0.5, min: 0, max: 0.95 },
    { name: 'season', value: 0.0001, min: 0, max: 0.0005 },
    { name: 'wet_part', value: 0.3, min: 0.05, max: 0.8 },
    { name: 'weather', value: 0, min: 0, max: 1 },
    { name: 'erode', value: 0.003, min: 0, max: 0.03 },
    { name: 'rain', value: 0.003, min: 0, max: 0.02 },
    { name: 'heal', value: 0.004, min: 0, max: 0.03 },
    { name: 'scar_weak', value: 0.15, min: 0, max: 0.9 },
    { name: 'scar_fade', value: 0.0002, min: 0, max: 0.002 },
    { name: 'drift', value: 0.00005, min: -0.0005, max: 0.0005 },
    { name: 'crumble', value: 0.5, min: 0, max: 1 },
    { name: 'crumble_rate', value: 0.006, min: 0, max: 0.02 },
    { name: 'crumb_speed', value: 0.001, min: 0, max: 0.01 },
    { name: 'grit', value: 0.5, min: 0, max: 1 },
  ],
  paramHints: {
    dry: 'How fast the moisture evaporates (paint it to dry some places first; slower drying, longer straighter cracks)',
    D_m: 'How fast moisture spreads through the layer',
    shrink: 'How much the layer shrinks when fully dry',
    grip: 'The spring tying the layer to its bed: stronger grip, smaller polygons',
    toughness: 'How much stretch energy a crack takes (painted with a little smooth noise to start)',
    crack_width: 'The width of a crack, in cells',
    crack_rate: 'How fast damage grows once over the threshold',
    lam: 'Lamé λ: resistance to change in area',
    mu: 'Shear modulus: resistance to change in shape',
    stab: 'Extra smoothing of the displacement: keeps the grid from going chequered and cracks from favouring the diagonals',
    wet_cracks: 'How much faster a crack dries than intact layer',
    grain: 'The grain\'s angle (radians): cracks run more easily along it (painted as smooth noise to start)',
    aniso: 'How strongly the grain steers cracks (0: not at all)',
    season: 'Weather cycles per unit of time: showers swell and fade (0: no weather, one long drying)',
    wet_part: 'The part of each cycle with rain',
    weather: 'Where this place is in the weather cycle (0–1): painted as smooth noise, so showers come at different times in different places',
    erode: 'How fast rain wears crack walls away, widening the cracks',
    rain: 'How fast rain wets the layer',
    heal: 'How fast moist mud fills cracks back in',
    scar_weak: 'How much weaker a healed crack is than mud that never cracked',
    scar_fade: 'How fast the memory of old cracks fades (so later cracks find new paths)',
    drift: 'How fast the grain turns (radians per unit of time), so later cracks run in new directions',
    crumble: 'How crumbly the mud is (0–1): rougher crack paths, and crack walls that keep crumbling away unevenly, so cracks grow ragged and wider',
    crumble_rate: 'How fast crumbly crack walls fall away, wet or dry (times crumble)',
    crumb_speed: 'How fast the pattern of where walls crumble changes',
    grit: 'The mud\'s fine, rough texture (0–1, painted as rough noise to start): where crumbly mud cracks and crumbles first',
  },
  paintable: ['dry', 'grip', 'toughness', 'grain', 'weather', 'crumble', 'grit'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03, scar: 0.5 },
  explore: ['grip', 'toughness', 'crumble'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
float4 e0 = shrink*(1.0 - mm);
float4 ax = x_gradient_ux + e0;
float4 ay = y_gradient_uy + e0;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux);
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
// the crack's gradient cost, anisotropic along the grain: div(A grad d), A = 1 + aniso*(cos 2θ, sin 2θ; sin 2θ, -cos 2θ)
float4 h = 1.0/(dx*dx);
float4 dxx = (east_d + west_d - 2.0*d)*h;
float4 dyy = (north_d + south_d - 2.0*d)*h;
float4 dxy = 0.25*(north_east_d - north_west_d - south_east_d + south_west_d)*h;
// crumbly mud: its grit (fine rough noise, -1 to 1 about its middle) jitters the grain and the toughness, so cracks
// take rougher paths, and sets where walls crumble, a pattern that keeps changing (crumbs)
float4 n = 2.0*grit - 1.0;
float4 crumbs = max(1.0 + 2.0*crumble*sin(6.2831853*(3.0*grit + crumb_speed*time)), 0.0);
float4 th = grain + drift*time + 2.5*crumble*n;
float4 divA = laplacian_d + aniso*(cos(2.0*th)*(dxx - dyy) + 2.0*sin(2.0*th)*dxy);
float4 tough = toughness*(1.0 - scar_weak*scar)*(1.0 + 0.3*crumble*n);
float4 drive = 2.0*(1.0 - d)*H - tough*(0.375/crack_width - 0.75*crack_width*divA);
// weather: showers swelling and fading (0-1), wet_part of each cycle, at this place's own point in it; rain wears the
// crack walls (where d changes) away, and crumbly ones keep falling away, rain or dry (unevenly, as crumbs says); once
// the rain eases moist mud fills the cracks back in
float4 cut = cos(3.1415927*wet_part);
float4 showers = step(1e-9, season)*pow(clamp((sin(6.2831853*(season*time + weather)) - cut)/(1.0 - cut), 0.0, 1.0), 2.0);
float4 eroding = (erode*showers + crumble_rate*crumble)*mix(1.0, crumbs, crumble)*sqrt(gradient_mag_squared_d + 1e-12)*(1.0 - d)/crack_width;
float4 filling = heal*smoothstep(0.6, 0.95, mm)*(1.0 - showers)*d;
delta_d = max(min(crack_rate*max(drive, 0.0) + eroding, (1.0 - d)/timestep) - filling, -d/timestep);
delta_scar = max(d - scar, 0.0)/timestep - scar_fade*scar;
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d) + rain*showers*(1.0 - mm);`,
  rest: [1, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 0, null, null, null, null, null, 0],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'toughness', op: 'multiply', fill: { type: 'smooth_noise', low: 0.92, high: 1.08, size: 48, octaves: 5, roughness: 0.55 }, shape: { type: 'everywhere' } },
    { chem: 'grain', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 6.2832, size: 96, octaves: 3, roughness: 0.4 }, shape: { type: 'everywhere' } },
    { chem: 'grit', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 1, size: 12, octaves: 3, roughness: 0.6 }, shape: { type: 'everywhere' } },
    { chem: 'weather', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 1, size: 160, octaves: 3, roughness: 0.45 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200, customGamma: 1.4 },
};

export const MUD_CRACKS_6: RuleDef = {
  name: 'Mud cracks 6 (canyons)',
  description:
    'Mud cracks with weather that comes and goes: showers swell and fade, at different times in different places (weather, a paintable ' +
    'offset in the cycle), so mud dries and cracks here while it rains there. Rain wears the crack walls away (erode), widening them, and ' +
    'once it eases moist mud fills the cracks back in, weaker than before (scar), so they reopen or new ones form. A grain (paint grain, an ' +
    'angle) steers the cracks. Crumbly mud (crumble, paintable) cracks along rougher paths and its crack walls keep crumbling away, ' +
    'unevenly, in rain or dry, so cracks that last grow ragged and wide. Here the grit is coarser and stronger, and is rock too: soft ' +
    'where the mud is weak (canyon), so walls wear back fastest there and cracks widen into canyons with alcoves and side notches. ' +
    'season 0 for no weather. ' +
    'Takes a while to start: the layer has to dry quite a lot before the first cracks.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy', 'scar'],
  params: [
    { name: 'timestep', value: 0.08, min: 0, max: 0.15 },
    { name: 'dx', value: 1, min: 0.5, max: 2 },
    { name: 'dry', value: 0.0001, min: 0, max: 0.001 },
    { name: 'D_m', value: 0.3, min: 0, max: 1 },
    { name: 'shrink', value: 0.12, min: 0, max: 0.3 },
    { name: 'grip', value: 0.001, min: 0, max: 0.02 },
    { name: 'toughness', value: 0.08, min: 0.01, max: 0.4 },
    { name: 'crack_width', value: 2, min: 0.8, max: 5 },
    { name: 'crack_rate', value: 10, min: 0, max: 40 },
    { name: 'lam', value: 1, min: 0, max: 3 },
    { name: 'mu', value: 1, min: 0.2, max: 3 },
    { name: 'stab', value: 1.5, min: 0, max: 3 },
    { name: 'wet_cracks', value: 4, min: 0, max: 20 },
    { name: 'grain', value: 0, min: 0, max: 3.1416 },
    { name: 'aniso', value: 0.7, min: 0, max: 0.95 },
    { name: 'season', value: 0.0001, min: 0, max: 0.0005 },
    { name: 'wet_part', value: 0.3, min: 0.05, max: 0.8 },
    { name: 'weather', value: 0, min: 0, max: 1 },
    { name: 'erode', value: 0.003, min: 0, max: 0.03 },
    { name: 'rain', value: 0.003, min: 0, max: 0.02 },
    { name: 'heal', value: 0.004, min: 0, max: 0.03 },
    { name: 'scar_weak', value: 0.15, min: 0, max: 0.9 },
    { name: 'scar_fade', value: 0.0002, min: 0, max: 0.002 },
    { name: 'drift', value: 0.00005, min: -0.0005, max: 0.0005 },
    { name: 'crumble', value: 0.8, min: 0, max: 1 },
    { name: 'crumble_rate', value: 0.006, min: 0, max: 0.02 },
    { name: 'crumb_speed', value: 0.0005, min: 0, max: 0.01 },
    { name: 'grit', value: 0.5, min: 0, max: 1 },
    { name: 'canyon', value: 0.7, min: 0, max: 1 },
  ],
  paramHints: {
    dry: 'How fast the moisture evaporates (paint it to dry some places first; slower drying, longer straighter cracks)',
    D_m: 'How fast moisture spreads through the layer',
    shrink: 'How much the layer shrinks when fully dry',
    grip: 'The spring tying the layer to its bed: stronger grip, smaller polygons',
    toughness: 'How much stretch energy a crack takes (painted with a little smooth noise to start)',
    crack_width: 'The width of a crack, in cells',
    crack_rate: 'How fast damage grows once over the threshold',
    lam: 'Lamé λ: resistance to change in area',
    mu: 'Shear modulus: resistance to change in shape',
    stab: 'Extra smoothing of the displacement: keeps the grid from going chequered and cracks from favouring the diagonals',
    wet_cracks: 'How much faster a crack dries than intact layer',
    grain: 'The grain\'s angle (radians): cracks run more easily along it (painted as smooth noise to start)',
    aniso: 'How strongly the grain steers cracks (0: not at all)',
    season: 'Weather cycles per unit of time: showers swell and fade (0: no weather, one long drying)',
    wet_part: 'The part of each cycle with rain',
    weather: 'Where this place is in the weather cycle (0–1): painted as smooth noise, so showers come at different times in different places',
    erode: 'How fast rain wears crack walls away, widening the cracks',
    rain: 'How fast rain wets the layer',
    heal: 'How fast moist mud fills cracks back in',
    scar_weak: 'How much weaker a healed crack is than mud that never cracked',
    scar_fade: 'How fast the memory of old cracks fades (so later cracks find new paths)',
    drift: 'How fast the grain turns (radians per unit of time), so later cracks run in new directions',
    crumble: 'How crumbly the mud is (0–1): rougher crack paths, and crack walls that keep crumbling away unevenly, so cracks grow ragged and wider',
    crumble_rate: 'How fast crumbly crack walls fall away, wet or dry (times crumble)',
    crumb_speed: 'How fast the pattern of where walls crumble changes',
    grit: 'The mud\'s rough texture (0–1, painted as rough noise to start): where crumbly mud cracks and crumbles first',
    canyon: 'How much the grit is also soft and hard rock: weak, soft places wear back much faster, carving canyons with alcoves',
  },
  paintable: ['dry', 'grip', 'toughness', 'grain', 'weather', 'crumble', 'grit'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03, scar: 0.5 },
  explore: ['grip', 'toughness', 'crumble'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
float4 e0 = shrink*(1.0 - mm);
float4 ax = x_gradient_ux + e0;
float4 ay = y_gradient_uy + e0;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux);
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
// the crack's gradient cost, anisotropic along the grain: div(A grad d), A = 1 + aniso*(cos 2θ, sin 2θ; sin 2θ, -cos 2θ)
float4 h = 1.0/(dx*dx);
float4 dxx = (east_d + west_d - 2.0*d)*h;
float4 dyy = (north_d + south_d - 2.0*d)*h;
float4 dxy = 0.25*(north_east_d - north_west_d - south_east_d + south_west_d)*h;
// crumbly mud: its grit (fine rough noise, -1 to 1 about its middle) jitters the grain and the toughness, so cracks
// take rougher paths, and sets where walls crumble, a pattern that keeps changing (crumbs)
float4 n = 2.0*grit - 1.0;
float4 crumbs = max(1.0 + 2.0*crumble*sin(6.2831853*(3.0*grit + crumb_speed*time)), 0.0);
float4 th = grain + drift*time + 4.0*crumble*n;
// soft rock (weak grit) wears back fastest
float4 soft = exp(-3.0*canyon*clamp(n, -1.0, 1.0));
float4 divA = laplacian_d + aniso*(cos(2.0*th)*(dxx - dyy) + 2.0*sin(2.0*th)*dxy);
float4 tough = toughness*(1.0 - scar_weak*scar)*(1.0 + 0.5*crumble*n);
float4 drive = 2.0*(1.0 - d)*H - tough*(0.375/crack_width - 0.75*crack_width*divA);
// weather: showers swelling and fading (0-1), wet_part of each cycle, at this place's own point in it; rain wears the
// crack walls (where d changes) away, and crumbly ones keep falling away, rain or dry (unevenly, as crumbs says); once
// the rain eases moist mud fills the cracks back in
float4 cut = cos(3.1415927*wet_part);
float4 showers = step(1e-9, season)*pow(clamp((sin(6.2831853*(season*time + weather)) - cut)/(1.0 - cut), 0.0, 1.0), 2.0);
float4 eroding = (erode*showers + crumble_rate*crumble)*mix(1.0, crumbs, crumble)*soft*sqrt(gradient_mag_squared_d + 1e-12)*(1.0 - d)/crack_width;
float4 filling = heal*smoothstep(0.6, 0.95, mm)*(1.0 - showers)*d;
delta_d = max(min(crack_rate*max(drive, 0.0) + eroding, (1.0 - d)/timestep) - filling, -d/timestep);
delta_scar = max(d - scar, 0.0)/timestep - scar_fade*scar;
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d) + rain*showers*(1.0 - mm);`,
  rest: [1, 0, 0, 0, 0, 0, 0, 0],
  seed: [1, 0, null, null, null, null, null, 0],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'toughness', op: 'multiply', fill: { type: 'smooth_noise', low: 0.92, high: 1.08, size: 48, octaves: 5, roughness: 0.55 }, shape: { type: 'everywhere' } },
    { chem: 'grain', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 6.2832, size: 96, octaves: 3, roughness: 0.4 }, shape: { type: 'everywhere' } },
    { chem: 'grit', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 1, size: 28, octaves: 4, roughness: 0.6 }, shape: { type: 'everywhere' } },
    { chem: 'weather', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 1, size: 160, octaves: 3, roughness: 0.45 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200, customGamma: 1.4 },
};

const LEAF_PARAMS = [
  { name: 'timestep', value: 0.08, min: 0, max: 0.15 },
  { name: 'dx', value: 1, min: 0.5, max: 2 },
  { name: 'dry', value: 0.0001, min: 0, max: 0.001 },
  { name: 'D_m', value: 0.3, min: 0, max: 1 },
  { name: 'shrink', value: 0.04, min: 0, max: 0.3 },
  { name: 'grip', value: 0.001, min: 0, max: 0.02 },
  { name: 'toughness', value: 0.01, min: 0.002, max: 0.4 },
  { name: 'crack_width', value: 2.5, min: 0.8, max: 5 },
  { name: 'finest', value: 1.1, min: 0.8, max: 3 },
  { name: 'crack_rate', value: 10, min: 0, max: 40 },
  { name: 'lam', value: 1, min: 0, max: 3 },
  { name: 'mu', value: 1, min: 0.2, max: 3 },
  { name: 'stab', value: 1.5, min: 0, max: 3 },
  { name: 'wet_cracks', value: 4, min: 0, max: 20 },
  { name: 'grain', value: 0, min: 0, max: 3.1416 },
  { name: 'aniso', value: 0.4, min: 0, max: 0.95 },
  { name: 'grow', value: 0.00012, min: 0, max: 0.002 },
  { name: 'most_growth', value: 4.5, min: 1, max: 20 },
  { name: 'thicken', value: 0.0012, min: 0, max: 0.005 },
  { name: 'edge', value: 0.85, min: 0, max: 1 },
];

const LEAF_HINTS: Record<string, string> = {
  dry: 'How fast the moisture evaporates (paint it to dry some places first)',
  D_m: 'How fast moisture spreads through the layer',
  shrink: 'How much the layer shrinks when fully dry',
  grip: 'The spring tying the layer to its bed at the start: stronger grip, smaller cells (it grows with the leaf)',
  toughness: 'How much stretch energy a vein takes (painted with a little smooth noise to start)',
  crack_width: 'The width of the first veins, in cells',
  finest: 'The width of the finest veins, in cells: each generation of veins is thinner, down to this',
  crack_rate: 'How fast damage grows once over the threshold',
  lam: 'Lamé λ: resistance to change in area',
  mu: 'Shear modulus: resistance to change in shape',
  stab: 'Extra smoothing of the displacement: keeps the grid from going chequered and veins from favouring the diagonals',
  wet_cracks: 'How much faster a vein dries than intact layer',
  grain: 'The grain\'s angle (radians): veins run more easily along it (painted as smooth noise to start)',
  aniso: 'How strongly the grain steers veins (0: not at all)',
  grow: 'How fast the leaf grows: as it does the grip tightens and veins thin, so cells keep dividing into smaller ones (0: one drying)',
  most_growth: 'How far the leaf grows (times its start): the smallest cells are about this many times smaller than the first',
  thicken: 'How fast veins thicken with age, so the oldest are the widest (slowing as the leaf grows)',
  edge: 'How much, at a vein\'s edge, only stress pulling it open can widen it (1: only that; 0: any stress, as in Mud cracks 1-6): stress along a vein then starts new veins inside the cells rather than widening the old ones',
};

export const MUD_CRACKS_7: RuleDef = {
  name: 'Mud cracks 7 (leaf veins)',
  description:
    'Mud cracks as leaf veins: no weather, and the leaf keeps growing (grow), so the layer\'s grip tightens and each cell, ' +
    'under more and more stress, divides again, its new veins meeting the old ones at T-junctions: veins between veins, ' +
    'down to tiny cells (most_growth). Each generation of veins is thinner than the one before (crack_width down to ' +
    'finest), and veins thicken slowly with age (thicken), so the first are the widest. A smooth grain bends them. ' +
    'Takes a while to start: the layer has to dry quite a lot before the first cracks.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy'],
  params: LEAF_PARAMS,
  paramHints: LEAF_HINTS,
  paintable: ['dry', 'grip', 'toughness', 'grain', 'grow'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03 },
  explore: ['grip', 'toughness', 'grow'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
// growth: how much the leaf has grown (1 to most_growth); its grip tightens with the square, so cells divide smaller
float4 s = min(1.0 + grow*time, most_growth);
float4 w = max(crack_width/s, finest);
float4 e0 = shrink*(1.0 - mm);
float4 ax = x_gradient_ux + e0;
float4 ay = y_gradient_uy + e0;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux);
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*s*s*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*s*s*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
// the vein's gradient cost, anisotropic along the grain: div(A grad d), A = 1 + aniso*(cos 2θ, sin 2θ; sin 2θ, -cos 2θ)
float4 h = 1.0/(dx*dx);
float4 dxx = (east_d + west_d - 2.0*d)*h;
float4 dyy = (north_d + south_d - 2.0*d)*h;
float4 dxy = 0.25*(north_east_d - north_west_d - south_east_d + south_west_d)*h;
float4 divA = laplacian_d + aniso*(cos(2.0*grain)*(dxx - dyy) + 2.0*sin(2.0*grain)*dxy);
// at a crack's edge (where d changes) only the strain pulling it open (across it, n = grad d's direction) widens it, so
// stress along it starts new cracks inside the cells rather than widening this one
float4 gd = sqrt(x_gradient_d*x_gradient_d + y_gradient_d*y_gradient_d + 1e-12);
float4 nx = x_gradient_d/gd;
float4 ny = y_gradient_d/gd;
float4 enn = nx*nx*ax + ny*ny*ay + 2.0*nx*ny*exy;
float4 ent = nx*ny*(ay - ax) + (nx*nx - ny*ny)*exy;
float4 Hn = 0.5*(lam + 2.0*mu)*max(enn, 0.0)*max(enn, 0.0) + 2.0*mu*ent*ent;
float4 Hd = mix(H, Hn, edge*smoothstep(0.0, 0.15, gd*w));
float4 drive = 2.0*(1.0 - d)*Hd - toughness*(0.375/w - 0.75*w*divA);
// veins thicken with age, more slowly as the leaf grows
float4 thickening = thicken/s*sqrt(gradient_mag_squared_d + 1e-12)*(1.0 - d)/crack_width;
delta_d = max(min(crack_rate*max(drive, 0.0) + thickening, (1.0 - d)/timestep), 0.0);
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d);`,
  rest: [1, 0, 0, 0, 0, 0, 0],
  seed: [1, 0, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'toughness', op: 'multiply', fill: { type: 'smooth_noise', low: 0.92, high: 1.08, size: 48, octaves: 5, roughness: 0.55 }, shape: { type: 'everywhere' } },
    { chem: 'grain', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 6.2832, size: 128, octaves: 3, roughness: 0.4 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200, customGamma: 1.4 },
};

export const MUD_CRACKS_8: RuleDef = {
  name: 'Mud cracks 8 (algae)',
  description:
    'Mud cracks as algae (plant cells): the layer shrinks most along one direction (district, a paintable angle in a few ' +
    'softly bounded steps), and across it only later (cross, cross_lag), so the first walls run side by side and the ones ' +
    'that follow split each cell across, ending in T-junctions. Like the leaf (Mud cracks 7) it keeps growing, so cells keep ' +
    'dividing, across their long side, each generation of walls thinner. No weather; walls thicken a little with age. ' +
    'Takes a while to start: the layer has to dry quite a lot before the first walls.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy'],
  params: [
    ...LEAF_PARAMS.filter((p) => p.name !== 'grain' && p.name !== 'aniso').map((p) =>
      p.name === 'grow' ? { ...p, value: 0.0001 } : p.name === 'most_growth' ? { ...p, value: 3 } : p.name === 'thicken' ? { ...p, value: 0.001 } : p.name === 'crack_width' ? { ...p, value: 2 } : p.name === 'finest' ? { ...p, value: 1.2 } : p),
    { name: 'district', value: 0, min: 0, max: 1 },
    { name: 'cross', value: 1, min: 0, max: 1.5 },
    { name: 'cross_lag', value: 3, min: 1, max: 8 },
  ],
  paramHints: {
    ...LEAF_HINTS,
    grip: 'The spring tying the layer to its bed at the start: stronger grip, smaller blocks (it grows with the city)',
    crack_width: 'The width of the first streets, in cells',
    finest: 'The width of the narrowest lanes, in cells: each generation of streets is narrower, down to this',
    grow: 'How fast the city grows: as it does, blocks keep dividing into smaller ones (0: one drying)',
    most_growth: 'How far the city grows (times its start): the smallest blocks are about this many times smaller than the first',
    thicken: 'How fast streets widen with age, so the oldest are the widest',
    district: 'Which way this district\'s streets run (0–1 over a quarter turn, in three softly bounded steps; painted as smooth noise to start)',
    cross: 'How much the layer shrinks across the streets (1: as much as along them)',
    cross_lag: 'How long shrinking across waits behind shrinking along (higher: the first streets have longer to run before the cross streets)',
  },
  paintable: ['dry', 'grip', 'toughness', 'district', 'grow'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03 },
  explore: ['grip', 'cross_lag', 'grow'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
float4 s = min(1.0 + grow*time, most_growth);
float4 w = max(crack_width/s, finest);
// the streets' direction: district in three steps over a quarter turn, with soft ramps between them
float4 k = 3.0*clamp(district, 0.0, 0.9999);
float4 th = 0.5235988*(floor(k) + smoothstep(0.35, 0.65, k - floor(k)));
float4 c = cos(th);
float4 sn = sin(th);
// shrinking along the streets' direction (en) and across it, later (et): eigenstrain en·nn + et·tt
float4 en = shrink*(1.0 - mm);
float4 et = cross*shrink*pow(1.0 - mm, cross_lag);
float4 ax = x_gradient_ux + en*c*c + et*sn*sn;
float4 ay = y_gradient_uy + en*sn*sn + et*c*c;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux) + (en - et)*c*sn;
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*s*s*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*s*s*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
// at a crack's edge (where d changes) only the strain pulling it open (across it, n = grad d's direction) widens it, so
// stress along it starts new cracks inside the cells rather than widening this one
float4 gd = sqrt(x_gradient_d*x_gradient_d + y_gradient_d*y_gradient_d + 1e-12);
float4 nx = x_gradient_d/gd;
float4 ny = y_gradient_d/gd;
float4 enn = nx*nx*ax + ny*ny*ay + 2.0*nx*ny*exy;
float4 ent = nx*ny*(ay - ax) + (nx*nx - ny*ny)*exy;
float4 Hn = 0.5*(lam + 2.0*mu)*max(enn, 0.0)*max(enn, 0.0) + 2.0*mu*ent*ent;
float4 Hd = mix(H, Hn, edge*smoothstep(0.0, 0.15, gd*w));
float4 drive = 2.0*(1.0 - d)*Hd - toughness*(0.375/w - 0.75*w*laplacian_d);
float4 widening = thicken/s*sqrt(gradient_mag_squared_d + 1e-12)*(1.0 - d)/crack_width;
delta_d = max(min(crack_rate*max(drive, 0.0) + widening, (1.0 - d)/timestep), 0.0);
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d);`,
  rest: [1, 0, 0, 0, 0, 0, 0],
  seed: [1, 0, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'toughness', op: 'multiply', fill: { type: 'smooth_noise', low: 0.92, high: 1.08, size: 48, octaves: 5, roughness: 0.55 }, shape: { type: 'everywhere' } },
    { chem: 'district', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 1, size: 192, octaves: 2, roughness: 0.4 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200, customGamma: 1.4 },
};

// Where Mud cracks 9 and 10 start: dried to just before the first cracks (moisture)
const START_M_LEAF = 0.7;
const START_M_CITY = 0.45;

export const MUD_CRACKS_9: RuleDef = {
  name: 'Mud cracks 9 (leaf veins 2)',
  description:
    'Mud cracks as leaf veins: no weather, and the leaf keeps growing (grow), so the layer\'s grip tightens and each cell, ' +
    'under more and more stress, divides again, its new veins meeting the old ones at T-junctions: veins between veins, ' +
    'down to tiny cells (most_growth). Each generation of veins is thinner than the one before (crack_width down to ' +
    'finest), and veins keep thickening with age (thicken), so the oldest are much the widest: thick veins, thinner ones ' +
    'between them, thinner again between those. A smooth grain bends them. Starts part dried, just before ' +
    'the first veins.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy'],
  params: LEAF_PARAMS.map((p) => (p.name === 'thicken' ? { ...p, value: 0.0008 } : p)),
  paramHints: { ...LEAF_HINTS, thicken: 'How fast veins thicken with age, all their lives, so the oldest are much the widest' },
  paintable: ['dry', 'grip', 'toughness', 'grain', 'grow'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03 },
  explore: ['grip', 'toughness', 'grow'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
// growth: how much the leaf has grown (1 to most_growth); its grip tightens with the square, so cells divide smaller
float4 s = min(1.0 + grow*time, most_growth);
float4 w = max(crack_width/s, finest);
float4 e0 = shrink*(1.0 - mm);
float4 ax = x_gradient_ux + e0;
float4 ay = y_gradient_uy + e0;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux);
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*s*s*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*s*s*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
// the vein's gradient cost, anisotropic along the grain: div(A grad d), A = 1 + aniso*(cos 2θ, sin 2θ; sin 2θ, -cos 2θ)
float4 h = 1.0/(dx*dx);
float4 dxx = (east_d + west_d - 2.0*d)*h;
float4 dyy = (north_d + south_d - 2.0*d)*h;
float4 dxy = 0.25*(north_east_d - north_west_d - south_east_d + south_west_d)*h;
float4 divA = laplacian_d + aniso*(cos(2.0*grain)*(dxx - dyy) + 2.0*sin(2.0*grain)*dxy);
// at a crack's edge (where d changes) only the strain pulling it open (across it, n = grad d's direction) widens it, so
// stress along it starts new cracks inside the cells rather than widening this one
float4 gd = sqrt(x_gradient_d*x_gradient_d + y_gradient_d*y_gradient_d + 1e-12);
float4 nx = x_gradient_d/gd;
float4 ny = y_gradient_d/gd;
float4 enn = nx*nx*ax + ny*ny*ay + 2.0*nx*ny*exy;
float4 ent = nx*ny*(ay - ax) + (nx*nx - ny*ny)*exy;
float4 Hn = 0.5*(lam + 2.0*mu)*max(enn, 0.0)*max(enn, 0.0) + 2.0*mu*ent*ent;
float4 Hd = mix(H, Hn, edge*smoothstep(0.0, 0.15, gd*w));
float4 drive = 2.0*(1.0 - d)*Hd - toughness*(0.375/w - 0.75*w*divA);
// veins keep thickening with age, so the oldest are the widest
float4 thickening = thicken*sqrt(gradient_mag_squared_d + 1e-12)*(1.0 - d)/crack_width;
delta_d = max(min(crack_rate*max(drive, 0.0) + thickening, (1.0 - d)/timestep), 0.0);
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d);`,
  rest: [1, 0, 0, 0, 0, 0, 0],
  seed: [1, 0, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: START_M_LEAF }, shape: { type: 'everywhere' } },
    { chem: 'toughness', op: 'multiply', fill: { type: 'smooth_noise', low: 0.92, high: 1.08, size: 48, octaves: 5, roughness: 0.55 }, shape: { type: 'everywhere' } },
    { chem: 'grain', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 6.2832, size: 128, octaves: 3, roughness: 0.4 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200, customGamma: 1.4 },
};

export const MUD_CRACKS_10: RuleDef = {
  name: 'Mud cracks 10 (straight streets)',
  description:
    'Mud cracks as city streets, straight: as in Mud cracks 8 the layer shrinks along each district\'s street direction ' +
    '(district) first and across it later (cross, cross_lag), so parallel streets come first and cross streets follow at right ' +
    'angles, ending in T-junctions, and blocks keep dividing as the city grows. Here a crack is also much tougher running ' +
    'askew of the grid than along it (straight), so streets keep straight and turn square, and districts are broad, with ' +
    'narrow bends between them. The oldest streets widen most. Starts part dried, just before the first streets.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy'],
  params: [
    ...LEAF_PARAMS.filter((p) => p.name !== 'grain' && p.name !== 'aniso').map((p) =>
      p.name === 'grow' ? { ...p, value: 0.0001 } : p.name === 'most_growth' ? { ...p, value: 3 } : p.name === 'thicken' ? { ...p, value: 0.0012 } : p.name === 'crack_width' ? { ...p, value: 2 } : p.name === 'finest' ? { ...p, value: 1.2 } : p),
    { name: 'district', value: 0, min: 0, max: 1 },
    { name: 'cross', value: 1, min: 0, max: 1.5 },
    { name: 'cross_lag', value: 4, min: 1, max: 8 },
    { name: 'straight', value: 3, min: 0, max: 10 },
  ],
  paramHints: {
    ...LEAF_HINTS,
    grip: 'The spring tying the layer to its bed at the start: stronger grip, smaller blocks (it grows with the city)',
    crack_width: 'The width of the first streets, in cells',
    finest: 'The width of the narrowest lanes, in cells: each generation of streets is narrower, down to this',
    grow: 'How fast the city grows: as it does, blocks keep dividing into smaller ones (0: one drying)',
    most_growth: 'How far the city grows (times its start): the smallest blocks are about this many times smaller than the first',
    thicken: 'How fast streets widen with age, so the oldest are the widest',
    district: 'Which way this district\'s streets run (0–1 over a quarter turn, in three softly bounded steps; painted as smooth noise to start)',
    cross: 'How much the layer shrinks across the streets (1: as much as along them)',
    cross_lag: 'How long shrinking across waits behind shrinking along (higher: the first streets have longer to run before the cross streets)',
    straight: 'How much tougher a street is running askew of its district\'s grid than along it or across it (0: no tougher): straighter streets, square corners',
  },
  paintable: ['dry', 'grip', 'toughness', 'district', 'grow'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03 },
  explore: ['grip', 'cross_lag', 'grow'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
float4 s = min(1.0 + grow*time, most_growth);
float4 w = max(crack_width/s, finest);
// the streets' direction: district in three steps over a quarter turn, with soft ramps between them
float4 k = 3.0*clamp(district, 0.0, 0.9999);
float4 th = 0.5235988*(floor(k) + smoothstep(0.42, 0.58, k - floor(k)));
float4 c = cos(th);
float4 sn = sin(th);
// shrinking along the streets' direction (en) and across it, later (et): eigenstrain en·nn + et·tt
float4 en = shrink*(1.0 - mm);
float4 et = cross*shrink*pow(1.0 - mm, cross_lag);
float4 ax = x_gradient_ux + en*c*c + et*sn*sn;
float4 ay = y_gradient_uy + en*sn*sn + et*c*c;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux) + (en - et)*c*sn;
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*s*s*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*s*s*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
// at a crack's edge (where d changes) only the strain pulling it open (across it, n = grad d's direction) widens it, so
// stress along it starts new cracks inside the cells rather than widening this one
float4 gd = sqrt(x_gradient_d*x_gradient_d + y_gradient_d*y_gradient_d + 1e-12);
float4 nx = x_gradient_d/gd;
float4 ny = y_gradient_d/gd;
float4 enn = nx*nx*ax + ny*ny*ay + 2.0*nx*ny*exy;
float4 ent = nx*ny*(ay - ax) + (nx*nx - ny*ny)*exy;
float4 Hn = 0.5*(lam + 2.0*mu)*max(enn, 0.0)*max(enn, 0.0) + 2.0*mu*ent*ent;
float4 Hd = mix(H, Hn, edge*smoothstep(0.0, 0.15, gd*w));
// a crack running askew of the grid is tougher (its direction from grad d, at its edges and tip): sin²(2ψ), ψ from the grid
float4 pn = nx*c + ny*sn;
float4 qn = ny*c - nx*sn;
float4 askew = 4.0*pn*pn*qn*qn*smoothstep(0.0, 0.15, gd*w);
float4 drive = 2.0*(1.0 - d)*Hd - toughness*(1.0 + straight*askew)*(0.375/w - 0.75*w*laplacian_d);
float4 widening = thicken/s*sqrt(gradient_mag_squared_d + 1e-12)*(1.0 - d)/crack_width;
delta_d = max(min(crack_rate*max(drive, 0.0) + widening, (1.0 - d)/timestep), 0.0);
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d);`,
  rest: [1, 0, 0, 0, 0, 0, 0],
  seed: [1, 0, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: START_M_CITY }, shape: { type: 'everywhere' } },
    { chem: 'toughness', op: 'multiply', fill: { type: 'smooth_noise', low: 0.92, high: 1.08, size: 48, octaves: 5, roughness: 0.55 }, shape: { type: 'everywhere' } },
    { chem: 'district', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 1, size: 320, octaves: 2, roughness: 0.3 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200, customGamma: 1.4 },
};

export const MUD_CRACKS_11: RuleDef = {
  name: 'Mud cracks 11 (square blocks)',
  description:
    'Mud cracks as city streets with straight-sided blocks: as in Mud cracks 8 the layer shrinks along each district\'s street direction ' +
    '(district) first and across it later (cross, cross_lag), so parallel streets come first and cross streets follow at right ' +
    'angles, ending in T-junctions, and blocks keep dividing as the city grows. Here a crack is also much tougher running ' +
    'askew of the grid than along it (straight), so streets keep straight and turn square, and districts are broad, with ' +
    'narrow bends between them. Streets widen squarely too (square): their walls wear back along and across the grid, not equally every way, so blocks keep flat sides and sharp corners rather than rounding off. The oldest streets widen most. Starts part dried, just before the first streets.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy'],
  params: [
    ...LEAF_PARAMS.filter((p) => p.name !== 'grain' && p.name !== 'aniso').map((p) =>
      p.name === 'grow' ? { ...p, value: 0.0001 } : p.name === 'most_growth' ? { ...p, value: 3 } : p.name === 'thicken' ? { ...p, value: 0.0012 } : p.name === 'crack_width' ? { ...p, value: 2 } : p.name === 'finest' ? { ...p, value: 1.2 } : p),
    { name: 'district', value: 0, min: 0, max: 1 },
    { name: 'cross', value: 1, min: 0, max: 1.5 },
    { name: 'cross_lag', value: 4, min: 1, max: 8 },
    { name: 'straight', value: 3, min: 0, max: 20 },
    { name: 'square', value: 1, min: 0, max: 1 },
  ],
  paramHints: {
    ...LEAF_HINTS,
    grip: 'The spring tying the layer to its bed at the start: stronger grip, smaller blocks (it grows with the city)',
    crack_width: 'The width of the first streets, in cells',
    finest: 'The width of the narrowest lanes, in cells: each generation of streets is narrower, down to this',
    grow: 'How fast the city grows: as it does, blocks keep dividing into smaller ones (0: one drying)',
    most_growth: 'How far the city grows (times its start): the smallest blocks are about this many times smaller than the first',
    thicken: 'How fast streets widen with age, so the oldest are the widest',
    district: 'Which way this district\'s streets run (0–1 over a quarter turn, in three softly bounded steps; painted as smooth noise to start)',
    cross: 'How much the layer shrinks across the streets (1: as much as along them)',
    cross_lag: 'How long shrinking across waits behind shrinking along (higher: the first streets have longer to run before the cross streets)',
    square: 'How squarely streets widen (0: equally every way, rounding the blocks; 1: along and across the grid only, keeping blocks flat-sided with sharp corners)',
    straight: 'How much tougher a street is running askew of its district\'s grid than along it or across it (0: no tougher): straighter streets, square corners',
  },
  paintable: ['dry', 'grip', 'toughness', 'district', 'grow'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03 },
  explore: ['grip', 'straight', 'square'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
float4 s = min(1.0 + grow*time, most_growth);
float4 w = max(crack_width/s, finest);
// the streets' direction: district in three steps over a quarter turn, with soft ramps between them
float4 k = 3.0*clamp(district, 0.0, 0.9999);
float4 th = 0.5235988*(floor(k) + smoothstep(0.42, 0.58, k - floor(k)));
float4 c = cos(th);
float4 sn = sin(th);
// shrinking along the streets' direction (en) and across it, later (et): eigenstrain en·nn + et·tt
float4 en = shrink*(1.0 - mm);
float4 et = cross*shrink*pow(1.0 - mm, cross_lag);
float4 ax = x_gradient_ux + en*c*c + et*sn*sn;
float4 ay = y_gradient_uy + en*sn*sn + et*c*c;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux) + (en - et)*c*sn;
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*s*s*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*s*s*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
// at a crack's edge (where d changes) only the strain pulling it open (across it, n = grad d's direction) widens it, so
// stress along it starts new cracks inside the cells rather than widening this one
float4 gd = sqrt(x_gradient_d*x_gradient_d + y_gradient_d*y_gradient_d + 1e-12);
float4 nx = x_gradient_d/gd;
float4 ny = y_gradient_d/gd;
float4 enn = nx*nx*ax + ny*ny*ay + 2.0*nx*ny*exy;
float4 ent = nx*ny*(ay - ax) + (nx*nx - ny*ny)*exy;
float4 Hn = 0.5*(lam + 2.0*mu)*max(enn, 0.0)*max(enn, 0.0) + 2.0*mu*ent*ent;
float4 Hd = mix(H, Hn, edge*smoothstep(0.0, 0.15, gd*w));
// a crack running askew of the grid is tougher (its direction from grad d, at its edges and tip): |sin 2ψ|, ψ from the grid,
// which rises at once for small angles, so streets that wander a little are pulled straight
float4 pn = nx*c + ny*sn;
float4 qn = ny*c - nx*sn;
float4 askew = 2.0*abs(pn*qn)*smoothstep(0.0, 0.15, gd*w);
float4 drive = 2.0*(1.0 - d)*Hd - toughness*(1.0 + straight*askew)*(0.375/w - 0.75*w*laplacian_d);
// streets widen squarely: by the gradient's size along and across the grid (|p| + |q|, whose growth shape is a square)
// rather than its length (a circle), so walls wear back flat and corners stay sharp
float4 gl = sqrt(gradient_mag_squared_d + 1e-12);
float4 gsq = abs(x_gradient_d*c + y_gradient_d*sn) + abs(y_gradient_d*c - x_gradient_d*sn);
float4 widening = thicken/s*mix(gl, gsq, square)*(1.0 - d)/crack_width;
delta_d = max(min(crack_rate*max(drive, 0.0) + widening, (1.0 - d)/timestep), 0.0);
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d);`,
  rest: [1, 0, 0, 0, 0, 0, 0],
  seed: [1, 0, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: START_M_CITY }, shape: { type: 'everywhere' } },
    { chem: 'toughness', op: 'multiply', fill: { type: 'smooth_noise', low: 0.97, high: 1.03, size: 48, octaves: 5, roughness: 0.55 }, shape: { type: 'everywhere' } },
    { chem: 'district', op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 1, size: 320, octaves: 2, roughness: 0.3 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200, customGamma: 1.4 },
};

export const MUD_CRACKS_12: RuleDef = {
  name: 'Mud cracks 12 (xylem)',
  description:
    'Mud cracks as xylem (plant cells in long files): the walls run along the simulation grid\'s own axes or its diagonals ' +
    '(district picks one, with soft bends between; the axes everywhere to start, which run straightest), the directions ' +
    'it favours, with less smoothing (stab), so the grid helps keep them straight. The layer shrinks along that direction ' +
    'first and across it later (cross, cross_lag), so long straight walls come first and cross walls follow at right ' +
    'angles, ending in T-junctions; as it grows, cells keep dividing (grow). Cracks are tougher running askew of the grid ' +
    '(straight) and widen squarely (square), so cells keep flat sides and sharp corners. The oldest walls thicken most. ' +
    'Starts part dried, just before the first walls.',
  reagents: ['m', 'd', 'ux', 'uy', 'sxx', 'syy', 'sxy'],
  params: [
    ...LEAF_PARAMS.filter((p) => p.name !== 'grain' && p.name !== 'aniso').map((p) =>
      p.name === 'grow' ? { ...p, value: 0.0001 } : p.name === 'most_growth' ? { ...p, value: 3 } : p.name === 'thicken' ? { ...p, value: 0.0012 } : p.name === 'crack_width' ? { ...p, value: 2 } : p.name === 'finest' ? { ...p, value: 1.2 } : p.name === 'stab' ? { ...p, value: 1 } : p),
    { name: 'district', value: 0, min: 0, max: 1 },
    { name: 'cross', value: 1, min: 0, max: 1.5 },
    { name: 'cross_lag', value: 4, min: 1, max: 8 },
    { name: 'straight', value: 3, min: 0, max: 20 },
    { name: 'square', value: 1, min: 0, max: 1 },
  ],
  paramHints: {
    ...LEAF_HINTS,
    grip: 'The spring tying the layer to its bed at the start: stronger grip, smaller blocks (it grows with the city)',
    crack_width: 'The width of the first streets, in cells',
    finest: 'The width of the narrowest lanes, in cells: each generation of streets is narrower, down to this',
    grow: 'How fast the city grows: as it does, blocks keep dividing into smaller ones (0: one drying)',
    most_growth: 'How far the city grows (times its start): the smallest blocks are about this many times smaller than the first',
    thicken: 'How fast streets widen with age, so the oldest are the widest',
    district: 'Which way this district\'s streets run: below a half along the grid\'s axes, above it along its diagonals (0 to start: the axes everywhere; paint it up for diagonal neighbourhoods)',
    stab: 'Extra smoothing of the displacement: less lets the grid\'s own favoured directions straighten the streets, but too little and the grid goes chequered',
    cross: 'How much the layer shrinks across the streets (1: as much as along them)',
    cross_lag: 'How long shrinking across waits behind shrinking along (higher: the first streets have longer to run before the cross streets)',
    square: 'How squarely streets widen (0: equally every way, rounding the blocks; 1: along and across the grid only, keeping blocks flat-sided with sharp corners)',
    straight: 'How much tougher a street is running askew of its district\'s grid than along it or across it (0: no tougher): straighter streets, square corners',
  },
  paintable: ['dry', 'grip', 'toughness', 'district', 'grow'],
  fitFloor: { m: 0.3, d: 0.5, ux: 0.5, uy: 0.5, sxx: 0.05, syy: 0.05, sxy: 0.03 },
  explore: ['grip', 'straight', 'square'],
  formula: `float4 mm = clamp(m, 0.0, 1.0);
float4 s = min(1.0 + grow*time, most_growth);
float4 w = max(crack_width/s, finest);
// the streets' direction: along the grid's axes or its diagonals, the ways it favours (district: below or above a half),
// with a soft bend between
float4 th = 0.7853982*smoothstep(0.42, 0.58, district);
float4 c = cos(th);
float4 sn = sin(th);
// shrinking along the streets' direction (en) and across it, later (et): eigenstrain en·nn + et·tt
float4 en = shrink*(1.0 - mm);
float4 et = cross*shrink*pow(1.0 - mm, cross_lag);
float4 ax = x_gradient_ux + en*c*c + et*sn*sn;
float4 ay = y_gradient_uy + en*sn*sn + et*c*c;
float4 exy = 0.5*(x_gradient_uy + y_gradient_ux) + (en - et)*c*sn;
float4 tr = ax + ay;
float4 g = (1.0 - d)*(1.0 - d) + 0.001;
delta_sxx = (g*(lam*tr + 2.0*mu*ax) - sxx)/timestep;
delta_syy = (g*(lam*tr + 2.0*mu*ay) - syy)/timestep;
delta_sxy = (g*2.0*mu*exy - sxy)/timestep;
delta_ux = x_gradient_sxx + y_gradient_sxy + stab*mu*g*laplacian_ux - grip*s*s*ux;
delta_uy = x_gradient_sxy + y_gradient_syy + stab*mu*g*laplacian_uy - grip*s*s*uy;
float4 trp = max(tr, 0.0);
float4 H = 0.5*lam*trp*trp + mu*(ax*ax + ay*ay + 2.0*exy*exy);
// at a crack's edge (where d changes) only the strain pulling it open (across it, n = grad d's direction) widens it, so
// stress along it starts new cracks inside the cells rather than widening this one
float4 gd = sqrt(x_gradient_d*x_gradient_d + y_gradient_d*y_gradient_d + 1e-12);
float4 nx = x_gradient_d/gd;
float4 ny = y_gradient_d/gd;
float4 enn = nx*nx*ax + ny*ny*ay + 2.0*nx*ny*exy;
float4 ent = nx*ny*(ay - ax) + (nx*nx - ny*ny)*exy;
float4 Hn = 0.5*(lam + 2.0*mu)*max(enn, 0.0)*max(enn, 0.0) + 2.0*mu*ent*ent;
float4 Hd = mix(H, Hn, edge*smoothstep(0.0, 0.15, gd*w));
// a crack running askew of the grid is tougher (its direction from grad d, at its edges and tip): |sin 2ψ|, ψ from the grid,
// which rises at once for small angles, so streets that wander a little are pulled straight
float4 pn = nx*c + ny*sn;
float4 qn = ny*c - nx*sn;
float4 askew = 2.0*abs(pn*qn)*smoothstep(0.0, 0.15, gd*w);
float4 drive = 2.0*(1.0 - d)*Hd - toughness*(1.0 + straight*askew)*(0.375/w - 0.75*w*laplacian_d);
// streets widen squarely: by the gradient's size along and across the grid (|p| + |q|, whose growth shape is a square)
// rather than its length (a circle), so walls wear back flat and corners stay sharp
float4 gl = sqrt(gradient_mag_squared_d + 1e-12);
float4 gsq = abs(x_gradient_d*c + y_gradient_d*sn) + abs(y_gradient_d*c - x_gradient_d*sn);
float4 widening = thicken/s*mix(gl, gsq, square)*(1.0 - d)/crack_width;
delta_d = max(min(crack_rate*max(drive, 0.0) + widening, (1.0 - d)/timestep), 0.0);
delta_m = D_m*laplacian_m - dry*mm*(1.0 + wet_cracks*d);`,
  rest: [1, 0, 0, 0, 0, 0, 0],
  seed: [1, 0, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: START_M_CITY }, shape: { type: 'everywhere' } },
    { chem: 'toughness', op: 'multiply', fill: { type: 'smooth_noise', low: 0.97, high: 1.03, size: 48, octaves: 5, roughness: 0.55 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'd', low: 0, high: 1, stepsPerFrame: 200, customGamma: 1.4 },
};

/**
 * Lightning 1: the dielectric breakdown model (Niemeyer, Pietronero & Wiesmann 1984) as a field. The air's potential V
 * relaxes to Laplace's equation (diffusing, fast) between charged plates (plate +1: V 1, a cloud; −1: V 0, the ground;
 * paintable, so clouds, towers and ground can be painted) and the channel c, which conducts: V 1 all along it. The
 * channel grows into the cells next to it (across a side, or a corner at diag the rate: at the full rate it ran at 45°,
 * across sides only down the grid's axes) at grow × (the drop to them over the strongest such drop, emax)^eta, each
 * cell's breakdown strength varied by the fixed disorder q: the tips, where the field crowds, outrun the sides, the more
 * the higher eta, and they compete, so the channel forks. Part-broken cells heal (heal) unless the field keeps at them,
 * so the screened sides don't slowly fill in (without it the leader grew into a dense coral). emax, the strongest
 * field, is passed along the channel, so the leader's pace stays steady as it nears the ground (growing as field^eta
 * unnormalized, it ran away and filled the field). When it touches the ground, struck s floods through it and growth
 * stops; then W, the potential along the channel alone (1 in the cloud, 0 where it touches the ground), carries
 * current only on the path between them (dead-end branches sit at one potential), so the return stroke lights the main
 * bolt brightest. light, the picture, is a soft glow spreading a couple of cells round the channel (the channel itself
 * is cell by cell: a smooth phase-field channel was tried, but a smooth tip is too curved to outrun its sides, and grew
 * as one fat wedge).
 */
export const LIGHTNING_1: RuleDef = {
  name: 'Lightning 1',
  description:
    'A lightning leader forking down from a charged cloud to the ground (the dielectric breakdown model): the air\'s ' +
    'potential V settles between the cloud (plate +1, top) and the ground (plate −1, bottom), and the channel grows where ' +
    'the field at its edge is strongest, the more so the higher eta, against the air\'s varied breakdown strength ' +
    '(disorder), so its tips race ahead and fork. When it reaches the ground the growth stops and the return stroke lights ' +
    'the path the current takes brightest, the dead-end branches dimmer. Paint plate to make clouds (+1), ground or ' +
    'towers (−1). light is the picture, a soft glow.',
  reagents: ['V', 'c', 'q', 'gnd', 's', 'W', 'light', 'emax'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1 },
    { name: 'D_V', value: 0.24, min: 0, max: 0.25 },
    { name: 'grow', value: 0.004, min: 0, max: 0.05 },
    { name: 'eta', value: 4, min: 0.5, max: 10 },
    { name: 'diag', value: 0.4, min: 0, max: 1 },
    { name: 'disorder', value: 0.5, min: 0, max: 1 },
    { name: 'heal', value: 0.002, min: 0, max: 0.02 },
    { name: 'snap', value: 0.2, min: 0, max: 1 },
    { name: 'D_W', value: 0.16, min: 0, max: 0.16 },
    { name: 'glow', value: 200, min: 0, max: 2000 },
    { name: 'D_light', value: 0.2, min: 0, max: 0.25 },
    { name: 'plate', value: 0, min: -1, max: 1 },
  ],
  paramHints: {
    D_V: 'How fast the air\'s potential settles (fast, so the field is nearly settled as the channel grows)',
    grow: 'How fast the channel grows where the field at its edge is strongest',
    eta: 'How much the strongest field wins: low, a bushy coral; high, a few thin forks racing ahead',
    diag: 'How readily the channel grows across a corner: 1, it runs at 45°; 0, down the grid\'s axes',
    disorder: 'How much the air\'s breakdown strength varies from cell to cell (fixed, q): more, more crooked and forked',
    heal: 'How fast a part-broken cell heals if the field stops driving it: higher, thinner, fewer branches',
    snap: 'How fast a cell more than half broken down finishes',
    D_W: 'How fast the return stroke climbs the struck bolt (the potential along the channel settling; over 1/6 it wobbles)',
    glow: 'How bright the current along the struck bolt shows',
    D_light: 'How far the glow spreads round the channel',
    plate: 'Charged plates: +1 a cloud (potential 1), −1 the ground (potential 0), 0 the air',
  },
  paintable: ['plate'],
  formula: `// the plates: a cloud (+1) at potential 1, the ground (−1) at 0
float isplate = step(0.5, abs(plate));
float pv = step(0.0, plate);
float chan = smoothstep(0.5, 0.9, c);
// the air's potential: diffusing to Laplace's equation, held at the plates' and at the channel's (1: it conducts)
delta_V = (1.0 - isplate)*(1.0 - chan)*D_V*laplacian_V + (isplate*(pv - V) + (1.0 - isplate)*chan*(1.0 - V))/timestep;
// growth: into cells next to the channel (across a side, or a corner at diag the rate), as (the drop to them, times the
// air's varied weakness, over the strongest such)^eta; healing unless driven; stopped once struck
float nc = max(max(north_c, south_c), max(east_c, west_c));
float nd = max(max(north_east_c, north_west_c), max(south_east_c, south_west_c));
float ns = max(max(max(north_s, south_s), max(east_s, west_s)), max(max(north_east_s, north_west_s), max(south_east_s, south_west_s)));
float E = max(1.0 - V, 0.0)*(1.0 - chan)*(1.0 - disorder + 2.0*disorder*q);
float edge = max(smoothstep(0.85, 0.95, nc), diag*smoothstep(0.85, 0.95, nd))*(1.0 - isplate);
// emax: the strongest field at the channel's edge, passed along the channel and its edge (each cell the most of its own
// and its neighbours', ebbing slowly)
float em = max(max(north_emax, south_emax), max(east_emax, west_emax));
delta_emax = (max(chan, edge)*max(edge*E, 0.9995*em) - emax)/timestep;
float rate = grow*edge*(1.0 - smoothstep(0.1, 0.5, max(ns, s)))*pow(min(E/max(emax, 1e-4), 1.0), eta);
float done = smoothstep(0.4, 0.6, c);
delta_c = min(rate, 1.0)*(1.0 - c) + snap*done*(1.0 - c) - heal*(1.0 - done)*c;
// the air's breakdown strength: fixed, as painted at the start
delta_q = 0.0;
// the ground, as a reagent (so its neighbours can see it)
delta_gnd = (step(plate, -0.5) - gnd)/timestep;
// struck: where the channel touches the ground, flooding through the channel
float touch = chan*max(max(max(north_gnd, south_gnd), max(east_gnd, west_gnd)), max(max(north_east_gnd, north_west_gnd), max(south_east_gnd, south_west_gnd)));
delta_s = (chan*max(touch, max(ns, s)) - s)/timestep;
// W: the potential along the channel alone, 1 in the cloud, 0 where it touches the ground (relaxing along the channel
// only, corner links at half weight, so the dead-end branches settle at one potential and carry no current); 1 off it
float cn = smoothstep(0.5, 0.9, north_c);
float cs = smoothstep(0.5, 0.9, south_c);
float ce = smoothstep(0.5, 0.9, east_c);
float cw = smoothstep(0.5, 0.9, west_c);
float cne = smoothstep(0.5, 0.9, north_east_c);
float cnw = smoothstep(0.5, 0.9, north_west_c);
float cse = smoothstep(0.5, 0.9, south_east_c);
float csw = smoothstep(0.5, 0.9, south_west_c);
float lapW = cn*(north_W - W) + cs*(south_W - W) + ce*(east_W - W) + cw*(west_W - W)
  + 0.5*(cne*(north_east_W - W) + cnw*(north_west_W - W) + cse*(south_east_W - W) + csw*(south_west_W - W));
float incloud = step(0.5, plate)*chan;
delta_W = chan*(1.0 - incloud)*(1.0 - touch)*D_W*lapW + (incloud*(1.0 - W) - touch*W + (1.0 - chan)*(1.0 - W))/timestep;
// the current along the channel, and the picture: a soft glow round the leader, dim, and round the struck bolt by its current
float cur = chan*(abs(north_W - W)*cn + abs(south_W - W)*cs + abs(east_W - W)*ce + abs(west_W - W)*cw
  + 0.5*(abs(north_east_W - W)*cne + abs(north_west_W - W)*cnw + abs(south_east_W - W)*cse + abs(south_west_W - W)*csw));
delta_light = D_light*laplacian_light + 0.1*(min(0.5*chan + s*glow*cur, 2.0) - light);
`,
  rest: [0, 0, 0.5, 0, 0, 1, 0, 0],
  seed: [null, 1, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0],
  initial: [],
  view: { reagent: 'light', low: 0, high: 1, stepsPerFrame: 1000 },
};

/**
 * Lightning 2: Lightning 1 at a bigger scale, with smooth features several cells across. A thin skeleton c grows by
 * Lightning 1's rules, but what conducts (and shows) is a smooth sheath round it: b, a screened blur of the skeleton (1
 * on it, falling off as exp(−distance/sqrt(D_b/b_decay))), and the sheath h where b passes sheath, a soft edge, round,
 * tapering at the tips. V is held at 1 in the sheath; the field is measured on its edge (|grad V|) and passed a few
 * cells in (Es, ebbing 3% a cell), so the skeleton grows where the sheath's edge nearby meets the strongest field: the
 * forking happens at the sheath's scale, fewer forks than Lightning 1. Struck, W and the current run through the sheath.
 * (A smooth phase-field channel was tried first: its edge, pushed where the field passed a threshold, grew one blunt
 * finger, a faint crescent creeping ahead of it.)
 */
export const LIGHTNING_2: RuleDef = {
  ...LIGHTNING_1,
  name: 'Lightning 2 (smooth)',
  description:
    'Lightning 1 at a bigger scale, its features smooth and several cells across, as RD features are: a hidden thin ' +
    'skeleton grows where the field at the edge of the smooth glowing sheath round it is strongest, so the leader forks ' +
    'less but in smooth broad strokes. When it reaches the ground the return stroke lights the path the current takes. ' +
    'Paint plate to make clouds (+1), ground or towers (−1); sheath and b_decay for how thick.',
  reagents: [...LIGHTNING_1.reagents, 'b', 'Es'],
  params: [
    ...LIGHTNING_1.params.map((p) => (p.name === 'eta' ? { ...p, value: 1.5 } : p.name === 'disorder' ? { ...p, value: 0.8 } : p)),
    { name: 'D_b', value: 0.24, min: 0, max: 0.25 },
    { name: 'b_decay', value: 0.025, min: 0.001, max: 0.1 },
    { name: 'sheath', value: 0.4, min: 0.15, max: 0.85 },
    { name: 'flash', value: 0.7, min: 0, max: 2 },
    { name: 'dense', value: 0.94, min: 0.8, max: 1.05 },
  ],
  paramHints: {
    ...LIGHTNING_1.paramHints,
    D_b: 'How far the sheath\'s blur of the skeleton spreads (with b_decay)',
    b_decay: 'How fast the blur falls off away from the skeleton: lower, a thicker sheath, broader strokes, fewer forks',
    sheath: 'Where the blur becomes sheath: lower, thicker',
    flash: 'How bright the struck bolt flashes as the return stroke climbs it from the ground',
    dense: 'How dense the skeleton may get before it stops growing there (lower: thinner strokes; over 1, no limit)',
    eta: 'How much the strongest field wins: low, bushier; high, a few forks racing ahead',
  },
  rest: [...LIGHTNING_1.rest, 0, 0],
  seed: [...LIGHTNING_1.seed, null, null],
  seedNoise: [...LIGHTNING_1.seedNoise, 0, 0],
  formula: `// the plates: a cloud (+1) at potential 1, the ground (−1) at 0
float isplate = step(0.5, abs(plate));
float pv = step(0.0, plate);
// the skeleton, and the sheath round it: b, a screened blur of it (1 on it), and h where b passes sheath, a soft edge
float chan = smoothstep(0.5, 0.9, c);
delta_b = (1.0 - chan)*(D_b*laplacian_b - b_decay*b) + chan*(1.0 - b)/timestep;
float h = (1.0 - isplate)*smoothstep(sheath - 0.1, sheath + 0.1, b);
// the air's potential: diffusing to Laplace's equation, held at the plates' and at the sheath's (1: it conducts)
delta_V = (1.0 - isplate)*(1.0 - h)*D_V*laplacian_V + (isplate*(pv - V) + h*(1.0 - V))/timestep;
// the field on the sheath's edge, passed a few cells in (Es, ebbing 3% a cell)
float E = sqrt(x_gradient_V*x_gradient_V + y_gradient_V*y_gradient_V);
float rim = 4.0*h*(1.0 - h);
float near = smoothstep(0.02, 0.1, b);
delta_Es = (near*max(rim*E, 0.97*max(max(north_Es, south_Es), max(east_Es, west_Es))) - Es)/timestep;
// the skeleton's growth: into cells next to it (a corner at diag the rate), as (the field at the sheath's edge nearby,
// times the air's varied weakness, over the strongest)^eta; healing unless driven; stopped once struck
float nc = max(max(north_c, south_c), max(east_c, west_c));
float nd = max(max(north_east_c, north_west_c), max(south_east_c, south_west_c));
float ns = max(max(max(north_s, south_s), max(east_s, west_s)), max(max(north_east_s, north_west_s), max(south_east_s, south_west_s)));
// (not where the skeleton is already dense, b near 1: filling in, it swelled the sheath into fat blobs)
float edge = max(smoothstep(0.85, 0.95, nc), diag*smoothstep(0.85, 0.95, nd))*(1.0 - isplate)*(1.0 - chan)*(1.0 - smoothstep(dense - 0.03, dense + 0.03, b));
float Eq = Es*(1.0 - disorder + 2.0*disorder*q);
// (emax the strongest Es where the skeleton can grow: the skeleton sees Es a few cells in from the rim, ebbed, and
// against the rim's own strongest it grew slower than it healed and stalled)
delta_emax = (near*max(edge*Eq, 0.9995*max(max(north_emax, south_emax), max(east_emax, west_emax))) - emax)/timestep;
float rate = grow*edge*(1.0 - smoothstep(0.1, 0.5, max(ns, s)))*pow(min(Eq/max(emax, 1e-5), 1.0), eta);
float done = smoothstep(0.4, 0.6, c);
delta_c = min(rate, 1.0)*(1.0 - c) + snap*done*(1.0 - c) - heal*(1.0 - done)*c;
// the air's breakdown strength: fixed, as painted at the start
delta_q = 0.0;
// the ground, as a reagent (so its neighbours can see it)
delta_gnd = (step(plate, -0.5) - gnd)/timestep;
// struck: where the sheath touches the ground, flooding through the sheath
float hh = smoothstep(0.4, 0.6, h);
float touch = hh*max(max(max(north_gnd, south_gnd), max(east_gnd, west_gnd)), max(max(north_east_gnd, north_west_gnd), max(south_east_gnd, south_west_gnd)));
delta_s = (hh*max(touch, max(ns, s)) - s)/timestep;
// W: the potential through the sheath alone, 1 in the cloud, 0 where it touches the ground (relaxing within the sheath
// only, so the dead-end branches settle at one potential and carry no current); 1 off it
float cn = HN;
float cs = HS;
float ce = HE;
float cw = HW;
float lapW = cn*(north_W - W) + cs*(south_W - W) + ce*(east_W - W) + cw*(west_W - W);
float incloud = step(0.5, plate)*smoothstep(sheath - 0.1, sheath + 0.1, b);
delta_W = hh*(1.0 - incloud)*(1.0 - touch)*D_W*lapW + (incloud*(1.0 - W) - touch*W + (1.0 - hh)*(1.0 - incloud)*(1.0 - W))/timestep;
// the current through the sheath, and the picture: a soft glow over the sheath, dim; the struck flash climbing it from the
// ground (s floods a cell a step: the current along a thick sheath took millions of steps to climb), the current brighter
float cur = hh*(abs(north_W - W)*cn + abs(south_W - W)*cs + abs(east_W - W)*ce + abs(west_W - W)*cw);
delta_light = D_light*laplacian_light + 0.1*(min(0.5*h + s*(flash + glow*cur), 2.0) - light);
`.replace('HN', 'smoothstep(sheath - 0.1, sheath + 0.1, north_b)').replace('HS', 'smoothstep(sheath - 0.1, sheath + 0.1, south_b)').replace('HE', 'smoothstep(sheath - 0.1, sheath + 0.1, east_b)').replace('HW', 'smoothstep(sheath - 0.1, sheath + 0.1, west_b)'),
};

/**
 * Lightning 3: lightning whose tips are solitons: Gray-Scott spots, which keep their own size and divide when well fed.
 * V, the air's potential, settles between the cloud (plate +1) and the ground (plate −1) and is held at 1 in the spots
 * in the trail c they lay (their history, as in GS History+Wave, which also starves the feed and raises the kill there,
 * pushing spots off their own trails, so they travel and split), so the field is strongest just ahead of the trail.
 * The field sets the spots' feed: where it is near the strongest anywhere (emax; times the air's varied weakness q),
 * F_hi, well fed, splitting readily; where it has been taken (by a branch that screens it), F_lo, too little to live
 * on, so outrun branches die out. When
 * the trail reaches the ground, struck s floods up it as the return stroke. Spots seeded bare were smothered by their own
 * trail before moving, so the scene lays a short trail behind the seed to start it off. It fans out densely, like a river
 * delta or a Lichtenberg figure, rather than a few lightning forks: every spot along the front sees about the same field.
 * Two experiments for steering, off by default: conduct (spots conduct too, so a leading spot draws the field; they
 * then wandered under the cloud) and drift (spots drift down the field lines; a swarm). (Tried first, a phase-field spot
 * pushed by the field: held only by its push against its curvature, it had no size of its own, and died or swelled.)
 */
export const LIGHTNING_3: RuleDef = {
  name: 'Lightning 3 (soliton tips)',
  description:
    'Lightning whose tips are solitons, Gray-Scott spots: fed by the field, they divide toward where it is strongest ' +
    'and starve where it has been taken, so a few glowing spots race down from a charged cloud (plate +1, top) toward the ' +
    'ground (plate −1, bottom), forking as they go and leaving a conducting trail. When the trail reaches the ground the ' +
    'return stroke flashes up it. Paint plate to make clouds (+1), ground or towers (−1); F_hi and eta for how forked.',
  reagents: ['V', 'a', 'b', 'c', 'q', 'gnd', 's', 'light', 'emax', 'cloud', 'Eb'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.5 },
    { name: 'D_V', value: 0.24, min: 0, max: 0.25 },
    { name: 'D_a', value: 0.164, min: 0, max: 0.37 },
    { name: 'D_b', value: 0.082, min: 0, max: 0.37 },
    { name: 'F_hi', value: 0.05, min: 0, max: 0.1 },
    { name: 'F_lo', value: 0.03, min: 0, max: 0.1 },
    { name: 'k', value: 0.063, min: 0.03, max: 0.075 },
    { name: 'eta', value: 4, min: 0.5, max: 8 },
    { name: 'b_to_c', value: 0.005, min: 0, max: 0.05 },
    { name: 'c_damp', value: 0, min: 0, max: 0.01 },
    { name: 'c_to_F', value: 0.03, min: 0, max: 0.1 },
    { name: 'c_to_k', value: 0.001, min: 0, max: 0.02 },
    { name: 'drift', value: 0, min: 0, max: 0.3 },
    { name: 'conduct', value: 0, min: 0, max: 1 },
    { name: 'disorder', value: 0.5, min: 0, max: 1 },
    { name: 'flash', value: 1, min: 0, max: 2 },
    { name: 'D_light', value: 0.2, min: 0, max: 0.25 },
    { name: 'plate', value: 0, min: -1, max: 1 },
  ],
  paramHints: {
    D_V: 'How fast the air\'s potential settles',
    D_a: 'How fast the spots\' food spreads',
    D_b: 'How fast the spots spread',
    F_hi: 'The feed where the field is strongest (higher: more splitting, more forks)',
    F_lo: 'The feed where the field has been taken: too little to live on, so spots die there',
    k: 'How fast the spots decay (Gray-Scott\'s kill rate)',
    eta: 'How much the strongest field wins: higher, fewer forks, each racing',
    b_to_c: 'How fast spots lay their trail (history, as GS History+Wave\'s c)',
    c_damp: 'How fast the trail fades',
    c_to_F: 'How much the trail starves the feed (what pushes spots off their own trail, so they travel and split)',
    c_to_k: 'How much the trail adds to the kill rate',
    drift: 'How fast the spots drift down the field lines toward the ground (their steering)',
    conduct: 'How much the spots themselves conduct (1: a leading spot draws the field to itself, so fewer branches win; 0: only the trail, a dense fan)',
    disorder: 'How much the air\'s breakdown strength varies (fixed, q, lumpy): more, more crooked and forked',
    flash: 'How bright the return stroke flashes up the trail',
    D_light: 'How far the glow spreads',
    plate: 'Charged plates: +1 a cloud (potential 1), −1 the ground (potential 0), 0 the air',
  },
  paintable: ['plate'],
  formula: `// the plates: a cloud (+1) at potential 1, the ground (−1) at 0
float isplate = step(0.5, abs(plate));
float pv = step(0.0, plate);
// what conducts: the trail and the spots (so a leading spot draws the field to itself, as a lightning tip does)
float cond = max(smoothstep(0.3, 0.6, c), conduct*smoothstep(0.15, 0.3, b));
// the air's potential: diffusing to Laplace's equation, held at the plates' and at 1 where it conducts
delta_V = (1.0 - isplate)*(1.0 - cond)*D_V*laplacian_V + (isplate*(pv - V) + (1.0 - isplate)*cond*(1.0 - V))/timestep;
// the field, times the air's varied weakness, and the strongest such near the spots and trail (emax, passed along them,
// ebbing slowly)
float E = (1.0 - isplate)*sqrt(x_gradient_V*x_gradient_V + y_gradient_V*y_gradient_V)*(1.0 - disorder + 2.0*disorder*q);
// (blurred, Eb, so a conducting spot's middle, with no field of its own, reads the field round its edge)
delta_Eb = D_V*laplacian_Eb + 0.05*(E - Eb);
// (the field itself where spots don't conduct: the blur made them wander sideways under the cloud)
float Ef = mix(E, Eb, conduct);
float reg = smoothstep(0.02, 0.1, max(c, b));
delta_emax = (reg*max(Ef, 0.999*max(max(north_emax, south_emax), max(east_emax, west_emax))) - emax)/timestep;
// the spots' feed: well fed where the field is near the strongest, starving where it has been taken, and starved on
// the trail, which pushes spots off their own trails (as in GS History+Wave), so they travel and split
// (and none near the cloud: its edge, fresh food in a strong field, grew a stripe of spots all along it)
delta_cloud = D_V*laplacian_cloud + 0.02*(step(0.5, plate) - cloud);
float F = (1.0 - smoothstep(0.1, 0.3, cloud))*max(mix(F_lo, F_hi, pow(min(Ef/max(emax, 1e-5), 1.0), eta)) - c_to_F*c, 0.0);
float kk = k + c_to_k*c;
// steering: the spots drift down the field lines (toward the ground), at drift
float gl = sqrt(x_gradient_V*x_gradient_V + y_gradient_V*y_gradient_V) + 1e-6;
float ux = -drift*x_gradient_V/gl;
float uy = -drift*y_gradient_V/gl;
float adv_a = ux*x_gradient_a + uy*y_gradient_a;
float adv_b = ux*x_gradient_b + uy*y_gradient_b;
delta_a = (1.0 - isplate)*(D_a*laplacian_a - a*b*b + F*(1.0 - a) - adv_a) + isplate*(1.0 - a)/timestep;
delta_b = (1.0 - isplate)*(D_b*laplacian_b + a*b*b - (F + kk)*b - adv_b) - isplate*b/timestep;
// the trail: the spots' history (as GS History+Wave's c), fading slowly
delta_c = b_to_c*b - c_damp*c;
// the air's breakdown strength: fixed, as painted at the start
delta_q = 0.0;
// the ground, as a reagent (so its neighbours can see it)
delta_gnd = (step(plate, -0.5) - gnd)/timestep;
// struck: where the trail touches the ground, flooding up the trail
float on = smoothstep(0.2, 0.5, max(c, 3.0*b));
float touch = on*max(max(north_gnd, south_gnd), max(east_gnd, west_gnd));
float ns = max(max(north_s, south_s), max(east_s, west_s));
delta_s = (on*max(touch, max(ns, s)) - s)/timestep;
// the picture: the trail dim, the spots bright, the return stroke flashing up the trail
delta_light = D_light*laplacian_light + 0.2*(min(0.3*c + 3.0*b + s*flash, 2.0) - light);
`,
  rest: [0, 1, 0, 0, 0.5, 0, 0, 0, 0, 0, 0],
  seed: [null, 0.5, 0.25, null, null, null, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [],
  view: { reagent: 'light', low: 0, high: 1, stepsPerFrame: 200 },
};

/**
 * Lightning 4: Lightning 3 with its splitting under control, on 512². The spots drift down the field lines (drift),
 * and the field sets three levels of feed: where it is weak, F_lo, they starve; where it is fair, F_travel, a spot
 * travels (pushed off its trail) without splitting; near the strongest (split_at) and uncrowded (rho, a wide blur of
 * the spots, under crowd), F_split, it splits. What selects is lead: each spot's depth toward the ground (1 - V),
 * flooded out sideways less lead_ebb a cell, against mine, the spot's own (flooded within it only): a spot more than
 * lag behind a leader near it starves, so forks keep budding and the ones that fall behind die as side stubs, leaving
 * a few channels. (Crowding alone couldn't select: the front's spots sat evenly spaced at whatever level culled them.)
 * The disorder fades in away from the cloud, so the start doesn't hang on the noise (the seed lived ~2 runs in 5);
 * the guard is along the ground too, the strike counted when a trail reaches it; struck spots stop.
 */
export const LIGHTNING_4: RuleDef = {
  ...LIGHTNING_3,
  name: 'Lightning 4 (soliton tips, few forks)',
  description:
    'Lightning whose tips are Gray-Scott spots, with the splitting under control: spots travel where the field is fair, ' +
    'starve where it is weak or where they fall behind a leader near them, and split only where it is near the strongest ' +
    'and they aren\'t crowded, so a few glowing tips race down from the cloud (plate +1, top) to the ground (plate −1, ' +
    'bottom), their failed forks left as side stubs, and the return stroke flashes up their trails. Paint plate to make ' +
    'clouds (+1), ground or towers (−1); lag and lead_ebb for how many channels survive, split_at and crowd for forking.',
  reagents: [...LIGHTNING_3.reagents, 'rho', 'lead', 'mine'],
  rest: [...LIGHTNING_3.rest, 0, 0, 0],
  seed: [...LIGHTNING_3.seed, null, null, null],
  seedNoise: [...LIGHTNING_3.seedNoise, 0, 0, 0],
  params: [
    ...LIGHTNING_3.params.filter((p) => !['F_hi'].includes(p.name)).map((p) => (p.name === 'eta' ? { ...p, value: 1 } : p.name === 'drift' ? { ...p, value: 0.03 } : p.name === 'F_lo' ? { ...p, value: 0.026 } : p)),
    { name: 'F_travel', value: 0.038, min: 0, max: 0.1 },
    { name: 'F_split', value: 0.046, min: 0, max: 0.1 },
    { name: 'travel_at', value: 0.4, min: 0, max: 1 },
    { name: 'split_at', value: 0.85, min: 0, max: 1 },
    { name: 'D_rho', value: 0.24, min: 0, max: 0.25 },
    { name: 'rho_rate', value: 0.0001, min: 0.00002, max: 0.002 },
    { name: 'crowd', value: 0.005, min: 0, max: 0.03 },
    { name: 'lead_ebb', value: 0.0001, min: 0, max: 0.005 },
    { name: 'lag', value: 0.006, min: 0, max: 0.2 },
    { name: 'lag_starve', value: 0.015, min: 0, max: 0.05 },
  ],
  paramHints: {
    ...LIGHTNING_3.paramHints,
    F_lo: 'The feed where the field is weak (below travel_at of the strongest): too little to live on',
    F_travel: 'The feed where the field is fair: a spot travels without splitting',
    F_split: 'The feed where the field is near the strongest and it isn\'t crowded: a spot splits',
    travel_at: 'How near the strongest field a spot must be to live (field/strongest)^eta',
    split_at: 'How near the strongest field a spot must be to split: higher, fewer forks',
    D_rho: 'How far crowding is felt (with rho_rate)',
    rho_rate: 'How fast the crowding blur follows the spots: lower, felt further',
    crowd: 'How crowded (rho) it may be for a spot to split: lower, branches further apart (a lone spot makes ~0.002 at rho_rate 0.0001)',
    lead_ebb: 'How fast the lead fades with distance from a spot, a cell: lower, spots compete over a wider range',
    lag: 'How far behind the lead (in potential, ~0.002 a row on 512²) a spot may fall before it starves',
    lag_starve: 'How much the feed drops for a spot lagging behind the lead',
  },
  formula: LIGHTNING_3.formula
    .replace(/float F = \(1\.0 - smoothstep\(0\.1, 0\.3, cloud\)\)\*max\(mix\(F_lo, F_hi, pow\(min\(Ef\/max\(emax, 1e-5\), 1\.0\), eta\)\) - c_to_F\*c, 0\.0\);/,
      `// rho: crowding, a wide blur of the spots
delta_rho = D_rho*laplacian_rho + rho_rate*(b - rho);
// three levels of feed: starving where the field is weak, travelling where fair, splitting only near the strongest
// and uncrowded
float r = pow(min(Ef/max(emax, 1e-5), 1.0), eta);
float Fr = F_lo + (F_travel - F_lo)*smoothstep(travel_at - 0.1, travel_at + 0.1, r)
  + (F_split - F_travel)*smoothstep(split_at - 0.05, split_at + 0.05, r)*(1.0 - smoothstep(0.7*crowd, crowd, rho));
// lead: how far toward the ground (1 - V) the spots nearby have got, flooded out from each spot, less lead_ebb a cell;
// a spot lagging behind the lead by more than lag starves, so outrun branches die (crowding alone couldn't tell the
// spots apart: drifting down the spreading field lines, they split however fed, and the front stayed evenly crowded)
float sp = smoothstep(0.15, 0.3, b);
delta_lead = (max(sp*(1.0 - V), max(max(north_lead, south_lead), max(east_lead, west_lead)) - lead_ebb) - lead)/timestep;
// mine: the spot's own lead, flooded within it only (so a spot's back doesn't lag behind its own front), held at its
// full value out past the spot's rim (scaled down there, the rim lagged behind the spot's middle)
delta_mine = (smoothstep(0.03, 0.08, b)*max(1.0 - V, max(max(north_mine, south_mine), max(east_mine, west_mine)) - 0.0001) - mine)/timestep;
// (in the spots only: starving around them cut off the feed they live on)
Fr -= lag_starve*sp*smoothstep(0.5*lag, lag, lead - mine);
// (and none once struck: spots that had reached the ground went on spreading along it)
float F = (1.0 - smoothstep(0.1, 0.3, cloud))*(1.0 - s)*max(Fr - c_to_F*c, 0.0);`)
    // the guard (cloud) along the ground too, the spots grew a stripe along it as along the cloud; the strike when a
    // trail reaches the ground's guard; and fainter trails conducting it (these tips run faster, so lay less trail)
    .replace('delta_cloud = D_V*laplacian_cloud + 0.02*(step(0.5, plate) - cloud);', 'delta_cloud = D_V*laplacian_cloud + 0.02*(step(0.5, abs(plate)) - cloud);')
    .replace('float on = smoothstep(0.2, 0.5, max(c, 3.0*b));\nfloat touch = on*max(max(north_gnd, south_gnd), max(east_gnd, west_gnd));',
      'float on = smoothstep(0.08, 0.2, max(c, 3.0*b));\nfloat touch = on*max(max(max(north_gnd, south_gnd), max(east_gnd, west_gnd)), step(0.1, cloud)*step(V, 0.5));')
    // the disorder fading in away from the cloud (V from 0.95 to 0.85), so the start doesn't hang on the noise there
    // (the seed lived through its first squeezes about two runs in five)
    .replace('float E = (1.0 - isplate)*sqrt(x_gradient_V*x_gradient_V + y_gradient_V*y_gradient_V)*(1.0 - disorder + 2.0*disorder*q);',
      'float dis = disorder*(1.0 - smoothstep(0.85, 0.95, V));\nfloat E = (1.0 - isplate)*sqrt(x_gradient_V*x_gradient_V + y_gradient_V*y_gradient_V)*(1.0 - dis + 2.0*dis*q);'),
  view: { ...LIGHTNING_3.view, stepsPerFrame: 200 },
};

/**
 * Lightning 5: Lightning 4, less straight and less regular. Its spots drifted straight down the field lines and forked
 * at a steady rate, so its channels ran straight with evenly spaced stubs. Here two still noise fields (w and z, smooth
 * noise laid by the scene) vary both: w turns the drift off the field lines by up to wander (radians), so a tip runs
 * one way for a while and then swings; z moves split_at by up to split_var, so forks bunch in some stretches and are
 * rare in others.
 */
export const LIGHTNING_5: RuleDef = {
  ...LIGHTNING_4,
  name: 'Lightning 5 (soliton tips, wandering)',
  description:
    'Lightning whose tips are Gray-Scott spots, as Lightning 4, wandering: the tips are turned off the field lines by a ' +
    'still noise (wander), so their channels zigzag, and how readily they fork varies from place to place (split_var), ' +
    'so forks bunch up here and there. Paint plate to make clouds (+1), ground or towers (−1); restart for another bolt.',
  reagents: [...LIGHTNING_4.reagents, 'w', 'z'],
  rest: [...LIGHTNING_4.rest, 0.5, 0.5],
  seed: [...LIGHTNING_4.seed, null, null],
  seedNoise: [...LIGHTNING_4.seedNoise, 0, 0],
  params: [
    ...LIGHTNING_4.params,
    { name: 'wander', value: 1.2, min: 0, max: 3 },
    { name: 'split_var', value: 0.25, min: 0, max: 0.5 },
  ],
  paramHints: {
    ...LIGHTNING_4.paramHints,
    wander: 'How far (radians) the noise w turns the tips off the field lines: more, more zigzag',
    split_var: 'How much the noise z moves split_at from place to place: more, forks bunch up more',
  },
  formula: LIGHTNING_4.formula
    .replace('float ux = -drift*x_gradient_V/gl;\nfloat uy = -drift*y_gradient_V/gl;',
      `// (turned off the field lines by w, up to wander, fading in away from the cloud as the disorder does: the start
// hung on the noise again)
float calm = 1.0 - smoothstep(0.85, 0.95, V);
float wa = calm*wander*(2.0*w - 1.0);
float ux = -drift*(cos(wa)*x_gradient_V - sin(wa)*y_gradient_V)/gl;
float uy = -drift*(sin(wa)*x_gradient_V + cos(wa)*y_gradient_V)/gl;
delta_w = 0.0;
delta_z = 0.0;`)
    .replace('smoothstep(split_at - 0.05, split_at + 0.05, r)', 'smoothstep(split_at + (1.0 - smoothstep(0.85, 0.95, V))*split_var*(2.0*z - 1.0) - 0.05, split_at + (1.0 - smoothstep(0.85, 0.95, V))*split_var*(2.0*z - 1.0) + 0.05, r)'),
};

/**
 * Lightning 6: Lightning 5 in a cycle, under a slowly turning noise. Its noise w has two twins (w2, w3) and z one (z2),
 * mixed at noise_rate (w cos a + sin a (w2 cos b + w3 sin b), b at 0.618 a; z round a circle), so they keep their
 * character while their pattern drifts. The cycle:
 * busy floods out from any spot over the whole field; once it has gone (idle, the bolt struck and its spots stopped),
 * the trails fade (c_fade), so the bolt dims away, and the cloud's charge builds (charge_rate a step), glowing. Full,
 * a new tip forms where the turning noise is highest along the cloud's edge (wm, flooded along it): a starter trail
 * laid just under the cloud and a spot just below, as the scene's seed (a bare spot was smothered by its own trail).
 * Busy again, the charge drains (charge_drop), so the cloud dims as the leader goes, and nucleation stops.
 */
export const LIGHTNING_6: RuleDef = {
  ...LIGHTNING_5,
  name: 'Lightning 6 (soliton tips, recharging)',
  description:
    'Lightning whose tips are Gray-Scott spots, as Lightning 5, over and over: once a bolt has struck it fades away, the ' +
    'cloud (plate +1, top) glows as its charge builds back up, and when it is full a new tip sets off from where a slowly ' +
    'turning noise is highest along the cloud, so each bolt takes a different path. Paint plate to make clouds (+1), ' +
    'ground or towers (−1); charge_rate for how often it strikes, noise_rate for how fast the noise turns.',
  reagents: [...LIGHTNING_5.reagents, 'w2', 'w3', 'z2', 'busy', 'charge', 'wm'],
  rest: [...LIGHTNING_5.rest, 0.5, 0.5, 0.5, 0, 0, 0],
  seed: [...LIGHTNING_5.seed, null, null, null, null, null, null],
  seedNoise: [...LIGHTNING_5.seedNoise, 0, 0, 0, 0, 0, 0],
  params: [
    ...LIGHTNING_5.params,
    { name: 'noise_rate', value: 0.0005, min: 0, max: 0.002 },
    { name: 'charge_rate', value: 0.0002, min: 0.00002, max: 0.002 },
    { name: 'charge_drop', value: 0.0002, min: 0, max: 0.005 },
    { name: 'c_fade', value: 0.002, min: 0, max: 0.02 },
    { name: 'nuc_rate', value: 0.2, min: 0, max: 1 },
    { name: 'cloud_glow', value: 0.6, min: 0, max: 2 },
  ],
  paramHints: {
    ...LIGHTNING_5.paramHints,
    noise_rate: 'How fast the noises turn (radians a step): 0 still, as Lightning 5',
    charge_rate: 'How fast the cloud charges back up after a strike, a step (full at 1): lower, longer between bolts',
    charge_drop: 'How fast the charge drains while a bolt is on its way (faster, a new tip has too little time to form)',
    c_fade: 'How fast the trails fade once the bolt has struck and its tips have gone',
    nuc_rate: 'How fast a new tip and its starter trail are laid once the cloud is charged',
    cloud_glow: 'How brightly the cloud glows with its charge',
  },
  formula:
    `// the noises, turning slowly, mixed so their character stays while their pattern drifts: w over a sphere of three
// (two rates, the second the golden ratio of the first, so it never repeats: mixed round a circle, it came back to the
// same pattern every 2pi/noise_rate steps)
float ph = noise_rate*time;
float ph2 = 0.618034*ph;
float wt = 0.5 + (w - 0.5)*cos(ph) + sin(ph)*((w2 - 0.5)*cos(ph2) + (w3 - 0.5)*sin(ph2));
float zt = 0.5 + (z - 0.5)*cos(0.7*ph) + (z2 - 0.5)*sin(0.7*ph);
// idle: no spot about (busy, below, flooded from them, has gone)
float idle = 1.0 - smoothstep(0.02, 0.1, busy);
` +
    LIGHTNING_5.formula
      .replaceAll('(2.0*w - 1.0)', '(2.0*wt - 1.0)')
      .replaceAll('(2.0*z - 1.0)', '(2.0*zt - 1.0)')
      // (the lead cleared while idle: it lingered from the last bolt and starved the next one's tip)
      .replace('delta_lead = (max(sp*(1.0 - V), max(max(north_lead, south_lead), max(east_lead, west_lead)) - lead_ebb) - lead)/timestep;',
        'delta_lead = ((1.0 - idle)*max(sp*(1.0 - V), max(max(north_lead, south_lead), max(east_lead, west_lead)) - lead_ebb) - lead)/timestep;')
      .replace('delta_c = b_to_c*b - c_damp*c;',
        `// the cycle: busy, whether any spot is about, flooded out from them over the whole field (still ~0.5 across 512
// cells, and gone ~900 steps after the last spot, so a failed start is soon tried again). Idle, the charge builds
// and the trails fade; busy, the charge drains
delta_busy = (max(sp, max(max(north_busy, south_busy), max(east_busy, west_busy)) - 0.001) - busy)/timestep;
delta_charge = charge_rate*idle*step(charge, 1.0) - charge_drop*(1.0 - idle)*charge;
// nucleation, once charged: where the turning noise is highest along the cloud's edge (wm, its highest within some
// 1/0.0003 cells), a starter trail just under the cloud (siteA) and a spot just below it (siteB)
float band = smoothstep(0.03, 0.05, cloud)*(1.0 - smoothstep(0.4, 0.6, cloud))*step(0.5, V);
delta_wm = (max(band*wt, max(max(north_wm, south_wm), max(east_wm, west_wm)) - 0.0003) - wm)/timestep;
float site = band*smoothstep(wm - 0.008, wm - 0.002, wt)*smoothstep(0.95, 1.0, charge);
float siteA = site*smoothstep(0.12, 0.18, cloud);
float siteB = site*(1.0 - smoothstep(0.07, 0.1, cloud));
delta_c = b_to_c*b - c_damp*c - c_fade*idle*c + nuc_rate*siteA*(0.5 - c);
delta_b = delta_b + nuc_rate*siteB*(0.25 - b);
delta_a = delta_a + nuc_rate*siteB*(0.5 - a);
delta_w2 = 0.0;
delta_w3 = 0.0;
delta_z2 = 0.0;`)
      .replace('min(0.3*c + 3.0*b + s*flash, 2.0)', 'min(0.3*c + 3.0*b + s*flash + cloud_glow*charge*smoothstep(0.3, 0.6, cloud)*step(0.5, V), 2.0)'),
};

/**
 * Ripples: the plain wave equation, u_tt = wave_speed² ∇²u − damping u_t + wave_diffusion ∇²u_t, with v = u_t, stepped
 * symplectically as Klein–Gordon is (v first, then u with the new v), so undamped ripples keep their energy. damping is
 * friction on all motion alike; wave_diffusion (viscosity on v) damps short ripples (~k²) much more than long ones;
 * wave_speed and damping are paintable (slow regions bend waves, as lenses; heavy damping soaks them up).
 */
export const RIPPLES: RuleDef = {
  name: 'Ripples (wave equation)',
  description:
    'u_tt = wave_speed² ∇²u − damping u_t + wave_diffusion ∇²u_t, with v = u_t: ripples on a pond. Drop more with the ' +
    'seed brush; paint wave_speed (slower bends waves, like glass) or damping (soaks them up).',
  reagents: ['u', 'v'],
  params: [
    { name: 'timestep', value: 0.5, min: 0, max: 0.6 },
    { name: 'wave_speed', value: 1, min: 0, max: 1.4 },
    { name: 'damping', value: 0.001, min: 0, max: 0.1 },
    { name: 'wave_diffusion', value: 0.02, min: 0, max: 0.5 },
  ],
  paramHints: {
    wave_speed: 'How fast ripples travel (cells a unit time): slower regions bend waves toward them, as glass bends light',
    damping: 'Friction on all motion alike: higher, ripples die sooner',
    wave_diffusion: 'Viscosity: damps short ripples much more than long ones, so fine ripples smooth out first',
  },
  paintable: ['wave_speed', 'damping'],
  formula: `delta_v = wave_speed*wave_speed*laplacian_u - damping*v + wave_diffusion*laplacian_v;
delta_u = v + timestep*(wave_speed*wave_speed*laplacian_u - damping*v + wave_diffusion*laplacian_v);`,
  size: { width: 512, height: 512 },
  rest: [0, 0],
  seed: [1, null],
  seedNoise: [0, 0],
  initial: [
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 1, edge: 2 }, shape: { type: 'circle', cx: 0.3, cy: 0.35, r: 4 / 512 } },
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 0.7, edge: 2 }, shape: { type: 'circle', cx: 0.65, cy: 0.6, r: 3 / 512 } },
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 1.2, edge: 2 }, shape: { type: 'circle', cx: 0.45, cy: 0.75, r: 5 / 512 } },
  ],
  view: { reagent: 'u', low: -0.15, high: 0.15, tint: 'v', stepsPerFrame: 4 },
};

/** Ripples, damped: friction on all motion, so a rain of drops leaves rings that die away as they spread. */
export const RIPPLES_DAMPED: RuleDef = {
  ...RIPPLES,
  name: 'Ripples: damped',
  description: 'Ripples with friction (damping): each drop\'s rings fade as they spread. Drop more with the seed brush; damping for how fast they fade.',
  params: RIPPLES.params.map((p) => (p.name === 'damping' ? { ...p, value: 0.01 } : p.name === 'wave_diffusion' ? { ...p, value: 0 } : p)),
  initial: [
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 1, edge: 2 }, shape: { type: 'circle', cx: 0.2, cy: 0.3, r: 3 / 512 } },
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 0.8, edge: 2 }, shape: { type: 'circle', cx: 0.7, cy: 0.2, r: 3 / 512 } },
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 1.2, edge: 2 }, shape: { type: 'circle', cx: 0.5, cy: 0.55, r: 4 / 512 } },
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 0.9, edge: 2 }, shape: { type: 'circle', cx: 0.3, cy: 0.8, r: 3 / 512 } },
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 1, edge: 2 }, shape: { type: 'circle', cx: 0.8, cy: 0.7, r: 3 / 512 } },
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 0.7, edge: 2 }, shape: { type: 'circle', cx: 0.6, cy: 0.9, r: 2 / 512 } },
  ],
};

/**
 * Ripples, wave speed: a beam of waves (a Gaussian packet, moving right: u its cos, v ω its sin) crosses a round region
 * of slower waves, a smooth lens, which focuses it beyond; damping ramps up to the right and down from the left edge, so
 * the waves soak away rather than wrap round.
 */
export const RIPPLES_LENS: RuleDef = {
  ...RIPPLES,
  name: 'Ripples: wave speed (lens)',
  description: 'A beam of ripples crossing a round region where waves are slower (wave_speed, painted): it bends them, like a glass lens, and they focus beyond it. Paint wave_speed to make your own lenses and prisms.',
  params: RIPPLES.params.map((p) => (p.name === 'damping' ? { ...p, value: 0 } : p.name === 'wave_diffusion' ? { ...p, value: 0.005 } : p)),
  initial: [
    { chem: 'u', op: 'overwrite', fill: { type: 'packet', amp: 0.5, sigma: 40, kx: 0.35 }, shape: { type: 'circle', cx: 0.2, cy: 0.5, r: 0.25 } },
    { chem: 'v', op: 'overwrite', fill: { type: 'packet', amp: 0.175, sigma: 40, kx: 0.35, part: 'sin' }, shape: { type: 'circle', cx: 0.2, cy: 0.5, r: 0.25 } },
    { chem: 'wave_speed', op: 'subtract', fill: { type: 'bump', value: 0.45, edge: 8 }, shape: { type: 'circle', cx: 0.55, cy: 0.5, r: 50 / 512 } },
    { chem: 'damping', op: 'overwrite', fill: { type: 'ramp', from: 0, to: 0.15 }, shape: { type: 'rectangle', x0: 0.8, y0: 0, x1: 1, y1: 1 } },
    { chem: 'damping', op: 'overwrite', fill: { type: 'ramp', from: 0.15, to: 0 }, shape: { type: 'rectangle', x0: 0, y0: 0, x1: 0.04, y1: 1 } },
  ],
  view: { ...RIPPLES.view, low: -0.5, high: 0.5 },
};

/** Ripples, wave diffusion: viscosity on the motion, so fine ripples die first and long swells carry on. */
export const RIPPLES_VISCOUS: RuleDef = {
  ...RIPPLES,
  name: 'Ripples: wave diffusion',
  description: 'Ripples in a thick, syrupy liquid (wave_diffusion): short ripples die fast while long swells carry on, so each drop\'s rings smooth out as they spread. Drop more with the seed brush.',
  params: RIPPLES.params.map((p) => (p.name === 'damping' ? { ...p, value: 0 } : p.name === 'wave_diffusion' ? { ...p, value: 0.3 } : p)),
  initial: [
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 1.5, edge: 2 }, shape: { type: 'circle', cx: 0.35, cy: 0.4, r: 3 / 512 } },
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 1, edge: 2 }, shape: { type: 'circle', cx: 0.65, cy: 0.55, r: 2 / 512 } },
    { chem: 'u', op: 'add', fill: { type: 'bump', value: 2, edge: 2 }, shape: { type: 'circle', cx: 0.5, cy: 0.75, r: 8 / 512 } },
  ],
};

/**
 * Kuramoto–Sivashinsky, stabilised as Ready's is: u_t = −∇⁴u − ∇²u + ½|∇u|² − stabilize·u. −∇²u makes wrinkles grow,
 * −∇⁴u smooths the finest, so cells some 2π√2 across win; ½|∇u|² (the front pushed out along its slopes) keeps them
 * moving, splitting and merging chaotically. Without stabilize the mean climbs for ever (Steffen Richters' fix: a little
 * of u taken back). Explicit, so the step is small (∇⁴ is stiff); dx sets the cells' size in pixels.
 */
export const KSE: RuleDef = {
  name: 'Kuramoto–Sivashinsky (stabilised)',
  description:
    'u_t = −∇⁴u − ∇²u + ½|∇u|² − stabilize·u: the Kuramoto–Sivashinsky equation, a model of wrinkled flame fronts, ' +
    'with Ready\'s stabilising term: restless cells that split, merge and drift, never settling. dx for their size.',
  reagents: ['u'],
  params: [
    { name: 'timestep', value: 0.001, min: 0, max: 0.002 },
    { name: 'dx', value: 0.5, min: 0.25, max: 1 },
    { name: 'stabilize', value: 0.05, min: 0, max: 0.5 },
  ],
  paramHints: {
    dx: 'The size of a pixel in the equation\'s units: smaller, bigger cells (they are ~8.9 units across)',
    stabilize: 'How much of u is taken back each unit time, holding its mean steady: higher, calmer and flatter',
  },
  paintable: ['stabilize'],
  formula: 'delta_u = -bilaplacian_u - laplacian_u + 0.5*gradient_mag_squared_u - stabilize*u;',
  size: { width: 512, height: 512 },
  rest: [38],
  seed: [45],
  seedNoise: [0.5],
  initial: [
    // (started near where its mean settles, ~38 at stabilize 0.05, rather than climbing there for ~100 time units)
    { chem: 'u', op: 'overwrite', fill: { type: 'gradient_noise', low: 37.5, high: 38.5, size: 16, octaves: 2, roughness: 0.5 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'u', low: 26, high: 52, stepsPerFrame: 200, palette: 1 },
};

/**
 * Kuramoto–Sivashinsky triad: three KSE fields, a, b and c, each with its own cell size (L_a, L_b, L_c: in its own units
 * x/L, so u_t = −L⁴∇⁴u − L²∇²u + ½L²|∇u|²), coupled in a ring through their sources. ½L²|∇u|², the front pushed out
 * along its slopes, is what lifts each field: each keeps 1 − share of its own and passes share on, saturating at cap,
 * so b is lifted where a is wrinkled, c where b is and a where c is. (Passed on whole, the next field's slopes were
 * forced, not just its mean lifted, and round the ring they grew without end.)
 */
export const KSE_TRIAD: RuleDef = {
  name: 'Kuramoto–Sivashinsky triad (a → b → c → a)',
  description:
    'Three Kuramoto–Sivashinsky fields with cells of three sizes (L_a, L_b, L_c), each passing a share of its source ' +
    '(½|∇u|², where it is wrinkled) to the next: a lifts b, b lifts c and c lifts a, so each grows its cells on the ' +
    'last one\'s network. share 0: three separate fields (above ~0.8 each keeps too little of its own to hold itself in).',
  reagents: ['a', 'b', 'c'],
  params: [
    { name: 'timestep', value: 0.001, min: 0, max: 0.002 },
    { name: 'dx', value: 0.5, min: 0.25, max: 1 },
    { name: 'stabilize', value: 0.05, min: 0, max: 0.5 },
    { name: 'share', value: 0.5, min: 0, max: 0.8 },
    { name: 'cap', value: 4, min: 0.5, max: 20 },
    { name: 'L_a', value: 1, min: 0.3, max: 1 },
    { name: 'L_b', value: 0.75, min: 0.3, max: 1 },
    { name: 'L_c', value: 0.55, min: 0.3, max: 1 },
  ],
  paramHints: {
    dx: 'The size of a pixel in the equation\'s units: smaller, bigger cells',
    stabilize: 'How much of each field is taken back each unit time, holding its mean steady',
    cap: 'The most a field can pass on (its source saturates there; a plain field\'s is ~2 on average): higher, stronger coupling, until it runs away',
    share: 'How much of each field\'s source (where it is wrinkled) goes to the next one in the ring a → b → c → a',
    L_a: 'The size of a\'s cells (1: as the plain equation; at most 1, or the step is unstable)',
    L_b: 'The size of b\'s cells',
    L_c: 'The size of c\'s cells',
  },
  paintable: ['share'],
  formula: `// each field's source: the front pushed out along its slopes, in its own units
float sa = 0.5*L_a*L_a*gradient_mag_squared_a;
float sb = 0.5*L_b*L_b*gradient_mag_squared_b;
float sc = 0.5*L_c*L_c*gradient_mag_squared_c;
// each keeping 1 - share of its own and given share of the last one's: a -> b -> c -> a. What's given saturates at
// cap: passed on whole, it forced the next one's slopes, and round the ring they grew without end (from share ~0.25)
float pa = sa/(1.0 + sa/cap);
float pb = sb/(1.0 + sb/cap);
float pc = sc/(1.0 + sc/cap);
delta_a = -L_a*L_a*L_a*L_a*bilaplacian_a - L_a*L_a*laplacian_a + (1.0 - share)*sa + share*pc - stabilize*a;
delta_b = -L_b*L_b*L_b*L_b*bilaplacian_b - L_b*L_b*laplacian_b + (1.0 - share)*sb + share*pa - stabilize*b;
delta_c = -L_c*L_c*L_c*L_c*bilaplacian_c - L_c*L_c*laplacian_c + (1.0 - share)*sc + share*pb - stabilize*c;`,
  size: { width: 512, height: 512 },
  rest: [95, 95, 95],
  seed: [105, 105, 105],
  seedNoise: [0.5, 0.5, 0.5],
  // (started near where their means settle, ~95 at share 0.5, rather than climbing there)
  initial: ['a', 'b', 'c'].map((chem) => ({ chem, op: 'overwrite', fill: { type: 'gradient_noise', low: 94.5, high: 95.5, size: 16, octaves: 2, roughness: 0.5 }, shape: { type: 'everywhere' } }) as Overlay),
  // custom colours: a, b and c as red, green and blue, each fitted to its own range as it climbs
  view: {
    reagent: 'a', low: 0, high: 40, palette: 7, stepsPerFrame: 200, customContrast: 1.1, customSaturation: 1, customGamma: 1,
    custom: [[1, 0.35, 0.25], [0.35, 0.9, 0.35], [0.3, 0.5, 1]].map((color) => ({ on: true, low: 0, high: 40, power: 1, color, auto: true })) as RuleDef['view']['custom'],
  },
};

/**
 * Flame front: the flame Kuramoto–Sivashinsky was derived from (Sivashinsky, 1977), a premixed flame made unstable by
 * diffusion. Temperature T and fuel Y (both 0-1), burning at an Arrhenius rate ω = β²/(2 Le)·Y·exp(β(T − 1)/(1 + α(T − 1))):
 * T_t = ∇²T + ω, Y_t = ∇²Y/Le − ω. With the Lewis number Le below 1 the fuel diffuses faster than the heat, so a bulge
 * pushing into fresh gas is fed more fuel and pulls ahead, and a dip falls back: the front breaks into cells with cusps
 * between them, splitting and merging, as KSE describes for its shape. So the fronts keep coming, the burnt gas cools
 * (cool, where its fuel has gone) and, once cool, takes fresh fuel back in (refuel); refuel 0 for a single pass.
 */
export const FLAME_FRONT: RuleDef = {
  name: 'Flame front (cellular, Le < 1)',
  description:
    'A premixed flame front burning up through fresh fuel: with the Lewis number Le below 1, fuel diffuses faster than ' +
    'heat, so the front wrinkles into cells and cusps that split and merge (the instability Kuramoto–Sivashinsky models). ' +
    'The burnt gas cools and refuels, so fronts keep coming; Le for how wrinkled, refuel 0 for a single pass. Paint fuel ' +
    'in or out with the seed brush (it sets T, the spark).',
  reagents: ['T', 'Y'],
  params: [
    { name: 'timestep', value: 0.002, min: 0, max: 0.004 },
    { name: 'dx', value: 0.2, min: 0.08, max: 0.3 },
    { name: 'beta', value: 8, min: 4, max: 12 },
    { name: 'alpha', value: 0.85, min: 0.5, max: 0.9 },
    { name: 'Le', value: 0.5, min: 0.2, max: 1.5 },
    { name: 'cool', value: 0.05, min: 0, max: 0.5 },
    { name: 'refuel', value: 0.1, min: 0, max: 0.3 },
  ],
  paramHints: {
    dx: 'The size of a pixel in flame thicknesses: smaller, a thicker flame and bigger cells',
    beta: 'How sharply the burning rate rises with temperature (Zeldovich number): higher, thinner flames and stronger wrinkling',
    alpha: 'How much heat the burning gives out (heat release)',
    Le: 'Lewis number, heat over fuel diffusion: below 1 the front breaks into cells (~0.7 gently, ~0.4 into separate flame balls); above 1 it stays smooth',
    cool: 'How fast the burnt gas cools once its fuel has gone',
    refuel: 'How fast cool burnt gas takes fresh fuel back in, so the next front can pass (0: a single pass)',
  },
  paintable: ['Le', 'refuel'],
  formula: `// the burning rate: Arrhenius, normalised so a flat front runs at about 1 flame thickness a unit time
float Tc = max(T, 0.0);
float w = beta*beta/(2.0*Le)*max(Y, 0.0)*exp(beta*(Tc - 1.0)/(1.0 + alpha*(Tc - 1.0)));
// the burnt gas cooling where its fuel has gone, and taking fuel back in once cool
delta_T = laplacian_T + w - cool*T*(1.0 - smoothstep(0.2, 0.4, Y));
delta_Y = laplacian_Y/Le - w + refuel*(1.0 - Y)*(1.0 - smoothstep(0.1, 0.3, T));`,
  size: { width: 512, height: 512 },
  rest: [0, 1],
  seed: [1.2, null],
  seedNoise: [0, 0],
  initial: [
    // fresh fuel (a little uneven, to seed the wrinkles) above a band of burnt gas near the bottom, the front between
    // smooth, and below that cold gas with no fuel (so only one front leaves the band: the field wraps)
    { chem: 'Y', op: 'overwrite', fill: { type: 'gradient_noise', low: 0.95, high: 1.05, size: 24, octaves: 2, roughness: 0.5 }, shape: { type: 'everywhere' } },
    { chem: 'T', op: 'overwrite', fill: { type: 'ramp', from: 0, to: 1, axis: 'y' }, shape: { type: 'rectangle', x0: 0, y0: 0.86, x1: 1, y1: 0.9 } },
    { chem: 'T', op: 'overwrite', fill: { type: 'ramp', from: 1, to: 0, axis: 'y' }, shape: { type: 'rectangle', x0: 0, y0: 0.9, x1: 1, y1: 0.96 } },
    { chem: 'T', op: 'overwrite', fill: { type: 'constant', value: 0 }, shape: { type: 'rectangle', x0: 0, y0: 0.96, x1: 1, y1: 1 } },
    { chem: 'Y', op: 'overwrite', fill: { type: 'ramp', from: 1, to: 0, axis: 'y' }, shape: { type: 'rectangle', x0: 0, y0: 0.86, x1: 1, y1: 0.9 } },
    { chem: 'Y', op: 'overwrite', fill: { type: 'constant', value: 0 }, shape: { type: 'rectangle', x0: 0, y0: 0.9, x1: 1, y1: 1 } },
  ],
  view: { reagent: 'T', low: 0, high: 1.2, stepsPerFrame: 200, palette: 1 },
};

/**
 * Flame rings: Flame front's flame burning out in every direction from pilot sparks rather than up from a band. Each
 * ring wrinkles into cells as it grows (a circle stretches its cells, so they keep splitting at their tips), and where
 * rings meet they burn each other out. The burnt gas cools and refuels, and the pilots (paintable) relight it, so rings
 * keep coming.
 */
export const FLAME_RINGS: RuleDef = {
  ...FLAME_FRONT,
  name: 'Flame rings (cellular, spreading)',
  description:
    'Flame front\'s cellular flame spreading out in every direction from pilot sparks: each ring wrinkles into cells that ' +
    'split at their tips as it grows, and rings burn each other out where they meet. The pilots relight the refuelled gas, ' +
    'so rings keep coming. Paint pilots in (or out) with the pilot brush, or a one-off spark with the seed brush.',
  params: [
    ...FLAME_FRONT.params.map((p) => (p.name === 'Le' ? { ...p, value: 0.35 } : p.name === 'beta' ? { ...p, value: 10 } : p.name === 'dx' ? { ...p, value: 0.3, max: 0.4 } : p)),
    { name: 'pilot', value: 0, min: 0, max: 20 },
  ],
  paramHints: {
    ...FLAME_FRONT.paramHints,
    pilot: 'Heat fed in where painted: a pilot light that relights the gas each time it has refuelled',
  },
  paintable: ['Le', 'refuel', 'pilot'],
  formula: `// the burning rate: Arrhenius, normalised so a flat front runs at about 1 flame thickness a unit time
float Tc = max(T, 0.0);
float w = beta*beta/(2.0*Le)*max(Y, 0.0)*exp(beta*(Tc - 1.0)/(1.0 + alpha*(Tc - 1.0)));
// the gas losing heat everywhere (so the burnt gas cools right down), taking fuel back in once cool, and the pilots
// sparking once their gas has refuelled (lit all the time they burn the fuel as it comes, a steady flame, no rings)
delta_T = laplacian_T + w - cool*T + pilot*smoothstep(0.75, 0.9, Y)*(1.2 - T);
delta_Y = laplacian_Y/Le - w + refuel*(1.0 - Y)*(1.0 - smoothstep(0.1, 0.3, T));`,
  initial: [
    { chem: 'Y', op: 'overwrite', fill: { type: 'gradient_noise', low: 0.95, high: 1.05, size: 24, octaves: 2, roughness: 0.5 }, shape: { type: 'everywhere' } },
    ...([[0.5, 0.5], [0.2, 0.25], [0.78, 0.7]] as const).flatMap(([cx, cy]) => [
      { chem: 'T', op: 'overwrite', fill: { type: 'bump', value: 1.2, edge: 4 }, shape: { type: 'circle', cx, cy, r: 8 / 512 } },
      { chem: 'pilot', op: 'overwrite', fill: { type: 'bump', value: 10, edge: 3 }, shape: { type: 'circle', cx, cy, r: 5 / 512 } },
    ] as Overlay[]),
  ],
};

/**
 * Kuramoto–Sivashinsky in octaves: one field whose wrinkles grow at several scales at once, like octaves of noise:
 * cells ~8.9 dx across, and kse_lacunarity, kse_lacunarity², … times that, each finer octave's about kse_roughness as
 * tall, so small restless cells ride on bigger, slower ones (and those on bigger still), swept along their slopes and
 * gathered into their cusps by ½|∇u|². The growth is stepped exactly by FFT (kse_), so the big cells cost no more than
 * the small; only the mean is taken back (stabilize), not the cells.
 */
export const KSE_OCTAVES: RuleDef = {
  name: 'Kuramoto–Sivashinsky in octaves',
  description:
    'Kuramoto–Sivashinsky wrinkling at several scales at once, like octaves of noise: restless small cells riding on ' +
    'bigger, slower ones, gathered into their cusps. kse_octaves for how many, kse_lacunarity for how much bigger each ' +
    'is, kse_roughness for how tall the finer ones stand.',
  reagents: ['u'],
  laplacian: 'spectral',
  params: [
    { name: 'timestep', value: 0.02, min: 0, max: 0.05 },
    { name: 'dx', value: 0.7, min: 0.1, max: 1 },
    { name: 'kse_octaves', value: 4, min: 1, max: 5 },
    { name: 'kse_lacunarity', value: 2, min: 1.5, max: 4 },
    { name: 'kse_roughness', value: 0.7, min: 0.1, max: 1 },
    { name: 'stabilize', value: 0.05, min: 0, max: 0.5 },
  ],
  paramHints: {
    dx: 'The size of a pixel in the equation\'s units: smaller, bigger cells (the finest are ~8.9 units across)',
    kse_octaves: 'How many scales of cells, each kse_lacunarity times the last',
    kse_lacunarity: 'How much bigger each octave\'s cells are than the next finer one\'s',
    kse_roughness: 'How tall each finer octave\'s cells stand, against the next coarser one\'s',
    stabilize: 'How fast the mean is taken back (½|∇u|² keeps lifting it); the cells themselves are left alone',
  },
  paintable: [],
  formula: 'delta_u = (kse_u - u)/timestep + 0.5*gradient_mag_squared_u;',
  size: { width: 512, height: 512 },
  rest: [0],
  seed: [2],
  seedNoise: [0.5],
  initial: [
    { chem: 'u', op: 'overwrite', fill: { type: 'gradient_noise', low: -0.5, high: 0.5, size: 16, octaves: 3, roughness: 0.5 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'u', low: -30, high: 75, stepsPerFrame: 50, palette: 1 },
};

/**
 * KSE fronts: KSE in octaves read as Sivashinsky meant, u as how far a flame has burnt, so each contour of u is a
 * front. The pilots (paintable) push u up, and ½|∇u|² (Huygens: each bit of front burning out along its normal)
 * spreads that outward as a cone, its contours rings moving out from the pilot in every direction, wrinkled by the
 * octaves of cells; where two pilots' rings meet they burn into each other, leaving a cusped seam, as the max of
 * their cones. f shows the rings: a soft band on every ring_spacing of u.
 */
export const KSE_FRONTS: RuleDef = {
  ...KSE_OCTAVES,
  name: 'KSE fronts (in octaves)',
  description:
    'Flame fronts as Kuramoto–Sivashinsky has them: rings burning outward from pilot lights in every direction, ' +
    'wrinkled by octaves of cells, small ones riding bigger ones, and cusped where neighbouring rings meet. Paint ' +
    'pilots in (or out) with the pilot brush; kse_roughness for how bumpy, ring_spacing for how many rings.',
  reagents: ['u', 'f'],
  params: [
    ...KSE_OCTAVES.params,
    { name: 'pilot', value: 0, min: 0, max: 2 },
    { name: 'ring_spacing', value: 16, min: 2, max: 40 },
  ],
  paramHints: {
    ...KSE_OCTAVES.paramHints,
    pilot: 'How fast u is pushed up where painted: a pilot light, sending out rings (its cone\'s slope is √(2·pilot))',
    ring_spacing: 'How much of u between rings drawn: smaller, more rings',
    stabilize: 'How fast the mean is taken back (the pilots and ½|∇u|² keep lifting it), keeping u in range: a uniform shift, so the rings move just the same',
  },
  paintable: ['pilot'],
  formula: `delta_u = (kse_u - u)/timestep + 0.5*gradient_mag_squared_u + pilot;
// the rings: a soft bright band on each ring_spacing of u
float ring = 0.5 + 0.5*cos(6.283185*u/ring_spacing);
delta_f = (ring*ring*ring - f)/timestep;`,
  rest: [0, 0],
  seed: [10, null],
  seedNoise: [0, 0],
  initial: [
    { chem: 'u', op: 'overwrite', fill: { type: 'gradient_noise', low: -0.5, high: 0.5, size: 16, octaves: 3, roughness: 0.5 }, shape: { type: 'everywhere' } },
    ...([[0.5, 0.5], [0.22, 0.27], [0.76, 0.72]] as const).map(([cx, cy]) =>
      ({ chem: 'pilot', op: 'overwrite', fill: { type: 'bump', value: 0.5, edge: 4 }, shape: { type: 'circle', cx, cy, r: 8 / 512 } }) as Overlay),
  ],
  view: { reagent: 'f', low: 0, high: 1, stepsPerFrame: 50, palette: 1 },
};

/**
 * Flame waves: Flame rings' cellular flame, lighting itself. As in Enki's wavefront KSEs, the gas is excitable: at rest
 * once refuelled, it slowly warms (warm, as a slow reaction would) until it runs away, so a front starts wherever it
 * gets there first and sweeps through the rest before they can, and they start again once the gas has cooled and
 * refuelled. Where they start is set by a noise, and how rich the fresh gas is by another (richness): rich pockets
 * burn hotter and faster, bulging the front at their scale while the Le < 1 cells wrinkle it finer. The noises are
 * mixed over a sphere of three, turning slowly (noise_rate), so the starts and pockets drift and never repeat.
 */
export const FLAME_WAVES: RuleDef = {
  name: 'Flame waves (self-lighting)',
  description:
    'Cellular flame fronts that light themselves: the refuelled gas slowly warms until it catches, so a front starts ' +
    'wherever it gets there first and sweeps the rest, and the next starts once the gas has cooled and refuelled. Rich ' +
    'and lean pockets (richness) bulge the front, its cells wrinkle it finer; warm for how often, noise_rate for how ' +
    'fast the starts and pockets drift. Light one with the seed brush.',
  reagents: ['T', 'Y', 'n1', 'n2', 'n3'],
  params: [
    { name: 'timestep', value: 0.002, min: 0, max: 0.004 },
    { name: 'dx', value: 0.35, min: 0.08, max: 0.4 },
    { name: 'beta', value: 10, min: 4, max: 12 },
    { name: 'alpha', value: 0.85, min: 0.5, max: 0.9 },
    { name: 'Le', value: 0.3, min: 0.2, max: 1.5 },
    { name: 'cool', value: 0.08, min: 0, max: 0.5 },
    { name: 'refuel', value: 0.15, min: 0, max: 0.3 },
    { name: 'warm', value: 0.1, min: 0, max: 0.5 },
    { name: 'richness', value: 0.25, min: 0, max: 0.4 },
    { name: 'noise_rate', value: 0.02, min: 0, max: 0.1 },
  ],
  paramHints: {
    ...FLAME_FRONT.paramHints,
    warm: 'How fast refuelled gas warms towards catching (most where the noise is high; where warm·noise is below cool, never by itself)',
    richness: 'How much richer or leaner the fresh gas is in pockets: rich burns hotter and faster, bulging the front',
    noise_rate: 'How fast the noises turn (radians a unit time): where fronts start, and the pockets, drift',
  },
  paintable: ['Le', 'warm', 'richness'],
  formula: `// the noises, turning over a sphere of three (the second rate the golden ratio of the first, so never repeating)
float ph = noise_rate*time;
float ph2 = 1.618034*ph;
float nt = (n1 - 0.5)*cos(ph) + sin(ph)*((n2 - 0.5)*cos(ph2) + (n3 - 0.5)*sin(ph2));
// how much fuel fresh gas holds here, and how readily it warms up (a second view of the same noise, turned)
float fresh = 1.0 + 2.0*richness*nt;
// (only its peaks: warmed all over, the gas lit in many places at once, and preheated, its front was smooth)
float kindle = smoothstep(0.7, 0.9, 0.5 + (n2 - 0.5)*cos(ph) - sin(ph)*((n1 - 0.5)*cos(ph2) + (n3 - 0.5)*sin(ph2)));
// the burning rate: Arrhenius, normalised so a flat front runs at about 1 flame thickness a unit time
float Tc = max(T, 0.0);
float w = beta*beta/(2.0*Le)*max(Y, 0.0)*exp(beta*(Tc - 1.0)/(1.0 + alpha*(Tc - 1.0)));
// heat lost everywhere; refuelled gas warming towards catching; cool burnt gas taking fuel back in
delta_T = laplacian_T + w - cool*T + warm*kindle*smoothstep(0.8, 0.95, Y/fresh)*(1.2 - T);
delta_Y = laplacian_Y/Le - w + refuel*(fresh - Y)*(1.0 - smoothstep(0.1, 0.3, T));
delta_n1 = 0.0;
delta_n2 = 0.0;
delta_n3 = 0.0;`,
  size: { width: 512, height: 512 },
  rest: [0, 1, 0.5, 0.5, 0.5],
  seed: [1.2, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0],
  initial: [
    { chem: 'Y', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    ...(['n1', 'n2', 'n3'] as const).map((chem) =>
      ({ chem, op: 'overwrite', fill: { type: 'gradient_noise', low: 0, high: 1, size: 256, octaves: 2, roughness: 0.3 }, shape: { type: 'everywhere' } }) as Overlay),
  ],
  view: { reagent: 'T', low: 0, high: 1.2, stepsPerFrame: 200, palette: 1 },
};

/**
 * Flame waves 2: no ignition at all. The gas is excitable, as Enki's wavefront KSEs are: at rest until a front reaches
 * it, burnt then, and ready again once it has cooled and refuelled. A front with a free end curls round it into a
 * spiral (the end, burning into fresh gas on its open side, swings round into the wake, which has recovered by the time
 * it gets there), and spirals keep themselves going for ever, so after the first broken front nothing needs to start
 * them. (Letting the gas light itself, held warm, failed: it all went up at once, then smouldered, its slow burning
 * eating the fuel as fast as it came back.) Fronts that break where cells pinch off make more spirals.
 */
export const FLAME_WAVES_2: RuleDef = {
  ...FLAME_WAVES,
  name: 'Flame waves 2 (spirals)',
  description:
    'Cellular flame fronts that keep themselves going with no ignition: the gas burns, cools and refuels, and a broken ' +
    'front curls round its end into a spiral that sweeps back into its own recovered wake for ever. Cut a front with ' +
    'the eraser for more; refuel for how tightly they wind, richness for pockets that bulge them.',
  size: { width: 256, height: 256 },
  // (recovering faster than Flame waves, so the spirals wind tighter and fit in 256²: at its rates their arms came back
  // round before the gas had refuelled, and they died)
  params: FLAME_WAVES.params.filter((p) => p.name !== 'warm').map((p) => (p.name === 'cool' ? { ...p, value: 0.15 } : p.name === 'refuel' ? { ...p, value: 0.3, max: 0.5 } : p)),
  paintable: ['Le', 'refuel', 'richness'],
  formula: `// the richness noise, turning over a sphere of three (the second rate the golden ratio of the first, so never repeating)
float ph = noise_rate*time;
float ph2 = 1.618034*ph;
float nt = (n1 - 0.5)*cos(ph) + sin(ph)*((n2 - 0.5)*cos(ph2) + (n3 - 0.5)*sin(ph2));
float fresh = 1.0 + 2.0*richness*nt;
// the burning rate: Arrhenius, normalised so a flat front runs at about 1 flame thickness a unit time
float Tc = max(T, 0.0);
float w = beta*beta/(2.0*Le)*max(Y, 0.0)*exp(beta*(Tc - 1.0)/(1.0 + alpha*(Tc - 1.0)));
// heat lost everywhere, and cooled burnt gas taking fuel back in
delta_T = laplacian_T + w - cool*T;
delta_Y = laplacian_Y/Le - w + refuel*(fresh - Y)*(1.0 - smoothstep(0.1, 0.3, T));
delta_n1 = 0.0;
delta_n2 = 0.0;
delta_n3 = 0.0;`,
  initial: [
    ...FLAME_WAVES.initial,
    // one front across half the field, burning up into fresh gas with burnt gas behind it: its free end curls up
    { chem: 'T', op: 'overwrite', fill: { type: 'constant', value: 1.2 }, shape: { type: 'rectangle', x0: 0, y0: 0.47, x1: 0.5, y1: 0.53 } },
    { chem: 'Y', op: 'overwrite', fill: { type: 'constant', value: 0 }, shape: { type: 'rectangle', x0: 0, y0: 0.5, x1: 0.5, y1: 0.62 } },
  ],
};

/**
 * Flame waves 3: Flame waves 2's spirals, wrinkled at several scales at once. Real flames go fractal through the
 * Darrieus–Landau instability (the burnt gas expands, so a bulge pushing into fresh gas is fed faster, at every scale);
 * here a stand-in: b2 and b3 are the burnt gas (1 − Y/fresh) blurred over about fractal_size and three times that, and
 * at each scale the finer view against the coarser tells a bit of front whether it is a tip (more fresh gas about it)
 * or a trough. Tips burn faster, troughs slower, the coarse scale most and the finer fractal_roughness as much, so
 * bulges grow on bulges, and the Le < 1 cells wrinkle them finer still. The blurs must keep up with the front (diffused
 * by stencil they lagged ~8 time units behind it and only sped the whole front up), so they are spread by exact
 * spectral diffusion (heat1_, heat2_) and relax fast; the flame's own diffusion is a hand-written 9-point stencil.
 */
export const FLAME_WAVES_3: RuleDef = {
  ...FLAME_WAVES_2,
  name: 'Flame waves 3 (fractal spirals)',
  description:
    'Flame waves 2\'s self-sustaining spirals with fronts wrinkled at several scales: bulges on bulges on cells, as real ' +
    'flames go fractal (here a stand-in for the burnt gas pushing out: tips burn faster, troughs slower, at each scale). ' +
    'fractal_gain for how wild, fractal_roughness for how much the finer scale counts, fractal_size for the scales.',
  reagents: [...FLAME_WAVES_2.reagents, 'b2', 'b3'],
  laplacian: 'spectral',
  // (512²: more room for the scales above the cells, and for spirals; at 256² they died out)
  size: { width: 512, height: 512 },
  params: [
    ...FLAME_WAVES_2.params.map((p) => (p.name === 'cool' ? { ...p, value: 0.08 } : p.name === 'refuel' ? { ...p, value: 0.15 } : p)),
    { name: 'fractal_gain', value: 1, min: 0, max: 3 },
    { name: 'fractal_roughness', value: 0.6, min: 0, max: 1 },
    { name: 'fractal_size', value: 6, min: 2, max: 15 },
    { name: 'blur_rate', value: 4, min: 1, max: 20 },
    // (set from fractal_size and blur_rate as the run starts: the blurs' spread, blur_rate·size², and nine times that)
    { name: 'heat_D1', value: 144, min: 0, max: 5000 },
    { name: 'heat_D2', value: 1296, min: 0, max: 50000 },
  ],
  paramHints: {
    ...FLAME_WAVES_2.paramHints,
    fractal_gain: 'How much faster a bulge burns (and a trough slower), at the coarse scale: 0 for Flame waves 2',
    fractal_roughness: 'How much the finer scale counts, against the coarse',
    fractal_size: 'The finer blur\'s size, in flame thicknesses (the coarse three times it); set heat_D1 to blur_rate·size² to match',
    blur_rate: 'How fast the blurs catch up with the front',
    heat_D1: 'The finer blur\'s spread: blur_rate·fractal_size²',
    heat_D2: 'The coarse blur\'s spread: blur_rate·(3·fractal_size)²',
  },
  paintable: ['Le', 'refuel', 'fractal_gain'],
  formula: FLAME_WAVES_2.formula
    .replace('delta_T = laplacian_T', 'delta_T = lapT')
    .replace('delta_Y = laplacian_Y/Le', 'delta_Y = lapY/Le')
    .replace('float w = beta*beta/(2.0*Le)*max(Y, 0.0)*exp(beta*(Tc - 1.0)/(1.0 + alpha*(Tc - 1.0)));', `float w = beta*beta/(2.0*Le)*max(Y, 0.0)*exp(beta*(Tc - 1.0)/(1.0 + alpha*(Tc - 1.0)));
// the burnt gas, blurred at two scales: spread exactly by heat1_/heat2_ each step and relaxing fast towards it
float burnt = clamp(1.0 - Y/fresh, 0.0, 1.0);
delta_b2 = (heat1_b2 - b2)/timestep + blur_rate*(burnt - b2);
delta_b3 = (heat2_b3 - b3)/timestep + blur_rate*(burnt - b3);
// tip or trough at each scale (at a tip the coarser view sees more fresh gas); the rate goes up by e^(2s), so the
// front's speed by about e^s
float sfr = fractal_gain*((b2 - b3) + fractal_roughness*(burnt - b2));
w *= exp(2.0*clamp(sfr, -1.0, 1.0));`)
    .replace('// the richness noise', `// the flame's own diffusion: the 9-point stencil, written out (heat mode takes the spectral channels)
${(['T', 'Y'] as const).map((X) => `float lap${X} = (4.0*(north_${X} + south_${X} + east_${X} + west_${X}) + north_east_${X} + north_west_${X} + south_east_${X} + south_west_${X} - 20.0*${X})/(6.0*dx*dx);`).join('\n')}
// the richness noise`),
  // (32 steps a frame: its FFT steps are slower, and it reads best seen more often)
  view: { ...FLAME_WAVES_2.view, stepsPerFrame: 32 },
  rest: [...FLAME_WAVES_2.rest, 0, 0],
  seed: [...FLAME_WAVES_2.seed, null, null],
  seedNoise: [...FLAME_WAVES_2.seedNoise, 0, 0],
};

/**
 * Flame waves 4: Flame waves 3 with a signal that is about the front's shape alone. 3's (the blurs' difference) was
 * nearly as big on a flat front as on a tip, so its gain mostly sped the whole flame up (and hit its clamp by gain 1).
 * Here each blur's level lines give the front's curvature at that scale (zero when flat, + for a bulge into fresh gas,
 * − for a trough); measured in each blur's size, tips burn faster and troughs slower. Fronts long and flat at one scale
 * are unstable at it (as in Darrieus–Landau), and each blur quiets the bends finer than itself, so the coarse scale
 * makes big bulges and the finer one (fractal_roughness as much) bulges on them. The boost saturates smoothly.
 */
export const FLAME_WAVES_4: RuleDef = {
  ...FLAME_WAVES_3,
  name: 'Flame waves 4 (curvature fractal)',
  description:
    'Flame waves 3 with the wrinkling driven by the front\'s curvature at two scales: bulges into fresh gas burn faster, ' +
    'troughs slower, so long flat fronts break into bulges with bulges on them. fractal_gain for how wild (paint it), ' +
    'fractal_roughness for how much the finer scale counts, heat_D1 / heat_D2 for the two scales.',
  // (roughness 0.3: the coarse bulges show plainly, the finer ones on them)
  params: FLAME_WAVES_3.params.filter((p) => p.name !== 'fractal_size').map((p) => (p.name === 'fractal_roughness' ? { ...p, value: 0.3 } : p)),
  paramHints: {
    ...Object.fromEntries(Object.entries(FLAME_WAVES_3.paramHints ?? {}).filter(([k]) => k !== 'fractal_size')),
    fractal_gain: 'How much faster a bulge burns (and a trough slower), per unit of curvature measured in the blur\'s size: 0 for Flame waves 2',
    heat_D1: 'The finer blur\'s spread: its size is √(heat_D1/blur_rate)',
    heat_D2: 'The coarse blur\'s spread: its size is √(heat_D2/blur_rate)',
  },
  formula: FLAME_WAVES_3.formula.replace(
    /\/\/ tip or trough at each scale[^\n]*\n[^\n]*\nfloat sfr = [^\n]*\nw \*= exp\(2\.0\*clamp\(sfr, -1\.0, 1\.0\)\);/,
    `// the front's curvature at each scale: of the blur's level lines, + where it bulges into fresh gas (burnt behind)
float gb2x = (east_b2 - west_b2)/(2.0*dx);
float gb2y = (south_b2 - north_b2)/(2.0*dx);
float gb2xx = (east_b2 + west_b2 - 2.0*b2)/(dx*dx);
float gb2yy = (south_b2 + north_b2 - 2.0*b2)/(dx*dx);
float gb2xy = (south_east_b2 - south_west_b2 - north_east_b2 + north_west_b2)/(4.0*dx*dx);
float gb22 = gb2x*gb2x + gb2y*gb2y;
float kb2 = -(gb2xx*gb2y*gb2y - 2.0*gb2x*gb2y*gb2xy + gb2yy*gb2x*gb2x)/pow(gb22 + 1e-6, 1.5);
float gb3x = (east_b3 - west_b3)/(2.0*dx);
float gb3y = (south_b3 - north_b3)/(2.0*dx);
float gb3xx = (east_b3 + west_b3 - 2.0*b3)/(dx*dx);
float gb3yy = (south_b3 + north_b3 - 2.0*b3)/(dx*dx);
float gb3xy = (south_east_b3 - south_west_b3 - north_east_b3 + north_west_b3)/(4.0*dx*dx);
float gb32 = gb3x*gb3x + gb3y*gb3y;
float kb3 = -(gb3xx*gb3y*gb3y - 2.0*gb3x*gb3y*gb3xy + gb3yy*gb3x*gb3x)/pow(gb32 + 1e-6, 1.5);
// in each blur's own size, the coarse one whole and the finer fractal_roughness as much; the rate goes up by e^(2s),
// saturating smoothly at e^±2, so the front's speed by about e^s
float sfr = fractal_gain*(sqrt(heat_D2/blur_rate)*kb3 + fractal_roughness*sqrt(heat_D1/blur_rate)*kb2);
w *= exp(2.0*sfr/sqrt(1.0 + sfr*sfr));`),
};

/**
 * Flame waves 5: Flame waves 4 at 256², and with lump_point for how pointy the lumps are. At 256² with 4's spacing the
 * first sweep burnt the whole field and nothing was left to carry on; dx 0.5 (the same cells over twice the area)
 * leaves room for the spirals to come round, as at 512². The points come from the tips: the most curved bit is boosted
 * most, so it sharpens itself. lump_point caps the boost a tip can get (smoothly, the slope at zero kept): at 1 as in
 * 4, lower and the tips can't outrun the rest of the lump, which rounds off as a front at even speed does (the troughs
 * keep their full slow-down, so they stay creased).
 */
export const FLAME_WAVES_5: RuleDef = {
  ...FLAME_WAVES_4,
  name: 'Flame waves 5 (cauliflower, 256px)',
  description:
    'Flame waves 4 at 256² (dx 0.5, so its spirals still have room), with lump_point for the lumps\' shape: 1 pointy ' +
    'tongues, lower for rounder cauliflower lumps (paint it, or fractal_gain, to mix them in places).',
  size: { width: 256, height: 256 },
  params: [
    ...FLAME_WAVES_4.params.map((p) => (p.name === 'dx' ? { ...p, value: 0.5, max: Math.max(p.max, 0.8) } : p)),
    { name: 'lump_point', value: 0.4, min: 0.05, max: 1 },
  ],
  paramHints: {
    ...FLAME_WAVES_4.paramHints,
    lump_point: 'How pointy the lumps are: the most a tip\'s burning can be boosted (1 as in Flame waves 4, lower for rounder lumps)',
  },
  paintable: [...FLAME_WAVES_4.paintable, 'lump_point'],
  formula: FLAME_WAVES_4.formula.replace(
    'w *= exp(2.0*sfr/sqrt(1.0 + sfr*sfr));',
    `// tips capped at lump_point, troughs at 1: c·s/√(c² + s²), the same slope either side of zero
float cap = mix(1.0, lump_point, step(0.0, sfr));
w *= exp(2.0*cap*sfr/sqrt(cap*cap + sfr*sfr));`),
};

/** KSE in octaves as Dan tuned it: 256², octaves wider apart (lacunarity ~3.26) and finer ones lower (roughness ~0.48). */
export const KSE_OCTAVES_256: RuleDef = {
  ...KSE_OCTAVES,
  name: 'Kuramoto–Sivashinsky in octaves (256px tuned)',
  params: KSE_OCTAVES.params.map((p) =>
    p.name === 'kse_lacunarity' ? { ...p, value: 3.25925925925926 } : p.name === 'kse_roughness' ? { ...p, value: 0.477777777777778 } : p,
  ),
  size: { width: 256, height: 256 },
  view: {
    ...KSE_OCTAVES.view,
    hueShape: 1.2, hueOffset: 0.6, fleckLow: -30, fleckHigh: 75, fleckGain: 1,
    custom: [{ on: true, low: 0, high: 1, power: 1, color: [1, 0.55, 0.2] }] as RuleDef['view']['custom'],
    customContrast: 1.2, customSaturation: 1, customGamma: 2.5,
  },
};

/**
 * Stable fluids (Stam 1999), in 2D as vorticity: ω, the fluid's spin, is all there is. Each step its velocity comes
 * exactly from it by FFT (flow_x_/flow_y_: the stream function ψ̂ = ω̂/|k|², u = ∂ψ/∂y, v = −∂ψ/∂x, so the flow never
 * compresses), then ω and the dye are carried along it semi-Lagrangian (advect_: each cell takes what was a step back
 * upstream, bilinearly), stable at any timestep, and ω spreads a little by viscosity. In 2D spin is carried, never
 * made, so like-spinning vortices merge and the swirls grow (the inverse cascade) as they slowly wind down. The
 * bilinear sampling blurs a little each step (its numerical diffusion, Stam's trade for stability).
 */
export const STABLE_FLUIDS: RuleDef = {
  name: 'Stable fluids (swirls)',
  description:
    'A 2D fluid by Stam\'s stable fluids, as vorticity: the flow comes from the spin ω exactly (FFT), and ω and the dye ' +
    'are carried along it semi-Lagrangian, stable at any step. Vortices pull the dye into spirals and merge with their ' +
    'own kind. Paint ω with the Seed tool to stir: + spins anticlockwise, − clockwise (Seed Values, on the Tool tab).',
  reagents: ['omega', 'dye'],
  laplacian: 'spectral',
  size: { width: 512, height: 512 },
  params: [
    { name: 'timestep', value: 0.25, min: 0.01, max: 2 },
    { name: 'dx', value: 1, min: 0.25, max: 4 },
    { name: 'viscosity', value: 0.01, min: 0, max: 0.2 },
    { name: 'dye_fade', value: 0, min: 0, max: 0.05 },
  ],
  paramHints: {
    timestep: 'Time per step: stable at any size, but longer steps carry things farther between looks (blurrier)',
    viscosity: 'How fast the spin spreads and winds down (0 for none: only the sampling\'s own blur)',
    dye_fade: 'How fast the dye fades away',
  },
  paintable: ['viscosity'],
  formula: `// the flow ω drives (exact, by FFT)
float ux = flow_x_omega;
float uy = flow_y_omega;
// viscosity: the 9-point Laplacian of ω, written out (the FFT is busy with the flow)
float lapw = (4.0*(north_omega + south_omega + east_omega + west_omega) + north_east_omega + north_west_omega + south_east_omega + south_west_omega - 20.0*omega)/(6.0*dx*dx);
// carried along the flow: each cell takes what was a step upstream
delta_omega = (advect_cubic_omega(ux, uy) - omega)/timestep + viscosity*lapw;
delta_dye = (advect_cubic_dye(ux, uy) - dye)/timestep - dye_fade*dye;`,
  rest: [0, 0],
  seed: [1.5, 1],
  seedNoise: [0, 0],
  initial: [
    // swirls of both spins, the field's quarter and half that
    // (gentle, ±0.15: slow enough to watch the bands wind up before they mix)
    { chem: 'omega', op: 'overwrite', fill: { type: 'gradient_noise', low: -0.15, high: 0.15, size: 128, octaves: 2, roughness: 0.4 }, shape: { type: 'everywhere' } },
    // dye in bands, to show the stirring
    ...Array.from({ length: 8 }, (_, i): Overlay => ({ chem: 'dye', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'rectangle', x0: 0, y0: i / 8, x1: 1, y1: i / 8 + 1 / 16 } })),
  ],
  view: { reagent: 'dye', low: 0, high: 1, tint: 'omega', stepsPerFrame: 2 },
  stir: { omega: 'omega', speed: 1 },
};

/**
 * Stable fluids with buoyant smoke: T, the smoke's heat, is carried along the flow and lifts it. In vorticity form the
 * lift (βT, up) turns into spin at its sideways edges: dω/dt += β·∂T/∂x, so a hot puff rolls up into a mushroom, its
 * rim curls (Kelvin–Helmholtz) and it breaks into ever finer wisps. The field wraps, so what rises comes back in
 * from below. Paint more T with the Seed tool.
 */
export const STABLE_SMOKE: RuleDef = {
  ...STABLE_FLUIDS,
  name: 'Stable fluids (rising smoke)',
  description:
    'Stable fluids with hot smoke: its heat T is carried along the flow and lifts it, the lift setting the fluid ' +
    'spinning at the smoke\'s edges, so a puff rises into a mushroom with curling rims. Paint T with the Seed tool for more.',
  reagents: ['omega', 'T'],
  params: [
    ...STABLE_FLUIDS.params.filter((p) => p.name !== 'dye_fade'),
    { name: 'buoyancy', value: 0.03, min: -0.3, max: 0.3 },
    { name: 'cooling', value: 0, min: 0, max: 0.05 },
  ],
  paramHints: {
    ...STABLE_FLUIDS.paramHints,
    buoyancy: 'How hard heat lifts the fluid (negative: heavy smoke that sinks)',
    cooling: 'How fast the smoke cools (and so slows)',
  },
  paintable: ['viscosity', 'buoyancy'],
  formula: `float ux = flow_x_omega;
float uy = flow_y_omega;
float lapw = (4.0*(north_omega + south_omega + east_omega + west_omega) + north_east_omega + north_west_omega + south_east_omega + south_west_omega - 20.0*omega)/(6.0*dx*dx);
// carried along, ω also spun up by the lift's sideways change (the curl of βT pointing up)
delta_omega = (advect_cubic_omega(ux, uy) - omega)/timestep + viscosity*lapw + buoyancy*x_gradient_T;
delta_T = (advect_cubic_T(ux, uy) - T)/timestep - cooling*T;`,
  seed: [null, 1],
  initial: [
    // a hot puff low down, slightly lopsided (a little noise in it) so it doesn't stay perfectly symmetric
    { chem: 'T', op: 'overwrite', fill: { type: 'bump', value: 1, edge: 6 }, shape: { type: 'circle', cx: 0.5, cy: 0.8, r: 0.08 } },
    { chem: 'T', op: 'multiply', fill: { type: 'gradient_noise', low: 0.85, high: 1, size: 32, octaves: 2 }, shape: { type: 'everywhere' } },
  ],
  view: { reagent: 'T', low: 0, high: 1, tint: 'omega', stepsPerFrame: 2 },
};

/**
 * The advection schemes, side by side on one test (after LeVeque's reversing swirl): a fixed random swirl ω, never
 * changing, drives an incompressible flow (exact by FFT) whose direction follows cos(π·time/period), so it stirs the
 * dye one way, slows, and stirs it back. The true answer is the starting checkerboard again at every whole period;
 * what each scheme brings back shows its error: blur (numerical diffusion), ripples (dispersion) or neither. The flow
 * is held in ux, uy so the flux schemes can see it at their neighbours. (Not in the menu: a benchmark for
 * lab/advection-schemes.ts; the schemes themselves are in the Fluids family, as Fluid swirls.)
 */
function advectionTest(name: string, scheme: string, dyeStep: string, extra: Partial<RuleDef> = {}): RuleDef {
  return {
    name: `Advection: ${name}`,
    description:
      `${scheme} A fixed swirl stirs the checkerboard and, each period, unstirs it: a perfect scheme gives back the ` +
      'checkerboard exactly at every whole period, so what comes back shows this one\'s blur or ripples.',
    // (clock: the time, step by step, the same everywhere: the app's own time only moves on between batches of steps)
    reagents: ['dye', 'ux', 'uy', 'omega', 'clock'],
    laplacian: 'spectral',
    size: { width: 256, height: 256 },
    params: [
      // (the flux schemes sweep each way every other step, so need 2·|u|·timestep/dx below 1: the swirl's fastest is
      // about 1.5, so 0.25 gives ~0.75)
      { name: 'timestep', value: 0.25, min: 0.01, max: 1 },
      { name: 'dx', value: 1, min: 0.25, max: 4 },
      { name: 'period', value: 300, min: 20, max: 2000 },
      ...(extra.params ?? []),
    ],
    paramHints: {
      timestep: 'Time per step: the flux schemes go unstable once the flow crosses a cell a step (Courant number 1)',
      period: 'Time for the swirl to stir and unstir the dye: the checkerboard should be back at every multiple of it',
      ...(extra.paramHints ?? {}),
    },
    paintable: [],
    formula: `// the swirl's flow, reversing smoothly each half period (ω itself is fixed)
float rev = cos(3.14159265*clock/period);
delta_clock = 1.0;
delta_ux = (rev*flow_x_omega - ux)/timestep;
delta_uy = (rev*flow_y_omega - uy)/timestep;
delta_omega = 0.0;
${dyeStep}`,
    rest: [0, 0, 0, 0, 0],
    seed: [1, null, null, null, null],
    seedNoise: [0, 0, 0, 0, 0],
    initial: [
      { chem: 'omega', op: 'overwrite', fill: { type: 'gradient_noise', low: -0.08, high: 0.08, size: 128, octaves: 1 }, shape: { type: 'everywhere' } },
      // an 8×8 checkerboard
      ...Array.from({ length: 32 }, (_, n): Overlay => {
        const j = Math.floor(n / 4), i = 2 * (n % 4) + (j % 2);
        return { chem: 'dye', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'rectangle', x0: i / 8, y0: j / 8, x1: (i + 1) / 8, y1: (j + 1) / 8 } };
      }),
    ],
    view: { reagent: 'dye', low: 0, high: 1, stepsPerFrame: 8 },
  };
}

/**
 * Flux-form advection of the reagents `qs`: each cell gains what flows in across its faces and loses what flows out,
 * less q times the faces' net inflow (the face velocities, means of the cells', don't quite cancel, and uncorrected
 * that slight squeeze piled the dye up until it blew); x and y take turns (dimensional splitting), each sweep a double step. Gives
 * `adv_<q>`, q's rate of change. `face(F, L, R, LL, RR, u)` writes statements ending in `float F = …`: the flux
 * across a face from L to R (LL beyond L, RR beyond R) at face velocity u (+ from L to R). Needs ux, uy and clock.
 */
type FaceFlux = (F: string, L: string, R: string, LL: string, RR: string, u: string) => string;
function fluxAdvect(face: FaceFlux, qs: string[]) {
  return `// the flow at each face, the mean of the cells either side
float ue = 0.5*(ux + east_ux);
float uw = 0.5*(west_ux + ux);
float vn = 0.5*(uy + north_uy);
float vs = 0.5*(south_uy + uy);
// split by direction (both at once is unstable for the second-order ones): x on odd steps, y on even, each at twice
// the rate, so a pair of steps moves things a whole step each way
float sx = step(0.5, fmod(clock/timestep + 0.25, 2.0));
${qs.map((q) => `${face(`Fe_${q}`, q, `east_${q}`, `west_${q}`, `east2_${q}`, 'ue')}
${face(`Fw_${q}`, `west_${q}`, q, `west2_${q}`, `east_${q}`, 'uw')}
${face(`Gn_${q}`, q, `north_${q}`, `south_${q}`, `north2_${q}`, 'vn')}
${face(`Gs_${q}`, `south_${q}`, q, `south2_${q}`, `north_${q}`, 'vs')}
float adv_${q} = -2.0*(sx*(Fe_${q} - Fw_${q} - ${q}*(ue - uw)) + (1.0 - sx)*(Gn_${q} - Gs_${q} - ${q}*(vn - vs)))/dx;`).join('\n')}`;
}

// upwind: the face carries what's on its upstream side
const upwindFlux = (L: string, R: string, u: string) => `0.5*(${u} + abs(${u}))*${L} + 0.5*(${u} - abs(${u}))*${R}`;
const UPWIND_FACE: FaceFlux = (F, L, R, _LL, _RR, u) => `float ${F} = ${upwindFlux(L, R, u)};`;
// Lax–Wendroff: the centred flux less the next Taylor term (the sweep's double step in its Courant number)
const LAX_WENDROFF_FACE: FaceFlux = (F, L, R, _LL, _RR, u) => `float ${F} = ${u}*0.5*(${L} + ${R}) - ${u}*${u}*timestep/dx*(${R} - ${L});`;
// flux-limited: upwind plus Lax–Wendroff's correction, scaled by the limiter of the upstream slope ratio r
const LIMITED_FACE: FaceFlux = (F, L, R, LL, RR, u) => `// ${F}: r, the upstream slope over this face's (upstream is the side u comes from)
float d${F} = ${R} - ${L};
float r${F} = mix(${RR} - ${R}, ${L} - ${LL}, step(0.0, ${u}))*d${F}/(d${F}*d${F} + 1e-12);
float p${F} = ${limiterBlend(`r${F}`)};
float ${F} = ${upwindFlux(L, R, u)} + 0.5*abs(${u})*(1.0 - 2.0*abs(${u})*timestep/dx)*p${F}*d${F};`;
const LIMITER_PARAM: ParamSpec = { name: 'limiter', value: 1, min: 0, max: 3 };
const LIMITER_HINT = 'Which limiter: 0 minmod, 1 van Leer, 2 MC, 3 superbee (in between blends the two either side)';

/** First-order upwind (donor cell): never overshoots, but smears everything, more the slower it moves across cells. */
export const ADVECT_UPWIND = advectionTest('upwind',
  'First-order upwind (donor cell): each face carries what is upstream of it. Never makes new highs or lows, but ' +
  'smears heavily (its numerical diffusion is ½|u|·dx(1 − Courant number)).',
  `${fluxAdvect(UPWIND_FACE, ['dye'])}\ndelta_dye = adv_dye;`);

/** Lax–Wendroff: second order (sharp where smooth), but its edges trail ripples, overshooting below 0 and above 1. */
export const ADVECT_LAX_WENDROFF = advectionTest('Lax–Wendroff',
  'Lax–Wendroff: second order, the face flux corrected by the next term of the Taylor series. Much less blur than ' +
  'upwind, but sharp edges trail ripples that overshoot below 0 and above 1 (dispersion: short waves move too slowly).',
  `${fluxAdvect(LAX_WENDROFF_FACE, ['dye'])}\ndelta_dye = adv_dye;`);

/**
 * Flux-limited (TVD): Lax–Wendroff's correction scaled by a limiter φ(r) of the upstream slope ratio r, so it is
 * second order where the dye is smooth and falls back to upwind at edges and extremes: sharp, and no ripples.
 * `limiter` blends smoothly between four classic ones (0 minmod … 3 superbee).
 */
export const ADVECT_LIMITED = advectionTest('flux-limited (TVD)',
  'Flux-limited (TVD): Lax–Wendroff\'s correction where the dye is smooth, upwind at edges and peaks, chosen by a ' +
  'limiter of the upstream slopes: sharp and ripple-free. limiter: 0 minmod (softest), 1 van Leer, 2 MC, 3 superbee ' +
  '(sharpest, squares off smooth hills), and blends between.',
  `${fluxAdvect(LIMITED_FACE, ['dye'])}\ndelta_dye = adv_dye;`,
  { params: [LIMITER_PARAM], paramHints: { limiter: LIMITER_HINT } });

/** φ(r) for the `limiter` param: minmod, van Leer, MC, superbee at 0–3, each weighted by its closeness (a smooth blend). */
function limiterBlend(r: string) {
  const phis = [
    `max(0.0, min(1.0, ${r}))`,
    `(${r} + abs(${r}))/(1.0 + abs(${r}))`,
    `max(0.0, min(min(2.0*${r}, 0.5*(1.0 + ${r})), 2.0))`,
    `max(0.0, max(min(2.0*${r}, 1.0), min(${r}, 2.0)))`,
  ];
  return phis.map((p, k) => `max(0.0, 1.0 - abs(limiter - ${k}.0))*${p}`).join(' + ');
}

/** Semi-Lagrangian, bilinear: what Stam's stable fluids uses. Stable at any step; blurs a bit each step. */
export const ADVECT_SL_BILINEAR = advectionTest('semi-Lagrangian, bilinear',
  'Semi-Lagrangian, bilinear (Stam\'s stable fluids): each cell takes the dye from a step upstream, blending the four ' +
  'cells about that point. Stable at any timestep (try 2), never overshoots, but blurs a little every step.',
  'delta_dye = (advect_dye(ux, uy) - dye)/timestep;');

/** Semi-Lagrangian, clamped cubic: the same with a 4×4 Catmull–Rom, held within the nearest four's range. */
export const ADVECT_SL_CUBIC = advectionTest('semi-Lagrangian, cubic',
  'Semi-Lagrangian, clamped cubic: as bilinear, but Catmull–Rom over the 4×4 cells about the point, clamped to the ' +
  'nearest four\'s range. Far sharper, still stable at any timestep and never overshoots.',
  'delta_dye = (advect_cubic_dye(ux, uy) - dye)/timestep;');

/**
 * Stable fluids (swirls) with the spin and the dye carried by another advection scheme, to see what each does to a
 * real flow: upwind smears the vortices (they slow and grow soft), Lax–Wendroff keeps them sharp but rings, flux-limited
 * is sharp without rings, bilinear semi-Lagrangian blurs (but takes any step). The flux schemes keep the flow in ux, uy
 * (to read it at the faces, a step behind) and take turns along x and y by the clock; they go unstable once the flow
 * crosses half a cell a step, so they run shorter steps, more to a frame, on a gentler flow (half the spin).
 */
function fluidWith(label: string, scheme: string, face: FaceFlux | 'bilinear', extra: Partial<RuleDef> = {}): RuleDef {
  const lapw = '(4.0*(north_omega + south_omega + east_omega + west_omega) + north_east_omega + north_west_omega + south_east_omega + south_west_omega - 20.0*omega)/(6.0*dx*dx)';
  const flux = face !== 'bilinear';
  return {
    ...STABLE_FLUIDS,
    // (half Stable fluids' spin: a slower, gentler flow, which the flux schemes' short steps can follow at 512²)
    initial: STABLE_FLUIDS.initial.map((o) => (o.fill.type === 'gradient_noise' ? { ...o, fill: { ...o.fill, low: -0.07, high: 0.07 } } : o)),
    name: `Fluid swirls: ${label}`,
    description: `Stable fluids (swirls) with the spin and the dye carried by ${scheme}`,
    reagents: [...STABLE_FLUIDS.reagents, 'ux', 'uy', 'clock'],
    params: [
      ...STABLE_FLUIDS.params.map((p) => (flux && p.name === 'timestep' ? { ...p, value: 0.1, max: 0.3 } : p)),
      ...(extra.params ?? []),
    ],
    paramHints: {
      ...STABLE_FLUIDS.paramHints,
      ...(flux ? { timestep: 'Time per step: keep the flow under half a cell a step (the flux schemes blow up beyond)' } : {}),
      ...(extra.paramHints ?? {}),
    },
    formula: `// the flow ω drives (exact, by FFT), kept for the faces to read
delta_ux = (flow_x_omega - ux)/timestep;
delta_uy = (flow_y_omega - uy)/timestep;
delta_clock = 1.0;
float lapw = ${lapw};
${flux ? `${fluxAdvect(face, ['omega', 'dye'])}
delta_omega = adv_omega + viscosity*lapw;
delta_dye = adv_dye - dye_fade*dye;` : `delta_omega = (advect_omega(flow_x_omega, flow_y_omega) - omega)/timestep + viscosity*lapw;
delta_dye = (advect_dye(flow_x_omega, flow_y_omega) - dye)/timestep - dye_fade*dye;`}`,
    rest: [...STABLE_FLUIDS.rest, 0, 0, 0],
    seed: [...STABLE_FLUIDS.seed, null, null, null],
    seedNoise: [...STABLE_FLUIDS.seedNoise, 0, 0, 0],
    // (about the same speed on screen: 0.25 × 2 a frame, or 0.1 × 4)
    view: { ...STABLE_FLUIDS.view, stepsPerFrame: flux ? 4 : 2 },
    // (a drag's shove kept well under the flux schemes' limit, half a cell a step)
    // (Push sets the flow under the brush to the drag's, from ux and uy: Dan, it only changed the swirliness)
    stir: { ...STABLE_FLUIDS.stir!, ...(flux ? { max: 2 } : {}), ux: 'ux', uy: 'uy' },
  };
}

export const FLUID_UPWIND = fluidWith('upwind', 'first-order upwind: never overshoots, but smears heavily, so the vortices go soft and slow down fast.', UPWIND_FACE);
export const FLUID_LAX_WENDROFF = fluidWith('Lax–Wendroff', 'Lax–Wendroff: second order and sharp, but edges ring with ripples that overshoot.', LAX_WENDROFF_FACE);
export const FLUID_LIMITED = fluidWith('flux-limited', 'a flux-limited (TVD) scheme: sharp where smooth, upwind at edges, so no ripples. limiter: 0 minmod … 3 superbee.', LIMITED_FACE,
  { params: [LIMITER_PARAM], paramHints: { limiter: LIMITER_HINT } });
export const FLUID_BILINEAR = fluidWith('bilinear semi-Lagrangian', 'bilinear semi-Lagrangian (Stam\'s original): stable at any step, but blurrier than the cubic one Stable fluids uses.', 'bilinear');

/**
 * Schrödinger's Smoke (Chern, Knöppel, Pinkall, Schröder & Weißmann 2016, incompressible Schrödinger flow): the fluid
 * is a two-part wavefunction ψ = (ψ1, ψ2) of unit size, and its velocity is ψ's phase gradient, u = Im(ψ̄·∇ψ) (ħ = 1).
 * Each step: ψ moves by the free Schrödinger equation (exact, by FFT), is renormalised, and is projected: the flow's
 * divergence d = Im(ψ̄·∇²ψ) is solved for, ∇²φ = d (FFT), and ψ turned by e^{−iφ}, which takes ∇φ off the velocity.
 * Vortices are where ψ1's phase winds round (ψ2 fills their cores): points that drift in each other's flow and never
 * spread or fade, so vortex pairs glide and two pairs leapfrog for ever (Love's 2D leapfrog: the inner pair speeds
 * through the outer, which slows and narrows, and they swap). The steps are three passes, chosen by the clock (one
 * pass's results are the next's FFT input): A the Schrödinger step and renormalising, with the dye carried along the
 * flow; B the divergence; C the projection. Painted dye is carried along too.
 */
function schrodingerSmoke(): string {
  const comps = [['a1', 'b1'], ['a2', 'b2']];
  // a 9-point Laplacian, written out (the FFT takes the propagator and Poisson)
  const lap = (X: string) => `(4.0*(north_${X} + south_${X} + east_${X} + west_${X}) + north_east_${X} + north_west_${X} + south_east_${X} + south_west_${X} - 20.0*${X})/(6.0*dx*dx)`;
  return `// which pass: A (0) Schrödinger step, B (1) divergence, C (2) projection. clock counts them itself, 0, 1, 2, 0 …,
// snapped to a whole number each step, so changing the timestep (a slider dragged) can't throw them out of turn
float pass = fmod(floor(clock + 0.5), 3.0);
float isA = 1.0 - step(0.5, pass);
float isC = step(1.5, pass);
float isB = 1.0 - isA - isC;
delta_clock = (fmod(pass + 1.0, 3.0) - clock)/timestep;
// A: the velocity of the projected ψ, Im(ψ̄∇ψ), carrying the dye; then the free step e^{iΔt/2} and back to unit size
float uxn = ${comps.map(([a, b]) => `${a}*x_gradient_${b} - ${b}*x_gradient_${a}`).join(' + ')};
float uyn = ${comps.map(([a, b]) => `${a}*y_gradient_${b} - ${b}*y_gradient_${a}`).join(' + ')};
${comps.map(([a, b]) => `float p${a} = wave_cos_${a} + wave_sin_${b};\nfloat p${b} = wave_cos_${b} - wave_sin_${a};`).join('\n')}
float norm = rsqrt(${comps.flat().map((x) => `p${x}*p${x}`).join(' + ')} + 1e-20);
// B: the divergence of the flow, Im(ψ̄∇²ψ)
float dn = ${comps.map(([a, b]) => `${a}*${lap(b)} - ${b}*${lap(a)}`).join(' + ')};
// C: turn ψ by e^{−iφ}, ∇²φ = d
float cph = cos(poisson_d);
float sph = sin(poisson_d);
${comps.map(([a, b]) => `delta_${a} = (isA*p${a}*norm + isC*(${a}*cph + ${b}*sph) - (isA + isC)*${a})/timestep;
delta_${b} = (isA*p${b}*norm + isC*(${b}*cph - ${a}*sph) - (isA + isC)*${b})/timestep;`).join('\n')}
delta_d = isB*(dn - d)/timestep;
delta_ux = isA*(uxn - ux)/timestep;
delta_uy = isA*(uyn - uy)/timestep;
delta_dye = isA*(advect_cubic_dye(uxn, uyn) - dye)/timestep;
// (how much ψ2 there is, for the view: 1 in the vortex cores)
delta_core = (a2*a2 + b2*b2 - core)/timestep;`;
}

export const SCHRODINGER_SMOKE: RuleDef = {
  name: 'Schrödinger\'s Smoke (leapfrogging vortices)',
  description:
    'Schrödinger\'s Smoke (Chern et al. 2016): the fluid is a two-part wavefunction, its velocity the phase gradient, ' +
    'moved by the Schrödinger equation and kept incompressible by projection. Vortices are points where the phase ' +
    'winds; they never spread, so two vortex pairs leapfrog through each other for ever, trailing dye. Paint dye with the Seed tool.',
  // (wave_ and poisson_ must be in different groups of 8 reagents: ψ, clock and the flow in the first, d in the second)
  reagents: ['a1', 'b1', 'a2', 'b2', 'dye', 'ux', 'uy', 'clock', 'd', 'core'],
  laplacian: 'spectral',
  size: { width: 256, height: 256 },
  params: [
    // (ħ = 1, dx 1: a vortex r cells away moves things at 1/r cells per time)
    { name: 'timestep', value: 3, min: 0.1, max: 8 },
    { name: 'dx', value: 1, min: 0.25, max: 4 },
  ],
  paramHints: {
    timestep: 'Time per step (each is three passes): exact and stable at any size, but longer steps make the vortices\' paths coarser',
  },
  paintable: [],
  formula: schrodingerSmoke(),
  stepCycle: 3,
  rest: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [null, null, null, null, 1, null, null, null, null, null],
  seedNoise: Array(10).fill(0),
  initial: [
    // ψ1: two vortex pairs on one axis, the inner half as wide as the outer (Love's leapfrog: above 0.38 they pass
    // through each other), + above and − below so both pairs glide the same way
    ...(['cos', 'sin'] as const).map((part, k): Overlay => ({
      chem: k ? 'b1' : 'a1', op: 'overwrite', shape: { type: 'everywhere' },
      fill: { type: 'vortices', amp: 0.98, core: 3, part, list: [[0.25, 0.32, 1], [0.25, 0.68, -1], [0.25, 0.41, 1], [0.25, 0.59, -1]] },
    })),
    // ψ2: a little everywhere, so the cores (where ψ1 vanishes) stay smooth
    { chem: 'a2', op: 'overwrite', fill: { type: 'constant', value: 0.2 }, shape: { type: 'everywhere' } },
    // dye: a cloud about each side's pair, to trail behind, and two bands across their path for them to plough through
    ...[0.365, 0.635].map((y): Overlay => ({ chem: 'dye', op: 'overwrite', fill: { type: 'bump', value: 1, edge: 3 }, shape: { type: 'circle', cx: 0.25, cy: y, r: 0.06 } })),
    ...[0.55, 0.8].map((x): Overlay => ({ chem: 'dye', op: 'overwrite', fill: { type: 'constant', value: 0.6 }, shape: { type: 'rectangle', x0: x, y0: 0.2, x1: x + 0.03, y1: 0.8 } })),
  ],
  view: { reagent: 'dye', low: 0, high: 1, tint: 'core', stepsPerFrame: 6 },
  vortexPush: { re: 'a1', im: 'b1', core: 3 },
};

/**
 * Vortex pairs (cx, cy, heading in degrees, width), each a + and a − vortex side by side: a pair glides along its
 * heading, the narrow ones fastest. + sits on the left of the heading.
 */
const SMOKE_PAIRS: [number, number, number, number][] = [
  [0.2, 0.3, 20, 0.08], [0.8, 0.36, 170, 0.1], [0.5, 0.86, -80, 0.07],
  [0.28, 0.74, -35, 0.09], [0.76, 0.74, -140, 0.075], [0.56, 0.14, 100, 0.085],
];
const pairVortices = (pairs: typeof SMOKE_PAIRS): [number, number, number][] => pairs.flatMap(([cx, cy, deg, w]) => {
  const a = (deg * Math.PI) / 180, px = Math.sin(a) * w / 2, py = -Math.cos(a) * w / 2;
  return [[cx - px, cy - py, 1], [cx + px, cy + py, -1]] as [number, number, number][];
});

export const SCHRODINGER_SMOKE_PAIRS: RuleDef = {
  ...SCHRODINGER_SMOKE,
  name: 'Schrödinger\'s Smoke (vortex pairs)',
  description:
    'Schrödinger\'s Smoke with six vortex pairs gliding every which way, each in its own cloud of dye: narrow pairs ' +
    'are faster; where they meet they swap partners, scatter off each other and bend each other\'s paths.',
  initial: [
    ...(['cos', 'sin'] as const).map((part, k): Overlay => ({
      chem: k ? 'b1' : 'a1', op: 'overwrite', shape: { type: 'everywhere' },
      fill: { type: 'vortices', amp: 0.98, core: 3, part, list: pairVortices(SMOKE_PAIRS) },
    })),
    { chem: 'a2', op: 'overwrite', fill: { type: 'constant', value: 0.2 }, shape: { type: 'everywhere' } },
    ...SMOKE_PAIRS.map(([cx, cy, , w], i): Overlay => ({ chem: 'dye', op: 'overwrite', fill: { type: 'bump', value: 0.55 + 0.09 * i, edge: 3 }, shape: { type: 'circle', cx, cy, r: 0.7 * w } })),
  ],
  view: { ...SCHRODINGER_SMOKE.view, customGamma: 1.92 },
};

/**
 * A swarm of vortex pairs scattered at random (a fixed seed, so it's the same each time) with random headings and
 * widths, kept apart a little so none start on top of another: like smoke puffed in from all sides, no aim to it.
 */
const SMOKE_SWARM: [number, number, number, number][] = (() => {
  let seed = 20261126;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const out: [number, number, number, number][] = [];
  while (out.length < 10) {
    const p: [number, number, number, number] = [rnd(), rnd(), rnd() * 360 - 180, 0.05 + 0.05 * rnd()];
    // (apart on the torus, by more than their sizes)
    if (out.every(([x, y, , w]) => Math.hypot(Math.min(Math.abs(x - p[0]), 1 - Math.abs(x - p[0])), Math.min(Math.abs(y - p[1]), 1 - Math.abs(y - p[1]))) > 1.6 * (w + p[3]))) out.push(p);
  }
  return out;
})();

export const SCHRODINGER_SMOKE_SWARM: RuleDef = {
  ...SCHRODINGER_SMOKE_PAIRS,
  name: 'Schrödinger\'s Smoke (vortex swarm)',
  description:
    'Schrödinger\'s Smoke with ten vortex pairs scattered at random, each gliding its own way in a puff of dye: they ' +
    'meet by chance, swap partners, scatter, and wander off as new pairs.',
  initial: [
    ...(['cos', 'sin'] as const).map((part, k): Overlay => ({
      chem: k ? 'b1' : 'a1', op: 'overwrite', shape: { type: 'everywhere' },
      fill: { type: 'vortices', amp: 0.98, core: 3, part, list: pairVortices(SMOKE_SWARM) },
    })),
    { chem: 'a2', op: 'overwrite', fill: { type: 'constant', value: 0.2 }, shape: { type: 'everywhere' } },
    ...SMOKE_SWARM.map(([cx, cy, , w], i): Overlay => ({ chem: 'dye', op: 'overwrite', fill: { type: 'bump', value: 0.5 + 0.05 * i, edge: 3 }, shape: { type: 'circle', cx, cy, r: 0.7 * w } })),
  ],
};

/**
 * A swarm of leapfrogging vortex rings: like the swarm, scattered at random (a fixed seed) with random headings, but
 * each is two pairs on one axis, the inner half as wide as the outer (as Leapfrogging vortices' are), so as each one
 * glides its pairs pass through each other over and over, until they meet another and swap partners.
 */
const SMOKE_LEAPFROGS: [number, number, number, number][] = (() => {
  let seed = 20261127;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const out: [number, number, number, number][] = [];
  // (big enough that the inner pair's cores stay apart: 0.15 is ~38 cells across the outer, ~19 the inner)
  while (out.length < 4) {
    const p: [number, number, number, number] = [rnd(), rnd(), rnd() * 360 - 180, 0.15 + 0.04 * rnd()];
    if (out.every(([x, y, , w]) => Math.hypot(Math.min(Math.abs(x - p[0]), 1 - Math.abs(x - p[0])), Math.min(Math.abs(y - p[1]), 1 - Math.abs(y - p[1]))) > 1.15 * (w + p[3]))) out.push(p);
  }
  return out;
})();

export const SCHRODINGER_SMOKE_LEAPFROG_SWARM: RuleDef = {
  ...SCHRODINGER_SMOKE_PAIRS,
  name: 'Schrödinger\'s Smoke (leapfrog swarm)',
  description:
    'Schrödinger\'s Smoke with four leapfrogging vortex pairs-of-pairs scattered at random, each heading its own way in ' +
    'a puff of dye: in each, the pairs keep passing through each other as they go, until they meet another and swap partners.',
  initial: [
    ...(['cos', 'sin'] as const).map((part, k): Overlay => ({
      chem: k ? 'b1' : 'a1', op: 'overwrite', shape: { type: 'everywhere' },
      fill: { type: 'vortices', amp: 0.98, core: 3, part, list: pairVortices(SMOKE_LEAPFROGS.flatMap(([cx, cy, deg, w]) => [[cx, cy, deg, w], [cx, cy, deg, w / 2]] as typeof SMOKE_LEAPFROGS)) },
    })),
    { chem: 'a2', op: 'overwrite', fill: { type: 'constant', value: 0.2 }, shape: { type: 'everywhere' } },
    ...SMOKE_LEAPFROGS.map(([cx, cy, , w], i): Overlay => ({ chem: 'dye', op: 'overwrite', fill: { type: 'bump', value: 0.5 + 0.1 * i, edge: 3 }, shape: { type: 'circle', cx, cy, r: 0.6 * w } })),
  ],
};

/**
 * Wind ripples in sand (Nishimori & Ouchi 1993), ported from Dusty Dunes v12 (Enki; ~/dev/shaders/dunes): every cell
 * launches `flux` of sand each step, which hops downwind (east) `hop` cells plus `hop_rise` per unit of height it
 * starts from, landing shared between the two cells either side of where it comes down (so not a grain is lost);
 * creep, weaker along the crests, relaxes the surface. Higher sand hops further, so bumps throw sand onto the next
 * bump downwind and ripples grow about a hop apart, lopsided (a gentle stoss, a steep lee) and creeping downwind,
 * merging and forking. Gust patches drift downwind varying the hop, which keeps forks forming and moving. One pass
 * a step: the landings are gathered from the 2–11 cells upwind (sample_). `shade` is the sand lit by a low sun
 * downwind, so the steep lee faces catch it. The Seed tool flattens the sand: watch the ripples come back.
 */
function rippleSaltation(h: string, rate = '1.0') {
  return Array.from({ length: 10 }, (_, n) => {
    const k = n + 2;
    return `hp = clamp(hop*(1.0 + gust*(sample_g(${-k}.0 - gust_speed*clock, 0.0) - 0.5)) + hop_rise*sample_${h}(${-k}.0, 0.0), 2.5, 10.5);
land += ${rate === '1.0' ? '' : `sample_${rate}(${-k}.0, 0.0)*`}flux*max(0.0, 1.0 - abs(hp - ${k}.0));`;
  }).join('\n');
}

const SAND_VIEW = (reagents: number): RuleDef['view'] => ({
  reagent: 'shade', low: 0, high: 1, palette: 7, stepsPerFrame: 4,
  custom: [{ on: true, low: 0, high: 1, power: 1, color: [0.86, 0.56, 0.33] },
    ...Array.from({ length: reagents - 1 }, () => ({ on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] as [number, number, number] }))],
  customContrast: 1.1, customSaturation: 1, customGamma: 1.2,
});

export const SAND_RIPPLES: RuleDef = {
  name: 'Sand ripples',
  description:
    'Wind ripples (Nishimori & Ouchi), from Dusty Dunes: sand hops downwind (east) further the higher it starts, so ' +
    'ripples grow about a hop apart from noise, lopsided and creeping downwind, forking and merging; gusts vary the hop. ' +
    'Lit by a low sun downwind. Seed flattens the sand, and the ripples come back.',
  reagents: ['shade', 'h', 'g', 'clock'],
  discrete: true,
  size: { width: 512, height: 512 },
  params: [
    { name: 'hop', value: 6, min: 3, max: 9 },
    { name: 'hop_rise', value: 1, min: 0, max: 2 },
    { name: 'flux', value: 0.1, min: 0, max: 0.3 },
    { name: 'creep', value: 0.08, min: 0, max: 0.2 },
    { name: 'creep_along', value: 0.25, min: 0, max: 1 },
    { name: 'gust', value: 0.5, min: 0, max: 1 },
    { name: 'gust_speed', value: 0.13, min: 0, max: 1 },
    { name: 'gust_size', value: 48, min: 8, max: 512 },
    { name: 'gust_size_y', value: 48, min: 8, max: 512 },
    { name: 'sun', value: 0.35, min: 0.05, max: 1.5 },
    { name: 'relief', value: 0.12, min: 0, max: 1 },
  ],
  paramHints: {
    hop: 'Cells sand hops from level ground (about the ripples\' spacing; 2.5–10.5 in all)',
    hop_rise: 'Extra cells per unit of height it starts from: what makes ripples grow (0: none)',
    flux: 'Sand each cell launches per step (how fast everything goes)',
    creep: 'Surface relaxation across the crests (above ~0.1 no ripples form at hop 6)',
    creep_along: 'Creep along the crests, times creep (less: shorter crests, more forks)',
    gust: 'How much the hop varies in gust patches (more: more forks)',
    gust_speed: 'Cells per step the gust patches drift downwind',
    gust_size: 'How wide the gust patches are, across the screen (cells; at Restart)',
    gust_size_y: 'How tall the gust patches are, down the screen (cells; at Restart): smaller breaks the crests up more often along their length',
    sun: 'The sun\'s height above the horizon (radians), downwind: low shows the ripples best',
    relief: 'How steep the ripples look in the light (the view only)',
  },
  paintable: ['flux', 'hop'],
  doze: { height: 'h' },
  formula: `// the sand landing here this step: from each of the cells 2–11 upwind, its flux if its hop comes down here
float land = 0.0;
float hp = 0.0;
${rippleSaltation('h')}
// creep, weaker along the crests
float hn = h - flux + land + creep*(east_h + west_h - 2.0*h) + creep*creep_along*(north_h + south_h - 2.0*h);
// the view: lit by a low sun downwind (east)
float zx = 0.5*relief*(east_h - west_h);
float zy = 0.5*relief*(north_h - south_h);
shade = max(0.0, (-zx*cos(sun) + sin(sun))/sqrt(zx*zx + zy*zy + 1.0))/sin(sun)*0.6;
h = hn;
clock = clock + 1.0;`,
  rest: [0.6, 0, 0.5, 0],
  seed: [null, 0, null, null],
  seedNoise: [0, 0, 0, 0],
  initial: [
    { chem: 'h', op: 'overwrite', fill: { type: 'white_noise', low: -0.5, high: 0.5 }, shape: { type: 'everywhere' } },
    { chem: 'g', op: 'overwrite', fill: { type: 'gradient_noise', low: 0, high: 1, size: 48, octaves: 1, sizeParam: 'gust_size', sizeYParam: 'gust_size_y' }, shape: { type: 'everywhere' } },
  ],
  view: SAND_VIEW(4),
};

/**
 * Dunes with ripples on them: two scales of sand. The dunes H (a continuum model in the spirit of Kroy, Sauermann &
 * Herrmann's): the wind's push tau rises on windward slopes, measured a little upwind (the flow over a hill speeds up
 * ahead of its crest, which is what makes flat sand unstable into dunes); behind a brink, in the lee of anything
 * higher upwind than a 1-in-`shadow` line, the flow has separated and tau is 0; the sand flux q catches up with what
 * tau can carry over `saturation` cells, and H changes by q's divergence (no sand lost). H is the sand's depth over a
 * hard floor the wind can't dig into, so how much sand there is (about 5 deep to start) bounds the dunes. Slopes past `repose` avalanche,
 * so the lee sides become slip faces. The ripples r are Sand ripples' model riding on top (a relief, moving no sand
 * of their own: when they carried it, it drained the windward slopes), run at the wind's strength: fast up the
 * windward slopes, fading on the slip faces (no wind there, and the avalanches smooth them).
 */
function dunesFormula(deeper = false) {
  const shadowTerms = Array.from({ length: 12 }, (_, n) => `sample_H(${-2 * (n + 1)}.0, 0.0) + ${2 * (n + 1)}.0*(-1.0/shadow)`);
  const aval = (nb: string) => `${nb} - H - clamp(${nb} - H, -repose, repose)`;
  return `// --- dunes
// the wind's push, from the slope measured a little upwind (it peaks ahead of the crest)
float slope_up = (sample_H(0.0, 0.0) - sample_H(-4.0, 0.0))/4.0;
// the lee: anything upwind standing above a 1-in-shadow line down to here hides this cell from the wind
float top = -1e9;
${shadowTerms.map((s) => `top = max(top, ${s});`).join('\n')}
float hide = top - H;
// (the boost saturates smoothly, at most 2.5 times, so steep slopes can't feed on themselves)
float taun = max(0.0, 1.0 + 1.5*tanh(windward*slope_up/1.5))*(1.0 - smoothstep(0.0, 0.6, hide));
// the flux catches up with what the wind can carry, over saturation cells (from upwind, a cell a step)
float qn = west_q + (dune_flux*taun - west_q)/saturation;
// the ground under the sand: the wind can't pick up more than is there (H is sand depth), so troughs stop at the floor
qn = min(qn, west_q + max(H, 0.0));
// slopes past repose slide (each pair of cells swaps the excess, so no sand is lost)
// (at 0.24, about as fast as a step can take: the slope stands above repose by about the flux over 0.24)
float slide = 0.24*(${['east_H', 'west_H', 'north_H', 'south_H'].map(aval).join(' + ')});
float Hn = H - (q - west_q) + slide + 0.01*(east_H + west_H + north_H + south_H - 4.0*H);
${deeper ? `// --- ripples on top, carrying sand: launched in proportion to the wind (none in the lee), smoothed where the sand
// slides; ripple sand that comes to rest joins the dunes, fast in the lee, slowly everywhere (the two layers' total is
// kept exactly). The ripples drain the windward slopes into the lee, and the hollows go on deepening
float land = 0.0;
float hp = 0.0;
${rippleSaltation('r', 'tau')}
${(['east', 'west', 'north', 'south'] as const).map((d) => `float s_${d} = ${d === 'east' || d === 'west' ? 'creep' : 'creep*creep_along'} + 0.15*smoothstep(0.5*repose, repose, abs(${d}_H - H));`).join('\n')}
float rn = r - flux*tau + land + s_east*(east_r - r) + s_west*(west_r - r) + s_north*(north_r - r) + s_south*(south_r - r);
float settle = (0.002 + 0.05*(1.0 - smoothstep(0.0, 0.5, tau)))*rn;
rn -= settle;
Hn += settle;
` : `// --- ripples on top: Sand ripples' step (the same launch everywhere, so the ripples themselves move no sand overall),
// run faster where the wind is stronger and not at all in the lee, where they fade; smoothed where the sand slides
float land = 0.0;
float hp = 0.0;
${rippleSaltation('r')}
// (the smoothing is set face by face, from the slope across each face, so it moves sand between cells without losing any)
${(['east', 'west', 'north', 'south'] as const).map((d) => `float s_${d} = 0.15*smoothstep(0.8*repose, repose, abs(${d}_H - H));`).join('\n')}
float dr = land - flux + creep*(east_r + west_r - 2.0*r) + creep*creep_along*(north_r + south_r - 2.0*r);
float rn = r + min(taun, 2.0)*dr + s_east*(east_r - r) + s_west*(west_r - r) + s_north*(north_r - r) + s_south*(south_r - r);
rn *= 1.0 - 0.004*(1.0 - smoothstep(0.0, 0.5, taun));
// turbulence in the wind seeds new ripples (a frozen white noise n, sampled drifting, as a noise that changes every
// step): without it the ripples drift into the lee and die, each windward slope gets clean sand, and they fade out
rn += ripple_seed*(sample_n(0.618*clock, 0.382*clock) - 0.5)*smoothstep(0.0, 0.3, taun);
`}// --- the view: a low sun downwind (east)
float zx = 0.5*(dune_relief*(east_H - west_H) + relief*(east_r - west_r));
float zy = 0.5*(dune_relief*(north_H - south_H) + relief*(north_r - south_r));
shade = max(0.0, (-zx*cos(sun) + sin(sun))/sqrt(zx*zx + zy*zy + 1.0))/sin(sun)*0.6;
H = Hn;
q = qn;
tau = taun;
r = rn;
clock = clock + 1.0;`;
}

export const SAND_DUNES: RuleDef = {
  ...SAND_RIPPLES,
  name: 'Sand dunes with ripples',
  description:
    'Dunes with wind ripples on them: the wind pushes harder up windward slopes, drops behind brinks (the lee), and ' +
    'steep sand avalanches, so flat sand grows into dunes with slip faces, creeping downwind (east); Sand ripples\' ' +
    'ripples ride on top, strongest up the windward slopes and gone on the slip faces.',
  reagents: ['shade', 'H', 'r', 'q', 'tau', 'g', 'n', 'clock'],
  params: [
    // (a higher sun than the ripples': at 0.35 the windward slopes went black)
    ...SAND_RIPPLES.params.map((p) => (p.name === 'sun' ? { ...p, value: 0.5 } : p)),
    { name: 'dune_flux', value: 0.012, min: 0, max: 0.05 },
    { name: 'windward', value: 4, min: 0, max: 10 },
    { name: 'saturation', value: 8, min: 1, max: 30 },
    { name: 'shadow', value: 4, min: 2, max: 10 },
    { name: 'repose', value: 0.65, min: 0.2, max: 1.5 },
    { name: 'dune_relief', value: 0.5, min: 0, max: 2 },
    { name: 'ripple_seed', value: 0.2, min: 0, max: 0.5 },
  ],
  paramHints: {
    ...SAND_RIPPLES.paramHints,
    flux: 'Sand each cell launches into ripples per step, in a wind of 1 (how fast the ripples go)',
    dune_flux: 'Sand the wind carries as dunes per step at a push of 1 (how fast the dunes grow and move)',
    windward: 'How much more the wind pushes up a windward slope (more: dunes grow faster and taller)',
    saturation: 'Cells the flux takes to catch up with the wind (sets the dunes\' size: they come out a few tens of times this apart)',
    shadow: 'The lee behind a brink reaches down a line 1 in this (cells across per cell down)',
    repose: 'The steepest the sand stands (height per cell) before it slides',
    ripple_seed: 'Turbulence in the wind that starts new ripples (0: they drift into the lees and die out)',
    dune_relief: 'How steep the dunes look in the light (the view only)',
  },
  paintable: ['dune_flux', 'flux'],
  doze: { height: 'H', also: 'r' },
  formula: dunesFormula(),
  rest: [0.6, 0, 0, 0.05, 1, 0.5, 0.5, 0],
  seed: [null, 0, 0, null, null, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    // sand about 5 deep (what there is sets how big the dunes can grow), a little uneven
    { chem: 'H', op: 'overwrite', fill: { type: 'gradient_noise', low: 4.25, high: 5.75, size: 96, octaves: 2 }, shape: { type: 'everywhere' } },
    { chem: 'r', op: 'overwrite', fill: { type: 'white_noise', low: -0.5, high: 0.5 }, shape: { type: 'everywhere' } },
    { chem: 'q', op: 'overwrite', fill: { type: 'constant', value: 0.05 }, shape: { type: 'everywhere' } },
    { chem: 'tau', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    { chem: 'g', op: 'overwrite', fill: { type: 'gradient_noise', low: 0, high: 1, size: 48, octaves: 1, sizeParam: 'gust_size', sizeYParam: 'gust_size_y' }, shape: { type: 'everywhere' } },
    { chem: 'n', op: 'overwrite', fill: { type: 'white_noise', low: 0, high: 1 }, shape: { type: 'everywhere' } },
  ],
  view: { ...SAND_VIEW(8), stepsPerFrame: 8 },
};

/**
 * Sand dunes with ripples at an earlier stage that Dan liked the look of: here the ripples carry sand themselves
 * (launched in proportion to the wind, settling into the dunes fastest in the lee), which drains the windward slopes
 * into the lee and lets the hollows keep deepening past the floor, so the relief goes on growing (about 25 a 20k steps)
 * and the light turns to bold sunlit and shadowed swathes with sharp brinks between.
 */
export const SAND_DUNES_DEEPER: RuleDef = {
  ...SAND_DUNES,
  name: 'Sand dunes (ever deeper)',
  description:
    'An earlier Sand dunes with ripples, kept for its look: the ripples carry sand from the windward slopes into the ' +
    'lee, so the dunes keep deepening and the light becomes bold sunlit and shadowed swathes with sharp brinks.',
  params: SAND_DUNES.params,
  formula: dunesFormula(true),
};

/**
 * Sand under a turning wind: Sand ripples' and Sand dunes' models with the wind's direction set cell by cell from a
 * frozen low-frequency noise wd (sampled drifting, so the wind slowly veers as weather goes by): every gather, creep
 * and lee looks along the local wind (wx, wy) rather than due east, so ripples and dunes bend round with it.
 * `speed` adds a second slow noise ws for the wind's strength: dune transport rises steeply with it (as speed⁴) while
 * the ripples only need a breeze, so calm patches stay flat, out of the dunes' way, and take ripples again.
 */
function windSaltation(h: string, rate?: string, base = '') {
  return Array.from({ length: 10 }, (_, n) => {
    const k = n + 2, at = `${-k}.0*wx, ${-k}.0*wy`;
    return `hp = clamp(hop*(1.0 + gust*(sample_g(${-k}.0*wx - gust_speed*clock, ${-k}.0*wy) - 0.5)) + hop_rise*(sample_${h}(${at})${base}), 2.5, 10.5);
land += ${rate ? `sample_${rate}(${at})*` : ''}flux*max(0.0, 1.0 - abs(hp - ${k}.0));`;
  }).join('\n');
}

const WIND_HEAD = `// the local wind: its direction from the slow noise wd (drifting by), wind_turn either way of east
float wa = wind_swing*sin(6.2832*clock/wind_period) + wind_turn*(2.0*sample_wd(-wind_drift*clock, 0.0) - 1.0);
float wx = cos(wa);
float wy = sin(wa);
float land = 0.0;
float hp = 0.0;
`;
// creep along the wind, by samples a cell either way, and across it (along the crests) by samples two cells either
// way (a quarter the rate): sampling between cells blurs across the crests too, and a cell away that blur at
// long-crest rates flattened the ripples wherever the wind turned
const windCreep = (r: string) => `creep*(sample_${r}(wx, wy) + sample_${r}(-wx, -wy) - 2.0*${r}) + 0.25*creep*creep_along*(sample_${r}(-2.0*wy, 2.0*wx) + sample_${r}(2.0*wy, -2.0*wx) - 2.0*${r})`;
const SAND_SHADE = (dunes: boolean) => `// the view: a low sun to the east
float zx = 0.5*(${dunes ? 'dune_relief*(east_H - west_H) + ' : ''}relief*(east_${dunes ? 'r' : 'h'} - west_${dunes ? 'r' : 'h'}));
float zy = 0.5*(${dunes ? 'dune_relief*(north_H - south_H) + ' : ''}relief*(north_${dunes ? 'r' : 'h'} - south_${dunes ? 'r' : 'h'}));
shade = max(0.0, (-zx*cos(sun) + sin(sun))/sqrt(zx*zx + zy*zy + 1.0))/sin(sun)*0.6;
`;

function windRipplesFormula() {
  // (gathering along a wind that turns from cell to cell doesn't keep the sand exactly: where the wind lines close up
  // it piles up, slowly, and higher sand hops further, so the hops would grow till the ripples died. So the hop goes by
  // the height above hm, the local mean (over ~10 cells, following h over ~500 steps), not by the height itself)
  return `${WIND_HEAD}${windSaltation('h', undefined, ' - hm')}
// (and the drift that's left, about 6e-4 a step, is held off by easing the local mean back to 0: an even shift, unseen)
float hn = h - flux + land + ${windCreep('h')} - 0.001*hm;
float hmn = hm + 0.002*(h - hm) + 0.2*(east_hm + west_hm + north_hm + south_hm - 4.0*hm);
${SAND_SHADE(false)}h = hn;
hm = hmn;
clock = clock + 1.0;`;
}

function windDunesFormula(deeper: boolean, speed: boolean, fade = false) {
  const shadow = Array.from({ length: 12 }, (_, n) => `top = max(top, sample_H(${-2 * (n + 1)}.0*wx, ${-2 * (n + 1)}.0*wy) - ${2 * (n + 1)}.0/shadow);`).join('\n');
  const aval = (nb: string) => `${nb} - H - clamp(${nb} - H, -repose, repose)`;
  return `${WIND_HEAD}${speed ? `// the wind's strength, from the slow noise ws (drifting by with the weather)
float ws_here = 1.0 + wind_vary*(2.0*sample_ws(-wind_drift*clock, 0.0) - 1.0);
` : 'float ws_here = 1.0;\n'}// --- dunes: the push from the slope a little upwind, none in the lee
float slope_up = (H - sample_H(-4.0*wx, -4.0*wy))/4.0;
float top = -1e9;
${shadow}
float shape = max(0.0, 1.0 + 1.5*tanh(windward*slope_up/1.5))*(1.0 - smoothstep(0.0, 0.6, top - H));
// (dune transport goes as speed⁴, the ripples' launch just needs a breeze)
float taun = shape*${speed ? 'smoothstep(0.15, 0.55, ws_here)' : '1.0'};
${fade ? `// (fading dunes: the local level Hb, a ring of samples fade_reach out, and whether this sand stands in a dune; on the
// flats the ripples keep at least flat_ripples of a wind, so they cover the flats rather than settling into them)
float Hb = 0.0;
${Array.from({ length: 8 }, (_, k) => `Hb += sample_H(${Math.cos((k * Math.PI) / 4).toFixed(4)}*fade_reach, ${Math.sin((k * Math.PI) / 4).toFixed(4)}*fade_reach);`).join('\n')}
Hb = 0.125*Hb;
float standing = smoothstep(0.5*fade_relief, fade_relief, abs(H - Hb));
taun = max(taun, flat_ripples*(1.0 - standing));
` : ''}
float qup = sample_q(-wx, -wy);
float qn = qup + (dune_flux*shape*ws_here*ws_here*ws_here*ws_here - qup)/saturation;
qn = min(qn, qup + max(H, 0.0));
float slide = 0.24*(${['east_H', 'west_H', 'north_H', 'south_H'].map(aval).join(' + ')});
// (in a calm the sand slumps: the dunes the calm passes over smooth out into a flat, which takes ripples)
float slump = 0.01${speed ? ' + calm_slump*(1.0 - smoothstep(0.35, 0.7, ws_here))' : ''};
float Hn = H - (q - qup) + slide + slump*(east_H + west_H + north_H + south_H - 4.0*H);
${deeper ? `// --- ripples on top, carrying sand from the windward slopes to settle in the lees (and so: ever deeper)
${windSaltation('r', 'tau')}
// (0.08 face by face, not ever deeper's 0.15: on top of the creep, long crests' especially, 0.15 went unstable)
${(['east', 'west', 'north', 'south'] as const).map((d) => `float s_${d} = 0.08*smoothstep(0.5*repose, repose, abs(${d}_H - H));`).join('\n')}
float rn = r - flux*tau + land + ${windCreep('r')} + s_east*(east_r - r) + s_west*(west_r - r) + s_north*(north_r - r) + s_south*(south_r - r);
float settle = (0.002 + 0.05*(1.0 - smoothstep(0.0, 0.5, tau)))*rn;
rn -= settle;
Hn += settle;
` : `// --- ripples on top (a relief, moving no sand), run at the wind's strength, fading in the lees, seeded by turbulence
${windSaltation('r')}
${(['east', 'west', 'north', 'south'] as const).map((d) => `float s_${d} = 0.15*smoothstep(0.8*repose, repose, abs(${d}_H - H));`).join('\n')}
float dr = land - flux + ${windCreep('r')};
float rn = r + min(taun, 2.0)*dr + s_east*(east_r - r) + s_west*(west_r - r) + s_north*(north_r - r) + s_south*(south_r - r);
rn *= 1.0 - 0.004*(1.0 - smoothstep(0.0, 0.5, taun));
rn += ripple_seed*(sample_n(0.618*clock, 0.382*clock) - 0.5)*smoothstep(0.0, 0.3, taun);
`}${fade ? `// --- dunes that fade: the sand's age, carried with it (mixed by mass as the dune flux moves it), counts up while
// it stands in relief above or below the local level Hb (a ring of samples fade_reach out); past its lifetime (dune_life,
// varied smoothly from place to place) the sand is levelled toward Hb, so the dune melts into a flat; once flat its age
// winds back down, so dunes can grow there again
float stay = max(H - q, 0.0);
float came = max(qup, 0.0);
float age_n = (age*stay + sample_age(-wx, -wy)*came)/max(stay + came, 1e-4);
float life = dune_life*(0.5 + g);
float old = smoothstep(life, 1.25*life, age_n);
// (and in a calm, whatever its age: the dunes the calm passes over melt, and ripples take the flat)
float calm = 1.0 - smoothstep(calm_wind - 0.2, calm_wind + 0.2, ws_here);
// (a blend from the new height, slides and all, so it can't stack on the slide's push: added to it, steep old sand
// overshot cell to cell and blew up)
Hn = mix(Hn, Hb, min(fade_rate*old + calm_level*calm, 1.0));
age_n += standing - (1.0 - standing)*0.001*age_n;
age = age_n;
` : ''}${SAND_SHADE(true)}H = Hn;
q = qn;
tau = taun;
r = rn;
clock = clock + 1.0;`;
}

const WIND_PARAMS: ParamSpec[] = [
  { name: 'wind_turn', value: 0.6, min: 0, max: 1.5 },
  { name: 'wind_drift', value: 0.01, min: 0, max: 0.2 },
  { name: 'wind_swing', value: 0, min: 0, max: 3.1416 },
  { name: 'wind_period', value: 30000, min: 2000, max: 200000 },
];
const WIND_HINTS: Record<string, string> = {
  wind_turn: 'How far the wind veers either way of east, from place to place (radians)',
  wind_swing: 'How far the whole wind swings round, either way of east, over a long cycle (radians: 1.57 swings it to north and south; 0, it stays about east)',
  wind_period: 'Steps the wind takes to swing round and back (wind_swing)',
  wind_drift: 'Cells per step the wind\'s pattern drifts by, so the wind at any spot slowly veers',
  wind_vary: 'How much the wind\'s strength varies from place to place: in the calms the dunes stall and ripples take over',
};
const windFill = (chem: string): Overlay => ({ chem, op: 'overwrite', fill: { type: 'gradient_noise', low: 0, high: 1, size: 320, octaves: 1 }, shape: { type: 'everywhere' } });
// long crests: much more creep along the crests, gentler and broader gusts
const longCrests = (params: ParamSpec[]) => params.map((p) => (p.name === 'creep_along' ? { ...p, value: 2.5, max: 4 } : p.name === 'gust' ? { ...p, value: 0.15 } : p.name === 'gust_size' || p.name === 'gust_size_y' ? { ...p, value: 160 } : p));
const broadGusts = (initial: Overlay[]) => initial.map((o) => (o.chem === 'g' ? { ...o, fill: { type: 'gradient_noise', low: 0, high: 1, size: 160, octaves: 1, sizeParam: 'gust_size', sizeYParam: 'gust_size_y' } } as Overlay : o));

export const SAND_RIPPLES_WIND: RuleDef = {
  ...SAND_RIPPLES,
  name: 'Sand ripples (turning wind)',
  description: 'Sand ripples under a wind that veers from place to place (and slowly over time), so the ripples bend round with it.',
  reagents: ['shade', 'h', 'hm', 'g', 'wd', 'clock'],
  params: [...SAND_RIPPLES.params, ...WIND_PARAMS],
  paramHints: { ...SAND_RIPPLES.paramHints, ...WIND_HINTS },
  formula: windRipplesFormula(),
  rest: [0.6, 0, 0, 0.5, 0.5, 0],
  seed: [null, 0, 0, null, null, null],
  seedNoise: [0, 0, 0, 0, 0, 0],
  initial: [...SAND_RIPPLES.initial!, windFill('wd')],
  view: SAND_VIEW(6),
};

export const SAND_RIPPLES_LONG: RuleDef = {
  ...SAND_RIPPLES_WIND,
  name: 'Sand ripples (long crests)',
  description: 'Sand ripples under a turning wind, with long crests running across it: strong creep along the crests and gentle, broad gusts, so they fork far less.',
  // (hop 8.5: Dan's pick)
  params: longCrests(SAND_RIPPLES_WIND.params).map((p) => (p.name === 'hop' ? { ...p, value: 8.5 } : p)),
  initial: broadGusts(SAND_RIPPLES_WIND.initial!),
};

const DUNE_WIND_REAGENTS = ['shade', 'H', 'r', 'q', 'tau', 'g', 'n', 'wd', 'ws', 'clock'];
export const SAND_DUNES_WIND: RuleDef = {
  ...SAND_DUNES,
  name: 'Sand dunes with ripples (turning wind)',
  description: 'Sand dunes with ripples under a wind that veers from place to place (and slowly over time): the dunes and their ripples bend round with it.',
  reagents: DUNE_WIND_REAGENTS,
  params: [...SAND_DUNES.params, ...WIND_PARAMS],
  paramHints: { ...SAND_DUNES.paramHints, ...WIND_HINTS },
  formula: windDunesFormula(false, false),
  rest: [0.6, 0, 0, 0.05, 1, 0.5, 0.5, 0.5, 0.5, 0],
  seed: [null, 0, 0, null, null, null, null, null, null, null],
  seedNoise: Array(10).fill(0),
  initial: [...SAND_DUNES.initial!, windFill('wd'), windFill('ws')],
  view: { ...SAND_VIEW(10), stepsPerFrame: 8 },
};

export const SAND_DUNES_GUSTY: RuleDef = {
  ...SAND_DUNES_WIND,
  name: 'Sand dunes (ever deeper, gusty)',
  description:
    'Sand dunes (ever deeper) under a wind that veers and varies in strength from place to place: the dunes deepen ' +
    'where it blows hard; the calms drift by with the weather, and the dunes under them slump into flats that take ripples, till the wind comes back.',
  params: [...SAND_DUNES_WIND.params, { name: 'wind_vary', value: 0.75, min: 0, max: 0.9 }, { name: 'calm_slump', value: 0.05, min: 0, max: 0.05 }],
  paramHints: { ...SAND_DUNES_WIND.paramHints, calm_slump: 'How fast the dunes smooth out where the wind drops (the calms drift by with the weather; 0.05 is the most that stays stable alongside the avalanches)' },
  // (a finer pattern for the wind's strength than its direction: room for several calms)
  initial: SAND_DUNES_WIND.initial!.map((o) => (o.chem === 'ws' ? { ...o, fill: { type: 'gradient_noise', low: 0, high: 1, size: 160, octaves: 1 } } as Overlay : o)),
  formula: windDunesFormula(true, true),
};

export const SAND_DUNES_GUSTY_LONG: RuleDef = {
  ...SAND_DUNES_GUSTY,
  name: 'Sand dunes (ever deeper, gusty, long ripples)',
  description: 'Sand dunes (ever deeper, gusty) with long-crested ripples: strong creep along the crests and gentle, broad gusts.',
  params: longCrests(SAND_DUNES_GUSTY.params),
  initial: broadGusts(SAND_DUNES_GUSTY.initial!),
};

/**
 * Gusty, long ripples with dunes that come and go: each dune's sand carries an age (see windDunesFormula's fade), and
 * past its lifetime the dune is levelled into a flat, which takes ripples until dunes grow there again.
 */
/**
 * The fading dunes' view: the custom palette in sand colours, every reagent that shows the sand mixed in (age, the
 * clock and the wind's noises off): the sun's shading in tan, the dunes' height warming their bodies to ochre (its
 * range following the field, as they grow and melt), the ripples in pale cream, the saltation q lighting the windward
 * slopes and crests, a faint dusty rose where the gusts blow (g), and a soft blue sky light everywhere (the clock,
 * its range set far below it), so the shadowed sides are bluish and never black.
 */
const SAND_FADING_VIEW: RuleDef['view'] = (() => {
  const off = { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] as [number, number, number] };
  const ch = (color: [number, number, number], power = 1, auto = false) => ({ on: true, low: 0, high: 1, power, color, ...(auto ? { auto } : {}) });
  // DUNE_WIND_REAGENTS and age: shade H r q tau g n wd ws clock age
  return {
    reagent: 'shade', low: 0, high: 1, palette: 7, stepsPerFrame: 8,
    custom: [ch([0.56, 0.44, 0.3]), ch([0.22, 0.15, 0.08], 1, true), ch([0.13, 0.11, 0.09], 1, true), ch([0.1, 0.07, 0.04], 1.5, true),
      off, ch([0.05, 0.04, 0.05], 1.5), off, off, off,
      // (the clock, its range far below it so it's always full: a soft blue sky light, so the shadowed sides are bluish, never black)
      { on: true, low: -2e9, high: -1.9e9, power: 1, color: [0.14, 0.17, 0.27] }, off],
    customContrast: 1.05, customSaturation: 1, customGamma: 1,
  };
})();

export const SAND_DUNES_FADING: RuleDef = {
  ...SAND_DUNES_GUSTY_LONG,
  name: 'Sand dunes (fading, gusty, long ripples)',
  description: 'Sand dunes (ever deeper, gusty, long ripples) whose dunes come and go: a dune grows and travels for a while, '
    + 'then melts into a flat, so there are always wide flats for the ripples, till dunes grow there again.',
  reagents: [...DUNE_WIND_REAGENTS, 'age'],
  params: [...SAND_DUNES_GUSTY_LONG.params,
    { name: 'dune_life', value: 3000, min: 1000, max: 60000 },
    { name: 'fade_rate', value: 0.01, min: 0, max: 0.02 },
    { name: 'fade_reach', value: 48, min: 8, max: 128 },
    { name: 'fade_relief', value: 3, min: 0.1, max: 10 },
    { name: 'calm_level', value: 0.02, min: 0, max: 0.05 },
    { name: 'calm_wind', value: 1, min: 0, max: 1.5 },
    { name: 'flat_ripples', value: 0, min: 0, max: 1 },
  ],
  paramHints: {
    ...SAND_DUNES_GUSTY_LONG.paramHints,
    dune_life: 'Steps a dune\'s sand stands in relief before it starts to melt (half to one and a half times this, from place to place)',
    fade_rate: 'How fast an old dune melts into a flat, per step',
    fade_reach: 'How far round (cells) the local level is taken that an old dune melts down (or up) to',
    fade_relief: 'Height above or below the local level that counts as standing in a dune (ageing); flatter sand grows young again',
    calm_level: 'How fast dunes melt into flats where the wind drops, whatever their age (the calms drift by with the weather)',
    calm_wind: 'The wind\'s strength (1 on average) below which the dunes melt: higher, wider calms and more flats',
    flat_ripples: 'The least wind the ripples feel on flat sand (0: only what the dunes\' wind gives them, so they settle into the flats)',
  },
  rest: [...SAND_DUNES_GUSTY_LONG.rest, 0],
  seed: [...SAND_DUNES_GUSTY_LONG.seed, 0],
  seedNoise: [...SAND_DUNES_GUSTY_LONG.seedNoise, 0],
  view: SAND_FADING_VIEW,
  formula: windDunesFormula(true, true, true),
};

/** Fading dunes at Dan's balance: short-lived dunes that melt fast, and ripples kept up on the flats. */
export const SAND_DUNES_FADING_2: RuleDef = {
  ...SAND_DUNES_FADING,
  name: 'Sand dunes (fading 2, gusty, long ripples)',
  description: 'Sand dunes (fading) at a balance Dan found: dunes that melt soon and fast (dune_life 80, fade_rate 0.8), thick dunes '
    + 'with crisp erosion between flatter ground, the ripples kept going on the flats (flat_ripples), and a wind that veers more and slowly swings round (wind_swing), so the dunes lie different ways over time.',
  params: SAND_DUNES_FADING.params.map((p) => (p.name === 'dune_life' ? { ...p, value: 80, min: 10 }
    : p.name === 'fade_rate' ? { ...p, value: 0.8, max: 1 } : p.name === 'flat_ripples' ? { ...p, value: 0.6 }
      // (the wind veering more from place to place, and swinging round over the long run)
      : p.name === 'wind_turn' ? { ...p, value: 0.9 } : p.name === 'wind_swing' ? { ...p, value: 1.2 } : p)),
};

// --- Complex Ginzburg–Landau

/** The 9-point Laplacian of a reagent written out, for a rule whose FFT is busy (cell_dx: dx at the feature size). */
const cglLap = (X: string) => `(4.0*(north_${X} + south_${X} + east_${X} + west_${X}) + north_east_${X} + north_west_${X} + south_east_${X} + south_west_${X} - 20.0*${X})/(6.0*cell_dx*cell_dx)`;
/** The phase as 0–1 round the wheel and the size, for the view. */
const CGL_SHOW = `delta_phase = (atan2(im, re)/6.2831853 + 0.5 - phase)/timestep;
delta_amp = (sqrt(re*re + im*im) - amp)/timestep;`;
const CGL_HINTS: Record<string, string> = {
  timestep: 'Time per step: stepped directly, so keep it under about 0.3/(1 + b²) or the finest ripples blow up',
  dx: 'Cell size: smaller makes every feature more cells across (and needs a smaller timestep)',
  b: 'Dispersion: how much spreading also turns the phase (0: plain diffusion). With c it decides the state: 1 + b·c below 0 and plane waves break up (Benjamin–Feir)',
  c: 'Nonlinear frequency: how much faster a weaker oscillation turns (0: all turn alike). Sets how tightly spirals wind',
};

/**
 * The complex Ginzburg–Landau equation, A_t = A + (1 + ib)∇²A − (1 + ic)|A|²A, A = re + i·im: every cell an
 * oscillator that grows to size 1, its frequency shifted by c with its size, coupled to its neighbours by complex
 * diffusion. Stepped directly (Euler), as Ready does.
 */
function cgl(o: { name: string; description: string; b: number; c: number; initial: Overlay[]; timestep?: number; stepsPerFrame?: number }): RuleDef {
  return {
    name: o.name,
    description: o.description,
    reagents: ['re', 'im', 'phase', 'amp'],
    params: [
      { name: 'timestep', value: o.timestep ?? 0.05, min: 0.001, max: 0.3 },
      { name: 'dx', value: 1, min: 0.25, max: 4 },
      { name: 'b', value: o.b, min: -4, max: 4 },
      { name: 'c', value: o.c, min: -4, max: 4 },
    ],
    paramHints: CGL_HINTS,
    paintable: ['b', 'c'],
    explore: ['b', 'c'],
    formula: `float lr = laplacian_re;
float li = laplacian_im;
float A2 = re*re + im*im;
delta_re = re + lr - b*li - A2*(re - c*im);
delta_im = im + li + b*lr - A2*(im + c*re);
${CGL_SHOW}`,
    size: { width: 256, height: 256 },
    rest: [0, 0, 0.5, 0],
    seed: [1, 0, null, null],
    seedNoise: [0.5, 0.5, 0, 0],
    initial: o.initial,
    // the phase round a cyclic map: a vortex is where every colour meets; in the custom palette ↻, round its turn 0 to 1
    // (else its wrap made hard outlined edges, Dan: phase turbulence)
    view: { reagent: 'phase', low: 0, high: 1, palette: 145, stepsPerFrame: o.stepsPerFrame ?? 20, customCyclic: { phase: [0, 1] } },
  };
}
/** A faint noise in re and im everywhere: the oscillators start at random phases, and defects form where they disagree. */
const cglNoise = (amp: number): Overlay[] => (['re', 'im'] as const).map((chem) => ({ chem, op: 'overwrite', fill: { type: 'white_noise', low: -amp, high: amp }, shape: { type: 'everywhere' } }));
/** All in step (A = 1), faintly roughened: a plane state with no defects, to see whether it holds. */
const cglUniform = (amp: number): Overlay[] => [
  { chem: 're', op: 'overwrite', fill: { type: 'smooth_noise', low: 1 - amp, high: 1 + amp, size: 24 }, shape: { type: 'everywhere' } },
  { chem: 'im', op: 'overwrite', fill: { type: 'smooth_noise', low: -amp, high: amp, size: 24 }, shape: { type: 'everywhere' } },
];

export const CGL_SPIRALS = cgl({
  name: 'Complex Ginzburg–Landau: spirals',
  description: 'Every cell an oscillator, all started at random phases. Where neighbours disagree the phase winds round a point (a defect, '
    + 'where the size drops to 0: every colour meets there), and each defect becomes a spiral, sending out waves. The spirals grow until '
    + 'they meet along shock lines and settle into a patchwork. b = 0, c = 1: 1 + b·c well above 0, so the waves are stable. '
    + 'Seed paints a disc in step; try c = 0 (no spirals: defects just pair off and vanish) or higher c (tighter spirals).',
  b: 0, c: 1, initial: cglNoise(0.02),
});
export const CGL_DEFECT_TURBULENCE = cgl({
  name: 'Complex Ginzburg–Landau: defect turbulence',
  description: 'Past the Benjamin–Feir line (1 + b·c < 0, here b = 2, c = −1.2): a plane wave is unstable, spirals break up as they '
    + 'form, and defects are born in pairs and die in pairs for ever, a never-settling sea of them. Raise c toward −0.5 to calm it '
    + '(through phase turbulence), or paint calmer b, c in a patch with the Params tool.',
  b: 2, c: -1.2, initial: cglNoise(0.02), timestep: 0.04,
});
export const CGL_PHASE_TURBULENCE = cgl({
  name: 'Complex Ginzburg–Landau: phase turbulence',
  description: 'Just past the Benjamin–Feir line (b = 2, c = −0.7: 1 + b·c = −0.4), started all in step: the phase wrinkles and '
    + 'churns for ever but never winds round a point, so no defects form and the size stays near 1 (a turbulence of the phase alone). '
    + 'Lower c past about −0.85 and defects break in. View amp to see how little the size moves.',
  b: 2, c: -0.7, initial: cglUniform(0.25), timestep: 0.04,
});
export const CGL_FROZEN = cgl({
  name: 'Complex Ginzburg–Landau: frozen spirals',
  description: 'Spirals that wind so tightly (b = 0, c = 1.8) that their waves barely reach their neighbours: once they have met, '
    + 'the defects stop moving and the patchwork freezes into a "vortex glass", each cell of it a spiral turning in place.',
  b: 0, c: 1.8, initial: cglNoise(0.02),
});

/**
 * Between the Schrödinger (Gross–Pitaevskii) equation and Ginzburg–Landau: iA_t = −½∇²A + g(|A|² − 1)A, a superfluid whose
 * vortices last and drift round each other, plus loss·(A + ∇²A − |A|²A), the growth, smoothing and saturation that make
 * it CGL (with b = 1/(2·loss), c = g/loss). The free step exact (FFT), the rest directly.
 */
export const CGL_FROM_SCHRODINGER: RuleDef = {
  name: 'Schrödinger to Ginzburg–Landau',
  description: 'One slider, loss, from a superfluid to an oscillating medium. At loss 0 this is the Gross–Pitaevskii equation (as '
    + 'Schrödinger\'s Smoke, with sound): its vortices (where every colour meets) never fade, and drift round and past each other, '
    + 'pairs gliding. Turn loss up and the field gains growth, smoothing and saturation: the vortices become spirals sending out '
    + 'waves, and opposite ones that meet annihilate. At loss 1 it is Ginzburg–Landau with b = 0.5, c = g.',
  reagents: ['re', 'im', 'phase', 'amp'],
  laplacian: 'spectral',
  params: [
    { name: 'timestep', value: 0.05, min: 0.001, max: 0.2 },
    { name: 'dx', value: 0.5, min: 0.25, max: 2 },
    { name: 'loss', value: 0, min: 0, max: 1 },
    { name: 'g', value: 1, min: 0, max: 4 },
  ],
  paramHints: {
    timestep: 'Time per step: the free step is exact, the loss is stepped directly (keep loss·timestep under about 0.1·dx²)',
    dx: 'Cell size: smaller makes every vortex core more cells across',
    loss: 'From 0, a superfluid (vortices drift for ever), to 1, Ginzburg–Landau (vortices become spirals): growth, smoothing and saturation',
    g: 'Interaction: how strongly the size is held at 1 (vortex cores narrower, sound faster); in CGL terms c = g/loss',
  },
  paintable: ['loss'],
  explore: ['loss', 'g'],
  formula: `// the free step, e^{i∇²dt/2}, exact
float P = wave_cos_re + wave_sin_im;
float Q = wave_cos_im - wave_sin_re;
// the loss: growth, smoothing and saturation, loss·(A + ∇²A − |A|²A)
float A2 = re*re + im*im;
P += timestep*loss*(re + ${cglLap('re')} - A2*re);
Q += timestep*loss*(im + ${cglLap('im')} - A2*im);
// the interaction, a turn by −g(|A|² − 1)·dt
float ph = -g*(P*P + Q*Q - 1.0)*timestep;
float P2 = P*cos(ph) - Q*sin(ph);
float Q2 = P*sin(ph) + Q*cos(ph);
delta_re = (P2 - re)/timestep;
delta_im = (Q2 - im)/timestep;
${CGL_SHOW}`,
  size: { width: 256, height: 256 },
  rest: [1, 0, 0.5, 1],
  seed: [1, 0, null, null],
  seedNoise: [0, 0, 0, 0],
  initial: (['cos', 'sin'] as const).map((part, k): Overlay => ({
    chem: k ? 'im' : 're', op: 'overwrite', shape: { type: 'everywhere' },
    // two pairs gliding toward each other, and a few lone vortices of each sign
    fill: { type: 'vortices', amp: 1, core: 3, part, list: [[0.2, 0.42, 1], [0.2, 0.58, -1], [0.8, 0.45, -1], [0.8, 0.55, 1], [0.5, 0.2, 1], [0.35, 0.8, -1], [0.65, 0.82, 1], [0.5, 0.65, -1]] },
  })),
  view: { reagent: 'phase', low: 0, high: 1, palette: 145, stepsPerFrame: 20, customCyclic: { phase: [0, 1] } },
};

// --- Gap junction (wave signals for contraptions)

/** A layout overlay: `chem` (a reagent or paintable) set to `value` in a disc (cells, on a 512 grid), or everywhere. */
const gjSet = (chem: string, value: number, c?: [number, number, number], rect?: [number, number, number, number]): Overlay => ({
  chem, op: 'overwrite', fill: { type: 'constant', value },
  shape: rect ? { type: 'rectangle', x0: rect[0] / 512, y0: rect[1] / 512, x1: rect[2] / 512, y1: rect[3] / 512 }
    : c ? { type: 'circle', cx: c[0] / 512, cy: c[1] / 512, r: c[2] / 512 } : { type: 'everywhere' },
});

/**
 * Gap junction: a wave source outside a ring wall (a Gray-Scott worm, which soaks up the wave u, v) with a door in it,
 * opened by a pulse that runs round the wall. The pulse (e, r: FitzHugh–Nagumo) lives only on a track along the ring;
 * where it crosses the door it kills the door's blob, the wave gets in, and the ring's ends grow back over the door
 * behind it. As lab/gap-pulse.ts, the pulse a little slower so the track stays smooth (D_e 0.2, ce 0.5): open ~440 of
 * every ~2700 steps, the wave energy inside ~10⁴ × higher while open.
 */
export const GAP_JUNCTION: RuleDef = {
  name: 'Gap junction (a wave door opened by a pulse)',
  description: 'A wave source (left) sends ripples at a ring wall, a Gray-Scott worm that soaks them up. A door in the wall is '
    + 'a blob of the worm\'s b; a pulse runs round the wall (red), and as it passes the door it kills the blob: the door opens, '
    + 'the ripples pour in, and the ring\'s ends grow back over the door behind the pulse, shutting it. Paint e on the track to '
    + 'start more pulses, b or k to make walls and doors, emit for more sources.',
  reagents: ['a', 'b', 'u', 'v', 'e', 'r', 'clock'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.2 },
    { name: 'D_a', value: 0.3, min: 0, max: 0.37 },
    { name: 'D_b', value: 0.15, min: 0, max: 0.37 },
    { name: 'F', value: 0.06, min: 0, max: 0.1 },
    { name: 'k', value: 0.075, min: 0.03, max: 0.075 },
    { name: 'D', value: 1, min: 0.05, max: 1.2 },
    { name: 'c2', value: 0.3, min: 0, max: 0.45 },
    { name: 'wall', value: 10, min: 0, max: 20 },
    { name: 'sponge', value: 0.002, min: 0, max: 1 },
    { name: 'emit', value: 0, min: 0, max: 2 },
    { name: 'omega', value: 0.1047, min: 0.01, max: 1 },
    { name: 'track', value: 0, min: 0, max: 1 },
    { name: 'doorm', value: 0, min: 0, max: 1 },
    { name: 'door_kill', value: 5, min: 0, max: 20 },
    { name: 'D_e', value: 0.2, min: 0, max: 0.3 },
    { name: 'ce', value: 0.5, min: 0, max: 0.7 },
    { name: 'ea', value: 0.05, min: 0, max: 0.5 },
    { name: 'eps', value: 0.0005, min: 0.0001, max: 0.01 },
    { name: 'gr', value: 2.5, min: 0, max: 4.5 },
  ],
  paramHints: {
    D: 'Scales both diffusion rates of a and b here',
    c2: 'The wave\'s speed squared: higher, faster and longer ripples',
    wall: 'How strongly b soaks up the wave: the worm is a wall',
    sponge: 'Damping of the wave here: high at the edges, so nothing wraps round, a little everywhere so old echoes die',
    emit: 'A wave source here: how hard it drives the wave',
    omega: 'The source\'s frequency: lower, a longer period and wider-spaced ripples (60 steps at 0.105)',
    track: 'Where the pulse can run: 1 along the wall',
    doorm: 'Where the pulse opens the wall: 1 in the door',
    door_kill: 'How hard the passing pulse kills the door\'s blob',
    D_e: 'How fast the pulse spreads along the track (with ce, keep D_e·5.3 + 1.3·ce under 2, or the track breaks into speckles)',
    ce: 'How fast the pulse\'s excitation is: lower, a slower, longer pulse (lower eps with it)',
    ea: 'The pulse\'s threshold: higher, harder to set off',
    eps: 'How fast the track recovers behind the pulse: lower, a longer pulse',
    gr: 'How far the recovery goes back: keeps the track excitable rather than oscillating',
  },
  paintable: ['k', 'sponge', 'emit', 'track', 'doorm'],
  formula: `delta_a = D * D_a * laplacian_a - a*b*b + F*(1.0 - a);
// (the pulse kills the door implicitly, so it can be strong)
delta_b = D * D_b * laplacian_b + a*b*b - (F + k)*b + (b/(1.0 + timestep*doorm*door_kill*max(e, 0.0)) - b)/timestep;
// the pulse round the wall: excitable e with slow recovery r, only on the track (anything off it fades)
delta_e = track*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r)) - (1.0 - track)*e;
delta_r = track*eps*(e - gr*r) - (1.0 - track)*r;
// the wave, damped where there's b (the walls) and the sponge, implicitly; u leaks back to 0 at the sponge's rate too, so
// the source's push can't drift the whole field off level
delta_v = ((v + timestep*(c2*laplacian_u + emit*sin(omega*clock)))/(1.0 + timestep*(sponge + wall*b)) - v)/timestep;
delta_u = (v + timestep*(c2*laplacian_u + emit*sin(omega*clock)))/(1.0 + timestep*(sponge + wall*b)) - sponge*u;
delta_clock = 1.0;`,
  rest: [1, 0, 0, 0, 0, 0, 0],
  seed: [0.5, 0.25, null, null, 1, null, null],
  seedNoise: [0, 0.25, 0, 0, 0, 0, 0],
  size: { width: 512, height: 512 },
  // on a 512 grid: ring centre (300, 256), radius 80, the door on its left at (220, 256), the source at (110, 256)
  initial: [
    gjSet('a', 1), gjSet('b', 0), gjSet('k', 0.075),
    // the edge sponges, stepped down inwards, then the faint damping everywhere
    gjSet('sponge', 0.3), gjSet('sponge', 0.1, undefined, [10, 10, 502, 502]), gjSet('sponge', 0.03, undefined, [20, 20, 492, 492]),
    gjSet('sponge', 0.002, undefined, [30, 30, 482, 482]),
    // the ring worm (a band 7 wide) and the door, a blob of b where the pulse can kill it
    gjSet('k', 0.057, [300, 256, 83]), gjSet('a', 0.4, [300, 256, 83]), gjSet('b', 0.3, [300, 256, 83]),
    gjSet('k', 0.075, [300, 256, 77]), gjSet('a', 1, [300, 256, 77]), gjSet('b', 0, [300, 256, 77]),
    gjSet('k', 0.05, [220, 256, 10]), gjSet('a', 0.4, [220, 256, 10]), gjSet('b', 0.3, [220, 256, 10]), gjSet('doorm', 1, [220, 256, 10]),
    // the track, wide enough to cover the door
    gjSet('track', 1, [300, 256, 91]), gjSet('track', 0, [300, 256, 69]),
    gjSet('emit', 0.3, [110, 256, 4]),
    // the pulse, on the ring's right, set off one way (anticlockwise on screen): the quarter of the ring behind it, below,
    // refractory
    gjSet('e', 1, undefined, [369, 248, 391, 264]), gjSet('r', 0.25, undefined, [300, 264, 392, 350]),
    gjSet('e', 0, [300, 256, 69]), gjSet('r', 0, [300, 256, 69]),
  ],
  view: (() => {
    const off = { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] as [number, number, number] };
    // a b u v e r clock: the walls pale, the wave's crests blue (u), the pulse red
    return {
      reagent: 'b', low: 0, high: 0.4, stepsPerFrame: 20,
      custom: [off, { on: true, low: 0, high: 0.3, power: 1, color: [0.8, 0.8, 0.75] as [number, number, number] },
        { on: true, low: 0, high: 0.4, power: 1, color: [0.2, 0.5, 1] as [number, number, number] },
        off, { on: true, low: 0, high: 1, power: 1, color: [1, 0.35, 0.15] as [number, number, number] }, off, off],
      // (no headroom: the wave's rest and the pulse's slightly negative tail stay black)
      customContrast: 1, customSaturation: 1, customGamma: 1, customHeadroom: 0,
    };
  })(),
};

/** Gap junction 2: the door 36 cells across instead of 20 (the track widened to match). The ripples are ~33 cells long
 *  (period 60 at speed √0.3), and a door narrower than that lets little through: inside got ~10% of the wave energy
 *  it gets with no ring, ~23% with this door (lab/gj-through.ts). Wider still (44) and the ring can't close over it. */
export const GAP_JUNCTION_2: RuleDef = {
  ...GAP_JUNCTION,
  name: 'Gap junction 2 (a wider door)',
  description: GAP_JUNCTION.description + ' The door here is wider, about a ripple\'s length across, so more of the wave gets through.',
  initial: GAP_JUNCTION.initial!.map((o) => {
    if (o.shape.type !== 'circle') return o;
    const [x, y, r] = [o.shape.cx * 512, o.shape.cy * 512, o.shape.r * 512].map(Math.round);
    if (x === 220 && y === 256 && r === 10) return { ...o, shape: { ...o.shape, r: 18 / 512 } };
    if (o.chem === 'track' && r === 91) return { ...o, shape: { ...o.shape, r: 99 / 512 } };
    if (o.chem === 'track' && r === 69) return { ...o, shape: { ...o.shape, r: 61 / 512 } };
    return o;
  }),
};

/** U cavity: Gap junction's walls, doors and pulse, laid out as Dan's U. A source in the upper section; a wall across
 *  the field below it with a door (door 1) into a cavity; the cavity's walls reflect the wave (pinned where there's b,
 *  -pin*b*u, instead of soaked up), so what gets in bounces round; a second door (door 2) in its right wall, round the
 *  corner, lets it out into the lower section, which wraps round the cavity like a U. One pulse runs clockwise round a
 *  track along the cavity's walls and opens door 1, then door 2 ~1100 steps later, every ~3800 (lab/u-cavity.ts). */
const ucWall = (r: [number, number, number, number]) => [gjSet('k', 0.057, undefined, r), gjSet('a', 0.4, undefined, r), gjSet('b', 0.3, undefined, r)];
const ucOpen = (r: [number, number, number, number]) => [gjSet('k', 0.075, undefined, r), gjSet('a', 1, undefined, r), gjSet('b', 0, undefined, r)];
const ucDoor = (x: number, y: number) => [gjSet('k', 0.05, [x, y, 18]), gjSet('a', 0.4, [x, y, 18]), gjSet('b', 0.3, [x, y, 18]), gjSet('doorm', 1, [x, y, 18])];
export const U_CAVITY: RuleDef = {
  ...GAP_JUNCTION,
  name: 'U cavity (waves in one door, out another)',
  description: 'A wave source (top) fills the upper section. A wall across the field keeps it there, but for a door into the '
    + 'cavity below; the cavity\'s walls reflect the ripples, so what gets in bounces round inside. A pulse runs round the '
    + 'cavity\'s walls (red): passing the top door it opens it and the ripples pour in, then round the corner it opens the '
    + 'door in the right-hand wall and they spill out into the lower section, the U round the cavity. The walls grow back '
    + 'over each door behind the pulse. Paint e on the track for more pulses, b or k for walls and doors, emit for sources.',
  params: [...GAP_JUNCTION.params.map((p) => (p.name === 'wall' ? { ...p, value: 0 } : p)),
    { name: 'pin', value: 2, min: 0, max: 20 }],
  paramHints: { ...GAP_JUNCTION.paramHints, pin: 'how hard the walls (b) hold the wave at 0: they reflect it (wall soaks it up instead)' },
  formula: GAP_JUNCTION.formula
    .replace('// the wave, damped where there\'s b (the walls) and the sponge, implicitly', '// the wave, pinned where there\'s b (the walls reflect it), damped there (wall) and by the sponge, implicitly')
    .replaceAll('(c2*laplacian_u + emit*sin(omega*clock))', '(c2*laplacian_u - pin*b*u + emit*sin(omega*clock))'),
  // on a 512 grid: the cavity's walls on the rectangle (140, 170)-(372, 340), 6 wide; the wall across at y 170;
  // door 1 at (256, 170), door 2 at (372, 300); the source at (256, 80)
  initial: [
    gjSet('a', 1), gjSet('b', 0), gjSet('k', 0.075),
    gjSet('sponge', 0.3), gjSet('sponge', 0.1, undefined, [10, 10, 502, 502]), gjSet('sponge', 0.03, undefined, [20, 20, 492, 492]),
    gjSet('sponge', 0.002, undefined, [30, 30, 482, 482]),
    ...ucWall([137, 167, 375, 343]), ...ucWall([30, 167, 482, 173]), ...ucOpen([143, 173, 369, 337]),
    // (inside the cavity the wave lasts longer, to bounce round)
    gjSet('sponge', 0.0005, undefined, [143, 173, 369, 337]),
    ...ucDoor(256, 170), ...ucDoor(372, 300),
    gjSet('track', 1, undefined, [121, 151, 391, 359]), gjSet('track', 0, undefined, [159, 189, 353, 321]),
    gjSet('emit', 0.3, [256, 80, 4]),
    // the pulse on the top wall left of door 1, heading right (clockwise), the track behind it refractory
    gjSet('e', 1, undefined, [196, 151, 204, 189]), gjSet('r', 0.25, undefined, [150, 151, 196, 189]),
  ],
};

/** U cavity 2: the cavity an ellipse, so the ripples that come in by door 1, next to one focus, gather after bouncing
 *  off its wall at the other focus, where door 2 is: ~4.4x as much gets out into the lower section as from U cavity's
 *  rectangle, about as much getting in (lab/u-ellipse.ts). The source faces door 1 (at the top middle, its ripples
 *  swept past a door on the cavity's side and next to nothing got in). */
const ucE = (band?: [number, number]) => ({ type: 'ellipse' as const, cx: 0.5, cy: 0.5, rx: 160 / 512, ry: Math.sqrt(160 * 30) / 512, ...(band ? { band: band.map((v) => v / 512) as [number, number] } : {}) });
const ucESet = (chem: string, value: number, band: [number, number]): Overlay => ({ chem, op: 'overwrite', fill: { type: 'constant', value }, shape: ucE(band) });
export const U_CAVITY_2: RuleDef = {
  ...U_CAVITY,
  name: 'U cavity 2 (an elliptical cavity)',
  view: { ...U_CAVITY.view, stepsPerFrame: 5 },
  description: 'U cavity with the cavity an ellipse. The source (top left) sends ripples at the door on its upper left, next '
    + 'to one of its foci; the ellipse\'s wall gathers what comes in at the other focus, by the door on its lower right, which '
    + 'opens half a lap of the pulse later and lets the ripples out round the corner into the lower section. Paint e on the '
    + 'track for more pulses, b or k for walls and doors, emit for sources.',
  // on a 512 grid: the ellipse about (256, 256), 160 across and 69 down from the centre, its foci at x 256 ± 144; door 1
  // at (112, 226), door 2 at (400, 286) (the ends of the latus rectum, 30 from the foci); the wall across at y 256
  initial: [
    gjSet('a', 1), gjSet('b', 0), gjSet('k', 0.075),
    gjSet('sponge', 0.3), gjSet('sponge', 0.1, undefined, [10, 10, 502, 502]), gjSet('sponge', 0.03, undefined, [20, 20, 492, 492]),
    gjSet('sponge', 0.002, undefined, [30, 30, 482, 482]),
    ...ucWall([30, 253, 482, 259]),
    ucESet('k', 0.075, [-1e4, 0]), ucESet('a', 1, [-1e4, 0]), ucESet('b', 0, [-1e4, 0]),
    ucESet('k', 0.057, [-3, 3]), ucESet('a', 0.4, [-3, 3]), ucESet('b', 0.3, [-3, 3]),
    // (inside the cavity the wave lasts longer, to bounce round)
    ucESet('sponge', 0.0005, [-1e4, -3]),
    ...ucDoor(112, 226), ...ucDoor(400, 286),
    ucESet('track', 1, [-19, 19]),
    gjSet('emit', 0.3, [60, 170, 4]),
    // the pulse just before door 1 (anticlockwise of it), heading clockwise, the track behind it refractory
    gjSet('r', 0.25, [96, 252, 19]), gjSet('r', 0.25, [97, 264, 19]), gjSet('r', 0.25, [103, 276, 19]),
    gjSet('e', 1, [105, 233, 14]), gjSet('r', 0, [105, 233, 14]),
  ],
};

/** Pulse-switched dots, on U cavity 2's rule: a gated source (gsrc, painted with its amplitude) drives the wave only
 *  while a pulse covers it, and a sensor (det, painted with its strength) pushes e up where ripples hit it, so on a
 *  track it starts a pulse (lab/u-wavegate.ts, lab/sensor-loop.ts). */
const PULSE_DOTS: Pick<RuleDef, 'params' | 'paintable' | 'formula' | 'paramHints'> = {
  params: [...U_CAVITY_2.params, { name: 'gsrc', value: 0, min: 0, max: 1 }, { name: 'det', value: 0, min: 0, max: 0.2 }, { name: 'sg', value: 50, min: 0, max: 500 }],
  paintable: [...U_CAVITY_2.paintable, 'gsrc', 'det'],
  paramHints: {
    ...U_CAVITY_2.paramHints,
    gsrc: 'a gated source (paint it on a track, with its amplitude): makes ripples only while a pulse covers it',
    det: 'a sensor (paint it on a track, with its strength): ripples hitting it start a pulse',
    sg: 'how sensitive the sensors are: they push the pulse up by det*min(sg*u², 1)',
  },
  formula: U_CAVITY_2.formula
    .replace('// the wave, pinned', '// the wave (driven at the sources, emit always, gsrc only while a pulse covers it), pinned')
    .replaceAll('emit*sin(omega*clock)', '(emit + gsrc*max(e, 0.0))*sin(omega*clock)')
    .replace('// the pulse round the wall: excitable e with slow recovery r, only on the track (anything off it fades)',
      '// the pulse along the tracks: excitable e with slow recovery r, only on the track (anything off it fades); the\n// sensors (det) push e up where ripples hit them')
    .replace('delta_e = track*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r))', 'delta_e = track*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + det*min(sg*u*u, 1.0))'),
};

/** U cavity 3: Dan's wave gate. No door 1: a sensor just outside the ellipse's wall and a gated source just inside it,
 *  on the ellipse's track (which crosses the wall), so ripples hitting the outside start a pulse and the inside dot
 *  sends ripples in: one way through solid wall. The source is a gated dot on a loop track of its own, bursting once a
 *  lap (~1550 steps); the gate fires 200-300 steps after each burst, and its pulse runs on both ways round the ellipse
 *  to open door 2 ~1800 steps later. The cavity fills to ~400-800 and ~10x as much gets out as with U cavity 2's
 *  pulse-gated source (lab/u-wavegate.ts). */
export const U_CAVITY_3: RuleDef = {
  ...U_CAVITY_2,
  view: { ...U_CAVITY_2.view!, customGamma: 0.5, paramMix: [{ param: 'track', high: 6, color: [1, 1, 1] }, { param: 'det', high: 0.02, color: [1, 0, 1] }, { param: 'gsrc', high: 0.3, color: [1, 0.9, 0] }] },
  ...PULSE_DOTS,
  name: 'U cavity 3 (a wave gate)',
  description: 'A source (top left) on a loop track of its own makes a burst of ripples each time the loop\'s pulse passes it. '
    + 'The burst hits a sensor just outside the ellipse\'s wall, which starts a pulse on the ellipse\'s track; the track crosses '
    + 'the wall, and while the pulse is over the dot just inside it, that dot sends ripples into the cavity, through solid '
    + 'wall. The pulse runs on round the ellipse and opens the door on its lower right, letting the ripples out round the '
    + 'corner. Paint gsrc for gated sources, det for sensors (both on track), e on a track for pulses.',
  initial: [
    ...U_CAVITY_2.initial!.filter((o) => {
      const c = o.shape.type === 'circle' ? [o.shape.cx * 512, o.shape.cy * 512].map(Math.round) : null;
      // (no door 1, no always-on source, no pulse to start: the source's loop starts it all)
      return !(c && ((c[0] === 112 && c[1] === 226) || (c[0] === 60 && c[1] === 170))) && !['e', 'r'].includes(o.chem);
    }),
    // (door 1's stretch of wall back, as door 1's disc took it out)
    ucESet('k', 0.057, [-3, 3]), ucESet('a', 0.4, [-3, 3]), ucESet('b', 0.3, [-3, 3]), ...ucDoor(400, 286),
    // the gate where door 1 was: the sensor 14 outside the wall, the source dot 12 inside it
    gjSet('det', 0.02, [102, 216, 5]), gjSet('gsrc', 0.3, [120, 235, 4]),
    // the source's loop: a ring of track about (100, 105), radius 45, its dot on the side nearest the gate; its pulse
    // starts at the top heading clockwise, the track behind it refractory
    gjSet('track', 1, [100, 105, 54]), gjSet('track', 0, [100, 105, 36]), gjSet('gsrc', 0.3, [101, 150, 4]),
    gjSet('r', 0.25, [92, 61, 9]), gjSet('r', 0.25, [82, 64, 9]), gjSet('r', 0.25, [73, 70, 9]),
    gjSet('e', 1, [104, 61, 7]), gjSet('r', 0, [104, 61, 7]),
  ],
};

/** Sensor loop: a sensor with a tail, closed into a loop by its own ripples. A U-shaped track, a sensor at one end and
 *  a gated source at the other, 80 apart: a pulse runs from the sensor round the U to the source, which sends out a
 *  burst; the burst crosses back to the sensor, recovered by then, which starts the next pulse. One kick and it keeps
 *  going, every ~1580 steps (lab/sensor-loop.ts; with the source off it fires once). */
export const SENSOR_LOOP: RuleDef = {
  ...U_CAVITY_3,
  name: 'Sensor loop (a pulse that restarts itself by its waves)',
  // (no walls to show where the track is: its recovery r, dim purple, marks it behind each pulse)
  view: { ...U_CAVITY_2.view!, customGamma: 0.5, custom: U_CAVITY_2.view!.custom!.map((c, i) => (i === 5 ? { on: true, low: 0, high: 0.3, power: 1, color: [0.4, 0.2, 0.55] as [number, number, number] } : c)), paramMix: [{ param: 'track', high: 6, color: [1, 1, 1] }, { param: 'det', high: 0.02, color: [1, 0, 1] }, { param: 'gsrc', high: 0.3, color: [1, 0.9, 0] }] },
  description: 'A U-shaped track with a sensor at its left end and a gated source at its right. A pulse (red) runs from the '
    + 'sensor round the U to the source, which sends out a burst of ripples while the pulse is over it; they cross back to '
    + 'the sensor, which starts the next pulse. Paint gsrc for gated sources, det for sensors (both on track), e on a '
    + 'track for pulses, b or k for walls.',
  // on a 512 grid: the U's arms at x 216 and 296, from y 150 down to its foot at y 250, 18 wide
  initial: [
    gjSet('a', 1), gjSet('b', 0), gjSet('k', 0.075),
    gjSet('sponge', 0.3), gjSet('sponge', 0.1, undefined, [10, 10, 502, 502]), gjSet('sponge', 0.03, undefined, [20, 20, 492, 492]),
    gjSet('sponge', 0.002, undefined, [30, 30, 482, 482]),
    gjSet('track', 1, undefined, [207, 141, 225, 259]), gjSet('track', 1, undefined, [207, 241, 305, 259]), gjSet('track', 1, undefined, [287, 141, 305, 259]),
    gjSet('det', 0.02, [216, 154, 5]), gjSet('gsrc', 0.3, [296, 154, 4]),
    // the kick: a pulse at the sensor's end
    gjSet('e', 1, undefined, [207, 141, 225, 162]),
  ],
};

/** Figure eight: two pulse types that can cross (lab/cross-tracks.ts). e/r runs on track A, e2/r2 on track B, both
 *  painted in one value, track: 1 = A, 2 = B, 3 = both (where they cross, or join), so neither sees the other's track and
 *  a pulse goes straight over a crossing (one type spreads into every arm of one). A converter where they join starts
 *  the other type: xab (A's pulse starts B's), xba (B's starts A's). The track is a figure eight (a lemniscate), its
 *  first half A and second half B, so a single pulse laps it every ~5850 steps, over its own crossing twice a lap. */
const F8 = (t: number) => [0.5 + (200 / 512) * Math.cos(t) / (1 + Math.sin(t) ** 2), 0.5 + (200 / 512) * Math.sin(t) * Math.cos(t) / (1 + Math.sin(t) ** 2)] as [number, number];
const f8Path = (t0: number, t1: number): Shape => ({ type: 'path', w: 9 / 512, points: Array.from({ length: 121 }, (_, k) => F8(t0 + ((t1 - t0) * k) / 120)) });
const f8At = (t: number, r: number): Shape => { const [cx, cy] = F8(t); return { type: 'circle', cx, cy, r: r / 512 }; };
const f8Set = (chem: string, value: number, shape: Shape, op: Overlay['op'] = 'overwrite'): Overlay => ({ chem, op, fill: { type: 'constant', value }, shape });
export const FIGURE_EIGHT: RuleDef = {
  name: 'Figure eight (a pulse loop that crosses itself)',
  description: 'Two kinds of pulse, red on track A and blue on track B, which can cross: neither sees the other\'s track. The '
    + 'track is a figure eight, its first half A and its second half B; where they join, one kind of pulse starts the other '
    + '(the converters, xab and xba), so a single pulse goes round and round, crossing its own track in the middle twice a '
    + 'lap. Paint track 1 for A, 2 for B, 3 for both (a crossing), xab or xba where they join; e or e2 on a track for pulses.',
  reagents: ['e', 'r', 'e2', 'r2'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1 },
    { name: 'D_e', value: 0.2, min: 0, max: 0.3 }, { name: 'ce', value: 0.5, min: 0, max: 0.7 }, { name: 'ea', value: 0.05, min: 0, max: 0.5 },
    { name: 'eps', value: 0.0005, min: 0, max: 0.01 }, { name: 'gr', value: 2.5, min: 0, max: 5 },
    { name: 'track', value: 0, min: 0, max: 3 }, { name: 'xab', value: 0, min: 0, max: 0.2 }, { name: 'xba', value: 0, min: 0, max: 0.2 },
  ],
  paintable: ['track', 'xab', 'xba'],
  paramHints: {
    ...GAP_JUNCTION.paramHints,
    track: 'where the pulses run: 1 = track A (red), 2 = track B (blue), 3 = both (a crossing, or where they join)',
    xab: 'a converter: where A\'s pulse starts one on B (paint it where they join)',
    xba: 'a converter: where B\'s pulse starts one on A (paint it where they join)',
  },
  // (track A where track is 1 or 3, B where it's 2 or 3)
  formula: `delta_e = step(0.5, track - 2.0*step(1.5, track))*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + xba*max(e2 - 0.5, 0.0)) - (1.0 - step(0.5, track - 2.0*step(1.5, track)))*e;
delta_r = step(0.5, track - 2.0*step(1.5, track))*eps*(e - gr*r) - (1.0 - step(0.5, track - 2.0*step(1.5, track)))*r;
delta_e2 = step(1.5, track)*(D_e*laplacian_e2 + ce*(e2*(1.0 - e2)*(e2 - ea) - r2) + xab*max(e - 0.5, 0.0)) - (1.0 - step(1.5, track))*e2;
delta_r2 = step(1.5, track)*eps*(e2 - gr*r2) - (1.0 - step(1.5, track))*r2;`,
  rest: [0, 0, 0, 0],
  seed: [1, null, null, null],
  seedNoise: [0, 0, 0, 0],
  size: { width: 512, height: 512 },
  // on a 512 grid: the eight about the centre, 400 across; t from 0 at its right end, A for t in [0, pi], B for
  // [pi, 2 pi], each a little longer so they overlap (3) at the joins, where the converters are
  initial: [
    f8Set('track', 0, { type: 'everywhere' }),
    f8Set('track', 1, f8Path(-0.12, Math.PI + 0.12), 'add'), f8Set('track', 2, f8Path(Math.PI - 0.12, 2 * Math.PI + 0.12), 'add'),
    f8Set('xab', 0.05, f8At(Math.PI, 14)), f8Set('xba', 0.05, f8At(0, 14)),
    // the kick: a red pulse a little after the right end, heading on, the track behind it refractory
    f8Set('r', 0.25, f8At(0.2, 9)), f8Set('r', 0.25, f8At(0.28, 9)), f8Set('e', 1, f8At(0.38, 7)),
  ],
  view: (() => {
    const ch = (high: number, color: [number, number, number]) => ({ on: true, low: 0, high, power: 1, color });
    // e red, e2 blue, their recoveries dim (they mark the tracks behind each pulse)
    return {
      reagent: 'e', low: 0, high: 1, stepsPerFrame: 5,
      custom: [ch(1, [1, 0.35, 0.15]), ch(0.4, [0.45, 0.15, 0.1]), ch(1, [0.25, 0.75, 1]), ch(0.4, [0.1, 0.25, 0.45])],
      customContrast: 1, customSaturation: 1, customGamma: 0.5, customHeadroom: 0,
      // the tracks faint (A, B, brighter where they cross), the converters where they join yellow
      paramMix: [{ param: 'track', high: 10, color: [1, 1, 1] }, { param: 'xab', high: 0.05, color: [1, 0.9, 0] }, { param: 'xba', high: 0.05, color: [1, 0.9, 0] }],
    };
  })(),
};

/** U cavity 4: the whole contraption closed into one loop that runs itself (lab/u-loop.ts). U cavity 3's wave gate and
 *  elliptical cavity, but its source is fired by the cavity's own output: the ripples leaving by door 2 hit an exit
 *  sensor, whose pulse runs back along a return track (under the cavity, up through its middle, across the top) to the
 *  gated source by the wave gate, which fires the next burst. One kick, a lap every ~5450 steps.
 *  Two pulse types so the tracks can cross: e/r on track A (the ellipse's), e2/r2 on track B (the return), in one value,
 *  track: 1 = A, 2 = B, 3 = both (a crossing), 4 = an A to B join, 5 = a B to A join (converters of strength xk), so the
 *  rule still fits in 7 paintables. And the cavity empties itself before the next burst: h, a slow memory on track B
 *  that its pulse switches on (and fades over ~1/hd steps), makes the track absorb the ripples (absorb*min(sw*h, 1), the
 *  walls' pin let go there); the return track crossing the cavity's middle is a strip that catches every ripple bouncing
 *  along its long axis, emptying it 15-20x more than without. */
const uStep = (v: number) => `step(${v}, track)`;
const uTA = `(${uStep(0.5)} - ${uStep(1.5)} + ${uStep(2.5)})`, uTB = uStep(1.5), uXab = `(${uStep(3.5)} - ${uStep(4.5)})`, uXba = uStep(4.5);
const uQ = 'min(sw*h, 1.0)';
export const U_CAVITY_4: RuleDef = {
  ...U_CAVITY_3,
  name: 'U cavity 4 (a loop that runs itself)',
  description: 'U cavity 3\'s wave gate and elliptical cavity, closed into one loop that keeps itself going. The ripples leaving '
    + 'by the door on the lower right hit a sensor (magenta dots are sensors, yellow ones gated sources), which starts a green '
    + 'pulse on the return track: under the cavity, up through its middle (crossing the red track twice: the two kinds of '
    + 'pulse don\'t see each other\'s track), and across to the source by the wave gate, which fires the next burst. The '
    + 'gate fills the cavity, the red pulse round the ellipse opens the door, out go the ripples, and round again. Behind '
    + 'the green pulse its track absorbs for a while (teal), so the strip across the cavity\'s middle empties it before '
    + 'the next burst. Paint track 1 for red, 2 for green, 3 where they cross, 4 or 5 where red joins green or green red.',
  reagents: ['a', 'b', 'u', 'v', 'e', 'r', 'e2', 'r2', 'clock', 'h'],
  rest: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [0.5, 0.25, null, null, 1, null, null, null, null, null],
  seedNoise: [0, 0.25, 0, 0, 0, 0, 0, 0, 0, 0],
  params: [...U_CAVITY_3.params.map((p) => (p.name === 'track' ? { ...p, max: 5 } : p)),
    { name: 'xk', value: 0.05, min: 0, max: 0.2 }, { name: 'absorb', value: 0.1, min: 0, max: 1 }, { name: 'sw', value: 1, min: 0, max: 20 },
    { name: 'hk', value: 0.05, min: 0, max: 0.5 }, { name: 'hd', value: 0.002, min: 0, max: 0.01 }],
  paramHints: {
    ...U_CAVITY_3.paramHints,
    track: 'where the pulses run: 1 = red track, 2 = green, 3 = both (a crossing), 4 = red joining green (red starts green), 5 = green joining red',
    xk: 'how hard a pulse starts the other kind where their tracks join (track 4 or 5)',
    absorb: 'how strongly the green track soaks up ripples while h is on behind its pulse',
    sw: 'how much h it takes for the green track to absorb fully (min(sw*h, 1))',
    hk: 'how fast the green pulse switches h (its track\'s absorbing memory) on as it passes',
    hd: 'how fast h fades (over ~1/hd steps)',
  },
  formula: `delta_a = D * D_a * laplacian_a - a*b*b + F*(1.0 - a);
// (the pulses kill the door implicitly, so it can be strong)
delta_b = D * D_b * laplacian_b + a*b*b - (F + k)*b + (b/(1.0 + timestep*doorm*door_kill*max(e + e2, 0.0)) - b)/timestep;
// two kinds of pulse, excitable e with slow recovery r: e/r on track A (track 1, 3, 4 or 5), e2/r2 on track B (2 to 5),
// each fading off its own track; the sensors (det) push them up where ripples hit, and where the tracks join one
// starts the other (track 4: A starts B; 5: B starts A)
delta_e = ${uTA}*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + det*min(sg*u*u, 1.0) + xk*${uXba}*max(e2 - 0.5, 0.0)) - (1.0 - ${uTA})*e;
delta_r = ${uTA}*eps*(e - gr*r) - (1.0 - ${uTA})*r;
delta_e2 = ${uTB}*(D_e*laplacian_e2 + ce*(e2*(1.0 - e2)*(e2 - ea) - r2) + det*min(sg*u*u, 1.0) + xk*${uXab}*max(e - 0.5, 0.0)) - (1.0 - ${uTB})*e2;
delta_r2 = ${uTB}*eps*(e2 - gr*r2) - (1.0 - ${uTB})*r2;
// the green track's absorbing memory: switched on by its pulse, fading
delta_h = ${uTB}*hk*max(e2, 0.0)*(1.0 - h) - hd*h;
// the wave: driven at the sources (emit always, gsrc while a pulse covers it), pinned where there's b (the walls reflect
// it) but let go where h is on, damped there (absorb), at the walls (wall) and by the sponge, implicitly; u leaks back
// to 0 at the sponge's rate too
delta_v = ((v + timestep*(c2*laplacian_u - pin*b*(1.0 - ${uQ})*u + (emit + gsrc*(max(e, 0.0) + max(e2, 0.0)))*sin(omega*clock)))/(1.0 + timestep*(sponge + wall*b + absorb*${uQ})) - v)/timestep;
delta_u = (v + timestep*(c2*laplacian_u - pin*b*(1.0 - ${uQ})*u + (emit + gsrc*(max(e, 0.0) + max(e2, 0.0)))*sin(omega*clock)))/(1.0 + timestep*(sponge + wall*b + absorb*${uQ})) - sponge*u;
delta_clock = 1.0;`,
  // on a 512 grid: U cavity 3's ellipse, wall across and door 2 (no source loop); the exit sensor at (430, 326), the
  // return track from (430, 322) down to y 365, left to x 300, up through the cavity to y 150, left to x 85 and down to
  // the source at (85, 174)
  initial: [
    gjSet('a', 1), gjSet('b', 0), gjSet('k', 0.075),
    gjSet('sponge', 0.3), gjSet('sponge', 0.1, undefined, [10, 10, 502, 502]), gjSet('sponge', 0.03, undefined, [20, 20, 492, 492]),
    gjSet('sponge', 0.002, undefined, [30, 30, 482, 482]),
    ...ucWall([30, 253, 482, 259]),
    ucESet('k', 0.075, [-1e4, 0]), ucESet('a', 1, [-1e4, 0]), ucESet('b', 0, [-1e4, 0]),
    ucESet('k', 0.057, [-3, 3]), ucESet('a', 0.4, [-3, 3]), ucESet('b', 0.3, [-3, 3]),
    ucESet('sponge', 0.0005, [-1e4, -3]),
    ...ucDoor(400, 286),
    ucESet('track', 1, [-19, 19]),
    { chem: 'track', op: 'add', fill: { type: 'constant', value: 2 }, shape: { type: 'path', w: 9 / 512, points: ([[430, 322], [430, 365], [300, 365], [300, 150], [85, 150], [85, 178]] as [number, number][]).map(([x, y]) => [x / 512, y / 512] as [number, number]) } },
    // the wave gate (sensor outside the wall, gated source inside), the exit sensor, the source
    gjSet('det', 0.02, [102, 216, 5]), gjSet('gsrc', 0.3, [120, 235, 4]), gjSet('det', 0.02, [430, 326, 5]), gjSet('gsrc', 0.3, [85, 174, 4]),
    // the kick: a green pulse at the exit sensor's end of the return track
    gjSet('e2', 1, undefined, [421, 313, 440, 332]),
  ],
  view: (() => {
    const off = { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] as [number, number, number] };
    const ch = (high: number, color: [number, number, number]) => ({ on: true, low: 0, high, power: 1, color });
    // a b u v e r e2 r2 clock h: walls pale, waves blue, red pulse and its recovery, green pulse and its, absorbing teal
    return {
      reagent: 'b', low: 0, high: 0.4, stepsPerFrame: 5,
      custom: [off, ch(0.3, [0.7, 0.7, 0.65]), ch(0.4, [0.2, 0.5, 1]), off, ch(1, [1, 0.32, 0.15]), ch(0.35, [0.45, 0.14, 0.1]),
        ch(1, [0.3, 1, 0.35]), ch(0.35, [0.1, 0.35, 0.14]), off, ch(1, [0, 0.6, 0.58])],
      // the painted structure: tracks faint (brighter where they cross or join), sensors magenta, gated sources yellow
      paramMix: [{ param: 'track', high: 14, color: [1, 1, 1] }, { param: 'det', high: 0.02, color: [1, 0, 1] }, { param: 'gsrc', high: 0.3, color: [1, 0.9, 0] }],
      customContrast: 1, customSaturation: 1, customGamma: 0.5, customHeadroom: 0,
    };
  })(),
};

/** U cavity 5: U cavity 4 with the return track zig-zagging through the cavity (in at the bottom, left along the lower
 *  half, up, right along the upper half and out at the top right), so the absorbing trail behind the green pulse covers
 *  far more of it, absorbing harder (absorb 1): the cavity is empty (energy ~1e-5 of the burst's) before the next burst.
 *  Its last stretch in the cavity is far from the gate, so the trail there has faded before the gate fires. And an
 *  ignition kick near the source starts it (the first burst at ~300 steps, not ~5200); after that the exit sensor keeps
 *  it going, a lap every ~7400 steps (lab/u-loop.ts, clear: 'meander', ignite). */
export const U_CAVITY_5: RuleDef = {
  ...U_CAVITY_4,
  name: 'U cavity 5 (a loop that empties its cavity)',
  description: 'U cavity 4 with the return track zig-zagging through the cavity, absorbing hard behind its green pulse (teal), '
    + 'so the cavity is empty before each new burst; and an ignition kick next to the source to start it soon. The ripples '
    + 'leaving by the door on the lower right hit a sensor (magenta dots are sensors, yellow ones gated sources), which starts '
    + 'the green pulse back to the source by the wave gate, which fires the next burst. The gate fills the cavity, the red '
    + 'pulse round the ellipse opens the door, out go the ripples, and round again. Paint track 1 for red, 2 for green, 3 '
    + 'where they cross, 4 or 5 where red joins green or green red.',
  params: U_CAVITY_4.params.map((p) => (p.name === 'absorb' ? { ...p, value: 1 } : p)),
  // on a 512 grid: as U cavity 4, but the return track from the exit sensor (430, 322) down to y 365, left to x 300, up
  // to y 290, left to x 160, up to y 222, right to x 352, up to y 150, left to x 85 and down to the source (85, 174); the
  // kick (a green pulse with its recovery to its right, so it goes left) on the top stretch, ~70 cells from the source
  initial: [
    ...U_CAVITY_4.initial!.filter((o) => !(o.chem === 'track' && o.op === 'add') && o.chem !== 'e2'),
    { chem: 'track', op: 'add', fill: { type: 'constant', value: 2 }, shape: { type: 'path', w: 9 / 512, points: ([[430, 322], [430, 365], [300, 365], [300, 290], [160, 290], [160, 222], [352, 222], [352, 150], [85, 150], [85, 178]] as [number, number][]).map(([x, y]) => [x / 512, y / 512] as [number, number]) } },
    gjSet('e2', 1, undefined, [120, 141, 132, 160]), gjSet('r2', 0.25, undefined, [132, 141, 152, 160]),
  ],
};

/** U cavity 6: U cavity 5 clearing sooner. The return track goes into the cavity straight from the exit sensor (left
 *  under door 2, up at x 352), so the green pulse starts clearing ~650 steps earlier, and the absorbing memory h spreads
 *  a few cells off its track (hD*laplacian_h), a wider band with a soft edge that soaks up more of what hits it (a hard
 *  one reflects some: absorbing harder on the track alone didn't clear any sooner). The cavity is empty ~3500 steps
 *  after a burst's peak (U cavity 5: ~4500); a lap every ~6500 (lab/u-loop.ts, clear: 'meander2', hD 0.2, absorb 0.3). */
export const U_CAVITY_6: RuleDef = {
  ...U_CAVITY_5,
  name: 'U cavity 6 (empties its cavity sooner)',
  description: 'U cavity 5 with the green return pulse heading into the cavity straight from the exit sensor, and its '
    + 'absorbing trail (teal) spreading a little off its track: a wider, softer band that empties the cavity sooner after '
    + 'each burst. The ignition kick by the source starts it; after that the ripples out of the door on the lower right hit '
    + 'the exit sensor (magenta dots are sensors, yellow ones gated sources), which sends the green pulse back round to fire '
    + 'the next burst. Paint track 1 for red, 2 for green, 3 where they cross, 4 or 5 where red joins green or green red.',
  params: [...U_CAVITY_5.params.map((p) => (p.name === 'absorb' ? { ...p, value: 0.3 } : p)), { name: 'hD', value: 0.2, min: 0, max: 0.24 }],
  paramHints: { ...U_CAVITY_5.paramHints, hD: 'how fast h (the green track\'s absorbing memory) spreads off its track: a wider, softer absorbing band (above ~0.25 it blows up)' },
  formula: U_CAVITY_5.formula.replace('delta_h = ', 'delta_h = hD*laplacian_h + ').replace("// the green track's absorbing memory: switched on by its pulse, fading", "// the green track's absorbing memory: switched on by its pulse, spreading a little off the track, fading"),
  // as U cavity 5, but the return track from the exit sensor (430, 322) down to y 335, left to x 352, up to y 290,
  // left to x 160, up to y 222, right to x 300, up to y 150, left to x 85 and down to the source (85, 174)
  initial: [
    ...U_CAVITY_5.initial!.filter((o) => !(o.chem === 'track' && o.op === 'add')),
    { chem: 'track', op: 'add', fill: { type: 'constant', value: 2 }, shape: { type: 'path', w: 9 / 512, points: ([[430, 322], [430, 335], [352, 335], [352, 290], [160, 290], [160, 222], [300, 222], [300, 150], [85, 150], [85, 178]] as [number, number][]).map(([x, y]) => [x / 512, y / 512] as [number, number]) } },
  ],
};

/** U cavity 7: U cavity 6 with the green (return) pulses 1.5x as fast: their own kinetics rate ceB (1.25; the red ones
 *  keep ce 0.5, so the doors open as before). Speed goes as about sqrt(D_e*ce): 0.18 cells a step at 0.5, 0.27 at 1.25,
 *  0.29 at 1.5, and from ~1.75 the explicit step goes unstable and the pulse dies (lab/fast-pulse.ts), so 1.25 leaves
 *  some room. The absorbing trail is h's, switched on by the pulse, so it stays as long (in steps) and comes sooner. */
export const U_CAVITY_7: RuleDef = {
  ...U_CAVITY_6,
  name: 'U cavity 7 (faster green pulses)',
  description: 'U cavity 6 with the green return pulses half again as fast (their own rate, ceB; the red ones that open the '
    + 'door are as before), so the cavity is cleared and the next burst fired sooner. The ignition kick by the source starts it; '
    + 'after that the ripples out of the door on the lower right hit the exit sensor (magenta dots are sensors, yellow ones '
    + 'gated sources), which sends the green pulse zig-zagging through the cavity, emptying it (teal), and on to the source.',
  params: [...U_CAVITY_6.params, { name: 'ceB', value: 1.25, min: 0, max: 1.6 }],
  paramHints: { ...U_CAVITY_6.paramHints, ceB: 'the green pulses\' kinetics rate: their speed goes as its square root (the red ones use ce); above ~1.6 they die (the step goes unstable)' },
  formula: U_CAVITY_6.formula.replace('ce*(e2*(1.0 - e2)*(e2 - ea) - r2)', 'ceB*(e2*(1.0 - e2)*(e2 - ea) - r2)'),
};

/** U cavity 8: the green pulses about twice as fast as at first (0.36 cells a step against 0.18; U cavity 7's 0.27).
 *  Past ~1.6 the explicit step blows up, so their cubic's -e2^3 is taken implicitly (divided through, as the wave's
 *  damping is), letting their rate go to 3; and they get a lower threshold (eaB 0.02) and a little more diffusion
 *  (D_eB 0.24), both of which speed them too (lab/fast-pulse.ts: rate 4 reaches 0.39, but the pulse starts to linger).
 *  A lap every ~4200 steps (U cavity 7: 5000, 6: 6500). */
const u8Old = `delta_e2 = ${uTB}*(D_e*laplacian_e2 + ceB*(e2*(1.0 - e2)*(e2 - ea) - r2) + det*min(sg*u*u, 1.0) + xk*${uXab}*max(e - 0.5, 0.0)) - (1.0 - ${uTB})*e2;`;
export const U_CAVITY_8: RuleDef = {
  ...U_CAVITY_7,
  name: 'U cavity 8 (green pulses twice as fast)',
  description: 'U cavity 7 with the green return pulses faster still, about twice their first speed (the red ones that open '
    + 'the door are as before), so the cavity is cleared and the next burst fired sooner. The ignition kick by the source '
    + 'starts it; after that the ripples out of the door on the lower right hit the exit sensor (magenta dots are sensors, '
    + 'yellow ones gated sources), which sends the green pulse zig-zagging through the cavity, emptying it (teal), and on '
    + 'to the source.',
  // (h fading faster, hd 0.0045: the green pulse gets back to the source so soon that the trail by the gate would still
  // be soaking up the next burst)
  params: [...U_CAVITY_7.params.map((p) => (p.name === 'ceB' ? { ...p, value: 3, max: 4 } : p.name === 'hd' ? { ...p, value: 0.0045 } : p)),
    { name: 'eaB', value: 0.02, min: 0, max: 0.3 }, { name: 'D_eB', value: 0.24, min: 0, max: 0.25 }],
  paramHints: { ...U_CAVITY_7.paramHints,
    ceB: 'the green pulses\' kinetics rate: faster with it, up to ~4 (their cubic is taken implicitly, so it doesn\'t blow up)',
    eaB: 'the green pulses\' threshold: lower is faster and easier to set off',
    D_eB: 'the green pulses\' diffusion along their track: faster with it; above 0.25 the step blows up' },
  formula: (() => {
    if (!U_CAVITY_7.formula.includes(u8Old)) throw new Error('U cavity 8: delta_e2 not found');
    return U_CAVITY_7.formula.replace(u8Old, `// (the green pulse's cubic: its -e2^3 implicit, divided through, so its rate can be high)
delta_e2 = ${uTB}*((e2 + timestep*(D_eB*laplacian_e2 + ceB*((1.0 + eaB)*e2*e2 - eaB*e2 - r2) + det*min(sg*u*u, 1.0) + xk*${uXab}*max(e - 0.5, 0.0)))/(1.0 + timestep*ceB*e2*e2) - e2)/timestep - (1.0 - ${uTB})*e2;`);
  })(),
};

/** Contraption parts: U cavity 6's pieces placed anywhere on a G-cell grid (so the same sizes in cells on any grid:
 *  the ripples are ~33 cells long whatever the grid), for scenes built out of several. Points are cells. */
type CpPt = [number, number];
const cpRect = (G: number, chem: string, value: number, [x0, y0, x1, y1]: number[]): Overlay => ({ chem, op: 'overwrite', fill: { type: 'constant', value }, shape: { type: 'rectangle', x0: x0 / G, y0: y0 / G, x1: x1 / G, y1: y1 / G } });
const cpDisc = (G: number, chem: string, value: number, [x, y]: number[], r: number): Overlay => ({ chem, op: 'overwrite', fill: { type: 'constant', value }, shape: { type: 'circle', cx: x / G, cy: y / G, r: r / G } });
const CP_A = 160, CP_B = Math.sqrt(160 * 30), CP_C = Math.sqrt(CP_A * CP_A - CP_B * CP_B);
const cpEll = (G: number, [cx, cy]: CpPt, chem: string, value: number, band: [number, number], op: Overlay['op'] = 'overwrite'): Overlay => ({ chem, op, fill: { type: 'constant', value }, shape: { type: 'ellipse', cx: cx / G, cy: cy / G, rx: CP_A / G, ry: CP_B / G, band: [band[0] / G, band[1] / G] } });
/** The open field, with sponge edges 30 cells deep. */
const cpField = (G: number): Overlay[] => [
  gjSet('a', 1), gjSet('b', 0), gjSet('k', 0.075), gjSet('sponge', 0.3),
  cpRect(G, 'sponge', 0.1, [10, 10, G - 10, G - 10]), cpRect(G, 'sponge', 0.03, [20, 20, G - 20, G - 20]), cpRect(G, 'sponge', 0.002, [30, 30, G - 30, G - 30]),
];
/** A straight wall (a rectangle of GS wall). */
const cpWall = (G: number, r: number[]): Overlay[] => [cpRect(G, 'k', 0.057, r), cpRect(G, 'a', 0.4, r), cpRect(G, 'b', 0.3, r)];
/** Where a cavity's pieces are, centred at c, mirrored left to right with flip: the gate (its sensor outside the wall,
 *  its source dot inside) at the left end's upper side, door 2 at the right end's lower side, the exit sensor just
 *  outside it, and the source that fires at the gate above its left end (a return track arrives there from above). */
const cpAt = ([cx, cy]: CpPt, flip: boolean) => {
  const f = (dx: number, dy: number): CpPt => [cx + (flip ? -dx : dx), cy + dy];
  return { sensor: f(-154, -40), gsrc: f(-136, -21), door: f(Math.round(CP_C), 30), exit: f(174, 70), source: f(-171, -82), into: f(-171, -78) };
};
/** A cavity: its wall across (from its left end to its right, `span` cells past each, outside the ellipse), the ellipse
 *  emptied, its wall band, quiet inside, door 2, the gate, the exit sensor and the source. Its A track goes on later
 *  (cpTracks), over the return tracks. */
const cpCavity = (G: number, c: CpPt, flip = false, span = 70): Overlay[] => {
  const p = cpAt(c, flip), [cx, cy] = c;
  return [
    ...cpWall(G, [Math.max(30, cx - CP_A - span), cy - 3, Math.min(G - 30, cx + CP_A + span), cy + 3]),
    cpEll(G, c, 'k', 0.075, [-1e4, 0]), cpEll(G, c, 'a', 1, [-1e4, 0]), cpEll(G, c, 'b', 0, [-1e4, 0]),
    cpEll(G, c, 'k', 0.057, [-3, 3]), cpEll(G, c, 'a', 0.4, [-3, 3]), cpEll(G, c, 'b', 0.3, [-3, 3]),
    cpEll(G, c, 'sponge', 0.0005, [-1e4, -3]),
    cpDisc(G, 'k', 0.05, p.door, 18), cpDisc(G, 'a', 0.4, p.door, 18), cpDisc(G, 'b', 0.3, p.door, 18), cpDisc(G, 'doorm', 1, p.door, 18),
  ];
};
/** The tracks: return (B) tracks as paths (track 2), then each cavity's A track round its wall added on (1, so 3
 *  where they cross), then the sensors and sources (after the tracks, as they sit on them). */
const cpTracks = (G: number, cavities: { c: CpPt; flip?: boolean }[], paths: CpPt[][]): Overlay[] => [
  ...paths.map((pts): Overlay => ({ chem: 'track', op: 'overwrite', fill: { type: 'constant', value: 2 }, shape: { type: 'path', w: 9 / G, points: pts.map(([x, y]) => [x / G, y / G] as [number, number]) } })),
  ...cavities.map(({ c }) => cpEll(G, c, 'track', 1, [-19, 19], 'add')),
  ...cavities.flatMap(({ c, flip }) => {
    const p = cpAt(c, !!flip);
    return [cpDisc(G, 'det', 0.02, p.sensor, 5), cpDisc(G, 'gsrc', 0.3, p.gsrc, 4), cpDisc(G, 'det', 0.02, p.exit, 5), cpDisc(G, 'gsrc', 0.3, p.source, 4)];
  }),
];
/** A return track's route through its own cavity (U cavity 6's): from the exit sensor down, under door 2 and up into the
 *  cavity, along its lower half, up, back along its upper half and out through the top. Points as cpAt's (flip). */
const cpMeander = ([cx, cy]: CpPt, flip = false): CpPt[] => ([[174, 66], [174, 79], [96, 79], [96, 34], [-96, 34], [-96, -34], [44, -34], [44, -106]] as CpPt[]).map(([dx, dy]) => [cx + (flip ? -dx : dx), cy + dy]);
/** A kick: a green pulse at a, its recovery behind it (from b), on a return track: it heads from b's side to a's. */
const cpKick = (G: number, a: number[], b: number[]): Overlay[] => [cpRect(G, 'e2', 1, a), cpRect(G, 'r2', 0.25, b)];

/** Ping-pong: Dan's gap-junction idea (two places taking turns, each one's signal setting off the other) with U cavity
 *  6's pieces. Two cavities, the lower one mirrored, a wall between them. Each one's burst, let out by its door, hits its
 *  exit sensor, whose green pulse clears its own cavity (the zig-zag through it) and runs on to the other cavity's source:
 *  that one fires, its gate fills its cavity, and its output sends a pulse back. The bursts take turns for ever. */
const PP_C1: CpPt = [256, 140], PP_C2: CpPt = [256, 372];
export const PING_PONG: RuleDef = {
  ...U_CAVITY_6,
  name: 'Ping-pong (two cavities taking turns)',
  description: 'Two of U cavity 6\'s cavities taking turns, a wall between them (the lower one mirrored). Each one\'s burst, let '
    + 'out by its door, hits its exit sensor (magenta dots are sensors, yellow ones gated sources); the green pulse it starts '
    + 'zig-zags through its own cavity, emptying it (teal), then runs round to the other cavity\'s source, which fires: that '
    + 'gate fills that cavity, its door lets the ripples out, and its exit sends a pulse back. One kick (top left) and the two '
    + 'take turns for ever, each emptied while the other plays. Paint track 1 for red, 2 for green, 3 where they cross.',
  initial: (() => {
    const G = 512, a1 = cpAt(PP_C1, false), a2 = cpAt(PP_C2, true);
    // the top cavity's return: through itself, out of its top, right along y 44, down the right side (over its wall
    // across and the wall between), left to the bottom cavity's source; the bottom's (mirrored): through itself, out of
    // its top, left along y 280, up the left side and right along y 34 to the top cavity's source
    const t1: CpPt[] = [...cpMeander(PP_C1), [300, 44], [470, 44], [470, 262], [a2.into[0], 262], a2.into];
    const t2: CpPt[] = [...cpMeander(PP_C2, true), [212, 280], [42, 280], [42, 34], [a1.into[0], 34], a1.into];
    return [
      ...cpField(G), ...cpWall(G, [30, 253, 482, 259]),
      ...cpCavity(G, PP_C1), ...cpCavity(G, PP_C2, true),
      ...cpTracks(G, [{ c: PP_C1 }, { c: PP_C2, flip: true }], [t1, t2]),
      // the kick: on the bottom cavity's return, heading right along y 34 to the top cavity's source
      ...cpKick(G, [62, 25, 72, 44], [44, 25, 62, 44]),
    ];
  })(),
};

/** Relay of four (1024²): four of U cavity 6's cavities, one to a quadrant, walls between the quadrants, firing each
 *  other round a ring that crosses itself: top left, bottom right, top right, bottom left and back. Each one's output
 *  sends a green pulse that clears it and runs to the next one's source; the two diagonal hops cross in the middle, and
 *  the top right's return crosses all three others, so it changes kind for the middle of its way (a B to A join, track 5,
 *  where the green pulse starts a red one: red crosses green cleanly). One kick and it goes round, a lap every ~37000. */
const R4_Q: CpPt[] = [[256, 200], [768, 200], [256, 712], [768, 712]];
export const RELAY_FOUR: RuleDef = {
  ...U_CAVITY_6,
  name: 'Relay of four (1024², a ring that crosses itself)',
  description: 'Four of U cavity 6\'s cavities, one to a quadrant, firing each other round a ring: top left, bottom right, top '
    + 'right, bottom left, and back. Each one\'s burst, let out by its door, hits its exit sensor (magenta dots are sensors, '
    + 'yellow ones gated sources); the green pulse it starts zig-zags through its own cavity, emptying it (teal), then runs '
    + 'on to the next cavity\'s source. The ring crosses itself: the return from the top right crosses the three others, so '
    + 'partway it turns into a red pulse (red and green cross each other cleanly) and stays red to the bottom left. One '
    + 'kick (top left) and it goes round for ever. Paint track 1 for red, 2 for green, 3 where they cross, 5 where green '
    + 'turns red.',
  size: { width: 1024, height: 1024 },
  view: { ...U_CAVITY_6.view!, stepsPerFrame: 3 },
  initial: (() => {
    const G = 1024, at = R4_Q.map((c) => cpAt(c, false)), out = R4_Q.map((c) => cpMeander(c));
    // (each return's route: its own cavity's zig-zag, out of its top, round to the next one's source from above)
    const r1: CpPt[] = [...out[0], [300, 60], [490, 60], [490, 580], [at[3].into[0], 580], at[3].into];
    const r2: CpPt[] = [...out[3], [812, 560], [530, 560], [530, 40], [at[1].into[0], 40], at[1].into];
    const r4: CpPt[] = [...out[2], [300, 560], [40, 560], [40, 60], [at[0].into[0], 60], at[0].into];
    // the top right's: green through its cavity and down the right-hand side to y 300, red from there (the join, track
    // 5), along y 480 over the other three and down to the bottom left's source
    const r3B: CpPt[] = [...out[1], [812, 60], [990, 60], [990, 300]], r3A: CpPt[] = [[990, 300], [990, 480], [at[2].into[0], 480], at[2].into];
    const path = (pts: CpPt[], value: number, op: Overlay['op']): Overlay => ({ chem: 'track', op, fill: { type: 'constant', value }, shape: { type: 'path', w: 9 / G, points: pts.map(([x, y]) => [x / G, y / G] as [number, number]) } });
    return [
      ...cpField(G), ...cpWall(G, [30, 509, 994, 515]), ...cpWall(G, [509, 30, 515, 994]),
      ...R4_Q.flatMap((c) => cpCavity(G, c, false, Math.min(70, c[0] < 512 ? 512 - 26 - c[0] - CP_A : c[0] - CP_A - 538))),
      ...cpTracks(G, R4_Q.map((c) => ({ c })), [r1, r2, r4, r3B]),
      // the red stretch added on (3 where it crosses the green ones), then the join
      path(r3A, 1, 'add'), cpRect(G, 'track', 5, [985, 292, 996, 304]),
      ...cpKick(G, [58, 51, 68, 70], [36, 51, 58, 70]),
    ];
  })(),
};

/** Coral runner: tracks the sim grows itself. A Gray-Scott pattern in its coral regime (c, d at F 0.0545, k 0.062)
 *  grows out from a seed as a branching, connected maze, and its stripes are the track (smoothstep(lo, hi, d)) for the
 *  contraptions' excitable pulses (e, r). A pacemaker dot (pace) kicks a pulse every `period` steps, which races out
 *  through the maze, splitting at its forks: each reaches ~85% of it while it grows (lab/maze-pulse.ts; a labyrinth's
 *  separate worms let each pulse reach only its own, ~2%). inv 1 runs them between the stripes instead. */
export const CORAL_RUNNER: RuleDef = {
  name: 'Coral runner (pulses through a maze that grows itself)',
  description: 'A Gray-Scott coral grows out from the middle, branching as it goes, and its stripes (grey) are tracks for '
    + 'excitable pulses (red, their recovery dim red behind them). A pacemaker dot (yellow) kicks a pulse every few thousand '
    + 'steps; it races out through the coral, splitting at every fork, while the coral keeps growing under it. Paint d to '
    + 'seed more coral, pace for more pacemakers, e for a pulse of your own.',
  reagents: ['c', 'd', 'e', 'r', 'clock'], rest: [1, 0, 0, 0, 0], seed: [0.5, 0.25, 1, null, null], seedNoise: [0, 0.05, 0, 0, 0],
  params: [{ name: 'timestep', value: 1, min: 0, max: 1 }, { name: 'Dc', value: 0.3, min: 0, max: 1 }, { name: 'Dd', value: 0.15, min: 0, max: 1 },
    { name: 'F', value: 0.0545, min: 0, max: 0.1 }, { name: 'k', value: 0.062, min: 0, max: 0.1 },
    { name: 'lo', value: 0.12, min: 0, max: 1 }, { name: 'hi', value: 0.25, min: 0, max: 1 }, { name: 'inv', value: 0, min: 0, max: 1 },
    { name: 'D_e', value: 0.2, min: 0, max: 0.25 }, { name: 'ce', value: 0.5, min: 0, max: 1.5 }, { name: 'ea', value: 0.05, min: 0, max: 0.5 },
    { name: 'eps', value: 0.0005, min: 0, max: 0.01 }, { name: 'gr', value: 2.5, min: 0, max: 10 },
    { name: 'pace', value: 0, min: 0, max: 1 }, { name: 'period', value: 3000, min: 200, max: 20000 }],
  paintable: ['pace'],
  paramHints: {
    F: 'the coral\'s feed (F 0.0545, k 0.062: coral; F 0.04, k 0.062: a labyrinth of separate worms; F 0.039, k 0.058: a sheet of holes)',
    lo: 'the track starts where d passes lo...', hi: '...and is whole above hi', inv: '1: the pulses run between the stripes instead',
    pace: 'pacemaker dots: kick a pulse every period steps', period: 'steps between a pacemaker\'s kicks',
    ce: 'the pulses\' rate (faster with it; above ~1.6 they die)',
  },
  formula: `delta_c = Dc*laplacian_c - c*d*d + F*(1.0 - c);
delta_d = Dd*laplacian_d + c*d*d - (F + k)*d;
// excitable pulses on the coral (its stripes the track), kicked by pacemakers for the last 3% of each period
delta_e = abs(inv - smoothstep(lo, hi, d))*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + pace*step(0.97, clock/period - floor(clock/period))) - (1.0 - abs(inv - smoothstep(lo, hi, d)))*e;
delta_r = abs(inv - smoothstep(lo, hi, d))*eps*(e - gr*r) - (1.0 - abs(inv - smoothstep(lo, hi, d)))*r;
delta_clock = 1.0;`,
  initial: [
    { chem: 'c', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 20 / 512 } },
    { chem: 'd', op: 'overwrite', fill: { type: 'white_noise', low: 0.2, high: 0.3 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 20 / 512 } },
    { chem: 'pace', op: 'overwrite', fill: { type: 'constant', value: 0.3 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 4 / 512 } },
  ],
  view: (() => {
    const off = { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] as [number, number, number] };
    const ch = (high: number, color: [number, number, number]) => ({ on: true, low: 0, high, power: 1, color });
    return {
      reagent: 'd', low: 0, high: 0.4, stepsPerFrame: 10,
      custom: [off, ch(0.4, [0.45, 0.45, 0.5]), ch(1, [1, 0.35, 0.15]), ch(0.35, [0.35, 0.12, 0.08]), off],
      customContrast: 1, customSaturation: 1, customGamma: 0.5, customHeadroom: 0,
      paramMix: [{ param: 'pace', high: 0.3, color: [1, 0.9, 0] }],
    };
  })(),
};

/** Coral sparks: Coral runner with short-lived wave sources it places itself (lab/coral-sparks.ts). b, a blur of the
 *  coral (its track relaxing with diffusion, ~10 cells), is high where it branches; where a pulse passes a fork with fuel
 *  (j) to spare and no ripples about (|u| under ui), a spark (z) lights, rings a wave while burning its fuel, and goes
 *  out; the fuel comes back over ~30000 steps. Where the ripples are strong (|u| over uk) they eat the coral, implicitly,
 *  and it regrows round the hole a different shape. A calm zone (r 40) round the pacemaker, as the first forks a pulse
 *  meets are there, and their holes cut it off. Lab: no sparks, pulses reach 78-96% of the maze; th 0.6 and fuel back
 *  at 5e-5, hundreds of sparks cut that to 1-8%; th 0.625, 3e-5 (these) keeps 96% with ~70 sparks in 30000 steps. */
const CS_M = 'abs(inv - smoothstep(lo, hi, d))';
export const CORAL_SPARKS: RuleDef = {
  name: 'Coral sparks (a maze that its pulses rewire)',
  description: 'Coral runner\'s pulses (red) light sparks (yellow) where the coral branches: each rings out ripples (blue) '
    + 'until its fuel runs out; the coral soaks the ripples up, and they eat it near the spark, which grows back round the hole a different shape. '
    + 'A spark won\'t light where ripples already are, or where its fuel hasn\'t come back, or in the calm zone round the '
    + 'pacemaker (magenta). Paint d to seed coral, pace for pacemakers, calm to keep sparks out.',
  reagents: ['c', 'd', 'e', 'r', 'clock', 'b', 'z', 'j', 'u', 'v'], rest: [1, 0, 0, 0, 0, 0, 0, 1, 0, 0],
  seed: [0.5, 0.25, 1, null, null, null, null, null, null, null], seedNoise: [0, 0.05, 0, 0, 0, 0, 0, 0, 0, 0],
  params: [...CORAL_RUNNER.params,
    { name: 'Db', value: 0.24, min: 0, max: 0.24 }, { name: 'kb', value: 0.0025, min: 0, max: 0.1 }, { name: 'th', value: 0.615, min: 0, max: 1 },
    { name: 'zi', value: 0.2, min: 0, max: 1 }, { name: 'jon', value: 0.9, min: 0, max: 1 }, { name: 'joff', value: 0.2, min: 0, max: 1 },
    { name: 'burn', value: 0.002, min: 0, max: 0.05 }, { name: 'jr', value: 0.00003, min: 0, max: 0.001 },
    { name: 'amp', value: 0.2, min: 0, max: 1 }, { name: 'omega', value: 0.1047, min: 0.01, max: 1 }, { name: 'c2', value: 0.3, min: 0, max: 0.45 },
    { name: 'sponge', value: 0.002, min: 0, max: 1 }, { name: 'kw', value: 20, min: 0, max: 50 }, { name: 'kz', value: 0.5, min: 0, max: 5 }, { name: 'uk', value: 0.05, min: 0, max: 1 }, { name: 'wd', value: 0.05, min: 0, max: 1 },
    { name: 'ui', value: 0.05, min: 0, max: 1 }, { name: 'calm', value: 0, min: 0, max: 1 }],
  paintable: ['pace', 'calm', 'sponge'],
  paramHints: {
    ...CORAL_RUNNER.paramHints,
    th: 'sparks light where the coral\'s blur b is over this (its forks); lower, many more', jr: 'how fast a spark\'s fuel comes back',
    burn: 'how fast a lit spark burns its fuel (it goes out under joff)', amp: 'how hard sparks ring', kw: 'how hard strong ripples eat the coral', kz: 'how fast a lit spark burns away the coral under it',
    uk: 'ripples eat the coral only where they\'re over this', ui: 'a spark can\'t light where ripples are over this',
    calm: 'no sparks, and no eating, here', wd: 'how hard the coral damps the ripples crossing it', sponge: 'damps the ripples',
  },
  formula: `delta_c = Dc*laplacian_c - c*d*d + F*(1.0 - c);
// the coral, eaten (implicitly) where the ripples are strong, and under a lit spark
delta_d = Dd*laplacian_d + c*d*d - (F + k)*d + (d/(1.0 + timestep*(1.0 - calm)*(kw*max(u*u - uk*uk, 0.0) + kz*z)) - d)/timestep;
delta_e = ${CS_M}*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + pace*step(0.97, clock/period - floor(clock/period))) - (1.0 - ${CS_M})*e;
delta_r = ${CS_M}*eps*(e - gr*r) - (1.0 - ${CS_M})*r;
delta_clock = 1.0;
// the coral blurred: high at its forks
delta_b = Db*laplacian_b + kb*(${CS_M} - b);
// sparks: lit by a pulse at a fork with fuel and no ripples about, out when the fuel's gone
delta_z = (1.0 - calm)*zi*step(0.5, e)*step(th, b)*step(jon, j)*step(u*u, ui*ui)*(1.0 - z) - 0.05*z*step(j, joff);
delta_j = jr*(1.0 - j) - burn*z;
// the ripples, rung by the sparks, damped by the sponge and the coral (wd), implicitly
delta_v = ((v + timestep*(c2*laplacian_u + amp*z*sin(omega*clock)))/(1.0 + timestep*(sponge + wd*smoothstep(lo, hi, d))) - v)/timestep;
delta_u = (v + timestep*(c2*laplacian_u + amp*z*sin(omega*clock)))/(1.0 + timestep*(sponge + wd*smoothstep(lo, hi, d))) - sponge*u;`,
  initial: [
    ...CORAL_RUNNER.initial!.map((o) => (o.chem === 'pace' && o.shape.type === 'circle' ? { ...o, shape: { ...o.shape, r: 10 / 512 } } : o)),
    // (no sponge round the edges: the field wraps, ripples and all)
    gjSet('calm', 1, [256, 256, 40]),
  ],
  view: (() => {
    const off = { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] as [number, number, number] };
    const ch = (high: number, color: [number, number, number]) => ({ on: true, low: 0, high, power: 1, color });
    return {
      reagent: 'd', low: 0, high: 0.4, stepsPerFrame: 10,
      custom: [off, ch(0.4, [0.43, 0.43, 0.47]), ch(1, [1, 0.35, 0.15]), ch(0.35, [0.35, 0.12, 0.08]), off, off, ch(1, [1, 0.94, 0.24]), off,
        ch(0.3, [0.24, 0.59, 1]), off],
      customContrast: 1, customSaturation: 1, customGamma: 0.5, customHeadroom: 0,
      paramMix: [{ param: 'pace', high: 0.3, color: [1, 0, 1] }, { param: 'calm', high: 1, color: [0.06, 0.06, 0.1] }],
    };
  })(),
};

/** Coral sparks 2: the sparks charge up where they'll fire, so you can see one coming. Each pulse passing a fork leaves
 *  charge (q, amber) there, the more the more coral meets there (b over b0), spreading a little so it gathers in the
 *  fork's middle; where it reaches qth a spark lights, rings while it burns the charge off (down to qoff), and burns
 *  away the coral under it. The ripples eat the coral all or nothing (where |u| is over uk, hard; under, not at all), and
 *  stop sparks lighting near one that's ringing (|u| over ui). No fuel: the charge is it. Lab: sparks from ~19000 steps (once the coral fills the field), ~340 by 36000, the coral swinging
 *  between ~90k and ~130k cells as holes are eaten and regrow. No pacemaker: forks charge
 *  slowly by themselves too (qs), the strongest fire first, and a spark's ripples kick the coral round it into pulses (ke, where |u| is over ue). */
export const CORAL_SPARKS_2: RuleDef = {
  ...CORAL_SPARKS,
  name: 'Coral sparks 2 (sparks that charge up first)',
  description: 'A Gray-Scott coral grows, and charge (amber) builds up in the middles of its forks, slowly by itself and '
    + 'faster each time a pulse (red) passes. When one\'s full a spark (yellow) fires there, ringing out ripples (blue) '
    + 'while it burns the charge off, which set the coral round it off in pulses; it burns away the coral under it. Strong ripples eat the '
    + 'coral, which grows back round the hole a different shape. Paint d to seed coral, pace for pacemakers, calm to keep '
    + 'sparks out.',
  reagents: ['c', 'd', 'e', 'r', 'clock', 'b', 'z', 'q', 'u', 'v'], rest: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  params: [...CORAL_RUNNER.params,
    { name: 'Db', value: 0.24, min: 0, max: 0.24 }, { name: 'kb', value: 0.0025, min: 0, max: 0.1 },
    { name: 'b0', value: 0.58, min: 0, max: 1 }, { name: 'b1', value: 0.64, min: 0, max: 1 }, { name: 'qa', value: 0.002, min: 0, max: 0.2 }, { name: 'Dq', value: 0.0036, min: 0, max: 0.24 },
    { name: 'qd', value: 0.0001, min: 0, max: 0.001 }, { name: 'qs', value: 0.0004, min: 0, max: 0.002 }, { name: 'ke', value: 0.2, min: 0, max: 1 }, { name: 'ue', value: 0.04, min: 0, max: 1 }, { name: 'qth', value: 1, min: 0, max: 5 }, { name: 'qoff', value: 0.2, min: 0, max: 5 },
    { name: 'zi', value: 0.2, min: 0, max: 1 }, { name: 'burn', value: 0.003, min: 0, max: 0.05 },
    { name: 'amp', value: 0.18, min: 0, max: 1 }, { name: 'omega', value: 0.1047, min: 0.01, max: 1 }, { name: 'c2', value: 0.3, min: 0, max: 0.45 },
    { name: 'sponge', value: 0.002, min: 0, max: 1 }, { name: 'wd', value: 0.05, min: 0, max: 1 },
    { name: 'kw', value: 1, min: 0, max: 10 }, { name: 'uk', value: 0.1, min: 0, max: 1 }, { name: 'kz', value: 0.02, min: 0, max: 5 },
    { name: 'ui', value: 0.05, min: 0, max: 1 }, { name: 'calm', value: 0, min: 0, max: 1 }],
  paramHints: {
    ...CORAL_RUNNER.paramHints,
    b0: 'charge builds where the coral\'s blur b is over this (its forks)...', b1: '...and fastest over this', qa: 'how much charge a passing pulse leaves',
    Dq: 'how far the charge spreads (gathering it in the forks\' middles)', qd: 'how fast charge leaks away', qs: 'how fast forks charge by themselves (so the strongest fire with no pulse to start them)',
    ke: 'how hard ripples kick the coral into a pulse...', ue: '...where they\'re over this',
    qth: 'a spark fires where the charge reaches this', qoff: '...and goes out when it\'s burnt the charge down to this',
    burn: 'how fast a lit spark burns its charge (slower, it rings longer)', amp: 'how hard sparks ring',
    wd: 'how hard the coral damps the ripples crossing it', kw: 'how fast strong ripples eat the coral', uk: 'ripples over this eat the coral; under it, not at all',
    kz: 'how fast a lit spark burns away the coral under it', ui: 'a spark can\'t light where ripples are over this',
    calm: 'no sparks, and no eating, here', sponge: 'damps the ripples',
  },
  formula: `delta_c = Dc*laplacian_c - c*d*d + F*(1.0 - c);
// the coral, eaten (implicitly) where the ripples are strong (all or nothing), and under a lit spark
delta_d = Dd*laplacian_d + c*d*d - (F + k)*d + (d/(1.0 + timestep*(1.0 - calm)*(kw*smoothstep(uk*uk, 2.0*uk*uk, u*u) + kz*z)) - d)/timestep;
delta_e = ${CS_M}*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + pace*step(0.97, clock/period - floor(clock/period)) + ke*smoothstep(ue*ue, 4.0*ue*ue, u*u)) - (1.0 - ${CS_M})*e;
delta_r = ${CS_M}*eps*(e - gr*r) - (1.0 - ${CS_M})*r;
delta_clock = 1.0;
// the coral blurred: high at its forks
delta_b = Db*laplacian_b + kb*(${CS_M} - b);
// charge: building slowly by itself where the coral branches, faster as pulses pass, spreading a little, burnt by a
// lit spark
delta_q = Dq*laplacian_q + (1.0 - calm)*(qs + qa*max(e, 0.0))*smoothstep(b0, b1, b) - qd*q - burn*z;
// sparks: lit where the charge is full and no ripples are about, all the way on once lit (bistable), out when it's
// burnt the charge down to qoff
delta_z = (1.0 - calm)*zi*step(qth, q)*step(u*u, ui*ui)*(1.0 - z) + 0.2*z*(1.0 - z)*(z - 0.3) - 0.05*z*step(q, qoff);
// the ripples, rung by the sparks, damped by the sponge and the coral (wd), implicitly
delta_v = ((v + timestep*(c2*laplacian_u + amp*z*sin(omega*clock)))/(1.0 + timestep*(sponge + wd*smoothstep(lo, hi, d))) - v)/timestep;
delta_u = (v + timestep*(c2*laplacian_u + amp*z*sin(omega*clock)))/(1.0 + timestep*(sponge + wd*smoothstep(lo, hi, d))) - sponge*u;`,
  // (no pacemaker: the strongest forks charge up and fire by themselves, and their sparks start the pulses)
  initial: CORAL_RUNNER.initial!.filter((o) => o.chem !== 'pace'),
  view: (() => {
    const v = CORAL_SPARKS.view!;
    return { ...v, stepsPerFrame: 20, custom: v.custom!.map((c, i) => (i === 7 ? { on: true, low: 0, high: 1, power: 1, color: [1, 0.55, 0.1] as [number, number, number] } : c)) };
  })(),
};

/** Coral sparks 3: Coral sparks 2 with ripples the coral steers. They're slower in the coral (wc) and where it's dense
 *  (its blur b, wb), so they bend, smoothly, towards it, and the coral holds them back a little (wp, under omega² so they
 *  still get in), so they partly bounce off it; slower all round (c2 0.15, omega 0.074 for the same spacing), a little
 *  less damped (wd 0.035, sponge 0.0015). Ripples wash away charge (qw) where no spark's lit, so a ringing spark drains
 *  the forks round it rather than setting them all off. */
const CS3_C = 'c2*max(1.0 - wc*smoothstep(lo, hi, d) - wb*b, 0.1)*laplacian_u - wp*smoothstep(lo, hi, d)*u';
export const CORAL_SPARKS_3: RuleDef = {
  ...CORAL_SPARKS_2,
  name: 'Coral sparks 3 (ripples the coral steers)',
  description: CORAL_SPARKS_2.description.replace('ringing out ripples (blue) ', 'ringing out ripples (blue), which the coral slows and bends, ')
    + ' Ripples wash away charge that hasn\'t fired yet.',
  params: [...CORAL_SPARKS_2.params.map((p) => ({ omega: 0.074, c2: 0.15, wd: 0.035, sponge: 0.0015 } as Record<string, number>)[p.name] !== undefined
    ? { ...p, value: ({ omega: 0.074, c2: 0.15, wd: 0.035, sponge: 0.0015 } as Record<string, number>)[p.name] } : p),
    { name: 'wc', value: 0.4, min: 0, max: 0.9 }, { name: 'wb', value: 0.6, min: 0, max: 1.4 }, { name: 'wp', value: 0.006, min: 0, max: 0.1 },
    { name: 'qw', value: 0.05, min: 0, max: 1 }],
  paramHints: {
    ...CORAL_SPARKS_2.paramHints,
    wc: 'how much slower the ripples are in the coral (they bend at its edges)',
    wb: 'how much slower the ripples are where the coral\'s dense (its blur b): they bend smoothly towards it',
    wp: 'how hard the coral holds the ripples back (they bounce off it; over ~0.011 they hardly get in)',
    qw: 'how fast ripples wash away charge (not a lit spark\'s)',
  },
  formula: CORAL_SPARKS_2.formula
    .replace('- qd*q - burn*z;', '- qd*q - burn*z + (q/(1.0 + timestep*qw*(1.0 - z)*u*u) - q)/timestep;')
    .replace('spreading a little, burnt by a\n// lit spark', 'spreading a little, washed away\n// by ripples (qw, implicitly) where no spark\'s lit, burnt by a lit spark')
    .replace('// the ripples, rung by the sparks, damped by the sponge and the coral (wd), implicitly',
      '// the ripples, rung by the sparks, slower in the coral (wc) and where it\'s dense (its blur b, wb), so they bend, and\n// held back in it (wp), so they partly bounce off it; damped by the sponge and the coral (wd), implicitly')
    .replaceAll('c2*laplacian_u', CS3_C),
};

/** Coral sparks 4: Coral sparks 3 with really slow ripples (c2 0.05, omega 0.05, spaced much as before) that the coral
 *  damps less (wd 0.02), so they get through a wall or two, and that eat the coral only where they hit its wall head-on:
 *  the cosine between their energy's flow (-v grad u) and grad d, over ha (0.8, within ~35°), so oblique ripples leave it be and
 *  channels are bored out along the rays from each spark. Ripples in a hole hold back the coral creeping into it (hold,
 *  where d is still low, so it doesn't eat what's there), so the hole lasts while they do. */
// (wp under omega² = 0.0025, or the coral turns them all back)
// (and they ring gentler: slow ripples pile up higher)
const CS4_SET: Record<string, number> = { c2: 0.05, omega: 0.05, wd: 0.02, kw: 6, wp: 0.001, amp: 0.08 };
export const CORAL_SPARKS_4: RuleDef = {
  ...CORAL_SPARKS_3,
  name: 'Coral sparks 4 (slow ripples that bore channels)',
  description: CORAL_SPARKS_3.description.replace('Strong ripples eat the coral,', 'Strong ripples, slow ones here, eat the coral where they hit its walls head-on, boring channels out from the sparks, and while there are ripples in a hole the coral can\'t grow back into it;')
    .replace(' Ripples wash away', ' They wash away'),
  params: [...CORAL_SPARKS_3.params.map((p) => (CS4_SET[p.name] !== undefined ? { ...p, value: CS4_SET[p.name] } : p)),
    { name: 'ha', value: 0.8, min: -1, max: 1 },
    { name: 'hold', value: 0.8, min: 0, max: 1 }, { name: 'ug', value: 0.03, min: 0, max: 1 }],
  paramHints: { ...CORAL_SPARKS_3.paramHints,
    hold: 'how hard ripples in a hole hold back the coral growing into it', ug: '...where they\'re over this',
    ha: 'a ripple eats a wall only if it hits it this head-on (the cosine of its angle: 0.8 within ~35°; 1 straight on only; -1 any way)' },
  formula: CORAL_SPARKS_3.formula
    .replace('// the coral, eaten (implicitly) where the ripples are strong (all or nothing), and under a lit spark\n',
      `// which way the ripples' energy flows (-v grad u) against the coral's wall (grad d): hit, the cosine between them
// where they're flowing into it (0 flowing out, or along it)
float gux = sample_u(1.0, 0.0) - sample_u(-1.0, 0.0);
float guy = sample_u(0.0, 1.0) - sample_u(0.0, -1.0);
float gdx = sample_d(1.0, 0.0) - sample_d(-1.0, 0.0);
float gdy = sample_d(0.0, 1.0) - sample_d(0.0, -1.0);
float hit = max(-v*(gux*gdx + guy*gdy), 0.0)/(abs(v)*sqrt((gux*gux + guy*guy)*(gdx*gdx + gdy*gdy)) + 1e-9);
// the coral, eaten (implicitly) where the ripples are strong (all or nothing) and hit its wall head-on, and under a lit
// spark
`)
    .replace('kw*smoothstep(uk*uk, 2.0*uk*uk, u*u)', 'kw*smoothstep(uk*uk, 2.0*uk*uk, u*u)*smoothstep(ha, 1.0, hit)')
    // (ripples in a hole hold back the coral creeping in, where d is still low, so the hole lasts while they do)
    .replace('delta_d = Dd*laplacian_d + c*d*d', 'delta_d = Dd*laplacian_d + c*d*d*(1.0 - hold*smoothstep(0.25*ug*ug, ug*ug, u*u)*(1.0 - smoothstep(0.05, 0.15, d)))'),
};

/** Coral sparks 5: Coral sparks 4 with fuses. Ripples hitting the coral's walls head-on (hit over ha) and strong enough
 *  (|u| over ue2) start a second kind of pulse on it (e2, green, with its own recovery r2), which eats the coral behind
 *  it as it goes (where r2 has built up, k2), a fuse burning along the wall. It only runs where there's ripple energy
 *  (w, u² averaged over ~50 steps, over w0), so it fizzles out at the edge of a spark's ripples rather than burning the
 *  whole coral. The ripples don't eat the coral themselves (kw 0): the fuses do, from the sparks' holes out, raggedly.
 *  (Lab: with kw 3 too, the ripples had eaten the walls at the holes' rims before fuses could run along them.) */
const CS5_W = 'smoothstep(w0, 2.0*w0, w)';
export const CORAL_SPARKS_5: RuleDef = {
  ...CORAL_SPARKS_4,
  name: 'Coral sparks 5 (ripples light fuses)',
  description: CORAL_SPARKS_4.description.replace('Strong ripples, slow ones here, eat the coral where they hit its walls head-on, boring channels out from the sparks,', 'The ripples, slow ones here, don\'t eat the coral: where they hit its walls head-on they light fuses (green), a second kind of pulse that runs along the coral eating it behind it while there are ripples about to keep it going,'),
  reagents: [...CORAL_SPARKS_4.reagents, 'e2', 'r2', 'w'], rest: [...CORAL_SPARKS_4.rest, 0, 0, 0],
  seed: [...CORAL_SPARKS_4.seed, null, null, null], seedNoise: [...CORAL_SPARKS_4.seedNoise, 0, 0, 0],
  // (the ripples don't eat the coral themselves, kw 0: the fuses do it)
  params: [...CORAL_SPARKS_4.params.map((p) => (p.name === 'kw' ? { ...p, value: 0 } : p)),
    { name: 'ue2', value: 0.04, min: 0, max: 1 }, { name: 'k2t', value: 0.5, min: 0, max: 1 }, { name: 'k2', value: 0.2, min: 0, max: 1 },
    { name: 'w0', value: 0.0002, min: 0, max: 0.1 }, { name: 'fz', value: 0.01, min: 0, max: 1 }],
  paramHints: {
    ...CORAL_SPARKS_4.paramHints,
    ue2: 'ripples over this, hitting a wall head-on, light a fuse', k2t: 'how hard they kick it',
    k2: 'how fast a fuse eats the coral behind it', w0: 'fuses only run where the ripples\' energy (w) is over this', fz: 'how fast a fuse fizzles out where there are no ripples',
  },
  formula: CORAL_SPARKS_4.formula
    .replace('*smoothstep(ha, 1.0, hit) + kz*z)', '*smoothstep(ha, 1.0, hit) + kz*z + k2*smoothstep(0.02, 0.06, r2))')
    .replace('and hit its wall head-on, and under a lit\n// spark', 'and hit its wall head-on, under a lit\n// spark, and behind a fuse')
    + `
// fuses: a second kind of pulse on the coral, lit where ripples hit its wall head-on, running only where there's
// ripple energy (w), fading (implicitly: explicit, with its diffusion it made a growing checkerboard) where there's
// none; the kick tops out at 1
delta_e2 = ${CS_M}*(D_e*laplacian_e2 + ce*${CS5_W}*(e2*(1.0 - e2)*(e2 - ea) - r2)  + k2t*smoothstep(ha, 1.0, hit)*smoothstep(ue2*ue2, 4.0*ue2*ue2, u*u)*(1.0 - e2)) - (1.0 - ${CS_M})*e2
  + (e2/(1.0 + timestep*fz*(1.0 - ${CS5_W})) - e2)/timestep;
delta_r2 = ${CS_M}*eps*(e2 - gr*r2) - (1.0 - ${CS_M})*r2;
delta_w = 0.02*(u*u - w);`,
  view: (() => {
    const v = CORAL_SPARKS_4.view!;
    const ch = (high: number, color: [number, number, number]) => ({ on: true, low: 0, high, power: 1, color });
    return { ...v, custom: [...v.custom!, ch(1, [0.3, 1, 0.4]), ch(0.35, [0.08, 0.3, 0.12]), { ...ch(1, [0.5, 0.5, 0.5]), on: false }] };
  })(),
};

/** Coral sparks 6: Coral sparks 5 with fuses that run on along the walls past the ripples. A fuse carries a life (fl):
 *  ripples lighting one set it full, and each cell a fuse reaches takes the most life of the lit cells next to it, less
 *  fd, so a fuse runs ~ln(0.15)/ln(1 - fd) cells (fd 0.01, ~190) down the coral from where it was lit, eating it behind
 *  it, and branches at forks, before it fizzles out (its excitability gated by its life rather than by ripple energy w,
 *  which is gone, with w0). Lab, 36000 steps: fd 0.02 cleared half the field (coral down to ~48k cells, 17 sparks);
 *  fd 0.05 cuts holes ~100-150 across, the coral swinging between ~84k and ~130k, 186 sparks. Dan liked 0.01 best (it
 *  sometimes nearly wipes the coral out, but it comes back). */
const CS6_G = 'smoothstep(0.1, 0.2, fl)';
const CS6_EX = (o: string) => `sample_fl(${o})*smoothstep(0.2, 0.5, sample_e2(${o}))`;
export const CORAL_SPARKS_6: RuleDef = {
  ...CORAL_SPARKS_5,
  name: 'Coral sparks 6 (fuses that run down the walls)',
  description: CORAL_SPARKS_5.description.replace('while there are ripples about to keep it going,', 'on down the walls past the ripples, branching at forks, until it\'s run out of life (fd),'),
  reagents: CORAL_SPARKS_5.reagents.map((r) => (r === 'w' ? 'fl' : r)),
  params: [...CORAL_SPARKS_5.params.filter((p) => p.name !== 'w0'), { name: 'fd', value: 0.01, min: 0.001, max: 0.2 }],
  paramHints: { ...CORAL_SPARKS_5.paramHints, fd: 'how much life a fuse loses each cell it runs (lower, it runs further down the walls: ~ln(0.15)/ln(1 - fd) cells)',
    fz: 'how fast a fuse fizzles out once it\'s out of life' },
  formula: CORAL_SPARKS_5.formula
    .replaceAll(CS5_W, CS6_G)
    .replace('running only where there\'s\n// ripple energy (w), fading (implicitly: explicit, with its diffusion it made a growing checkerboard) where there\'s\n// none;',
      'running on its life (fl),\n// fading (implicitly: explicit, with its diffusion it made a growing checkerboard) once that\'s gone;')
    .replace('delta_w = 0.02*(u*u - w);', `// a fuse's life: full where ripples light it, and each cell it reaches takes the most of its lit neighbours', less fd;
// fading (implicitly) where it isn't lit
float lm = (1.0 - fd)*max(max(${CS6_EX('1.0, 0.0')}, ${CS6_EX('-1.0, 0.0')}), max(${CS6_EX('0.0, 1.0')}, ${CS6_EX('0.0, -1.0')}));
delta_fl = ${CS_M}*(0.5*max(lm - fl, 0.0) + 0.5*smoothstep(ha, 1.0, hit)*smoothstep(ue2*ue2, 4.0*ue2*ue2, u*u)*(1.0 - fl)) - (1.0 - ${CS_M})*fl
  + (fl/(1.0 + timestep*0.02*(1.0 - smoothstep(0.2, 0.5, e2))) - fl)/timestep;`),
};

/** Coral sparks 7: Coral sparks 6 with a coral the charge and the pulses shape. Charge (q, amber) raises the coral's k
 *  (kq*q), breaking its maze up into worms and then dots where it's strong (a k scan at F 0.0545: maze at 0.062, worms at
 *  0.064-0.065, dots at 0.066); as that thins the coral there, and so the charge, sparks fire at less charge (qth 0.7)
 *  and weaker ripples set off pulses and fuses (ue, ue2 0.025). A passing pulse makes the coral grow a little faster
 *  under it (pg), so the wall swells as it goes, and a pulse and its recovery behind it shield the wall from being eaten
 *  (ps), by the fuses, the ripples and sparks alike. Charge over qc nudges the wall it's on (kc), so a charged fork sets
 *  off pulses by itself, which charge it more (Dan, in-app: charged forks but no pulses). kq 0.001 (Dan: subtler; 0.004
 *  broke the coral up too much). Lab, 30000 steps, to find what turned it all to lit curly worms: not kq (worms with kq 0)
 *  but pg (0.05: worms; 0: the maze), kc 0.005 wiping it out, and qth 0.7 / ue, ue2 0.025 sparking ~9x as often as
 *  Coral sparks 6; so pg and kc are 0, the sparking as in 6, kq 0.0005. (Lab: the coral finer where the charge is, its diffusion over
 *  1 + q, stopped the sparks: the forks, which the charge needs, evened out; pg 0.3 let the coral run away, filling the
 *  field.) */
const CS7_SET: Record<string, number> = {};
export const CORAL_SPARKS_7: RuleDef = {
  ...CORAL_SPARKS_6,
  name: 'Coral sparks 7 (charge breaks the coral into dots)',
  description: CORAL_SPARKS_6.description + ' Where the charge is strong the coral breaks up into worms and dots; it swells a little as a pulse runs along it, and a pulse shields the wall it\'s on from being eaten.',
  params: [...CORAL_SPARKS_6.params.map((p) => (CS7_SET[p.name] !== undefined ? { ...p, value: CS7_SET[p.name] } : p)),
    { name: 'kq', value: 0.0005, min: 0, max: 0.02 }, { name: 'qk', value: 0.4, min: 0, max: 2 },
    { name: 'kc', value: 0, min: 0, max: 0.1 }, { name: 'qc', value: 0.2, min: 0, max: 2 }, { name: 'pg', value: 0, min: 0, max: 1 }, { name: 'ps', value: 0.7, min: 0, max: 1 }],
  paramHints: { ...CORAL_SPARKS_6.paramHints,
    kq: 'how much strong charge raises the coral\'s k (0.0005: a touch thinner; 0.004: dots; it\'s a maze up to ~0.063 and dies over ~0.067)',
    kc: 'how hard charge nudges the wall it\'s on (a charged fork sets off pulses by itself; 0.005 wiped the coral out)...', qc: '...where it\'s over this',
    qk: 'charge starts raising k over this, all of kq by qk + 0.4 (lower, and the forks break up before they can fire)',
    pg: 'how much faster the coral grows under a passing pulse (it swells; even 0.05 feeds itself: lit walls grow, fat walls stay lit, till it\'s all lit curly worms)',
    ps: 'how much a pulse (and its recovery) shields the wall it\'s on from being eaten' },
  formula: CORAL_SPARKS_6.formula
    .replace('delta_d = Dd*laplacian_d + c*d*d*(1.0 - hold', 'delta_d = Dd*laplacian_d + c*d*d*(1.0 + pg*max(e, 0.0))*(1.0 - hold')
    .replace('- (F + k)*d', '- (F + k + kq*smoothstep(qk, qk + 0.4, q))*d')
    .replace('timestep*(1.0 - calm)*(kw', 'timestep*(1.0 - calm)*(1.0 - ps*smoothstep(0.1, 0.3, e + r))*(kw')
    // (charge nudges the wall it's on, so a charged fork sets off pulses by itself)
    .replace('ke*smoothstep(ue*ue, 4.0*ue*ue, u*u))', 'ke*smoothstep(ue*ue, 4.0*ue*ue, u*u) + kc*smoothstep(qc, qc + 0.2, q)*(1.0 - e))')
    .replace('spark, and behind a fuse', 'spark, and behind a fuse; less where a pulse is (ps); growing\n// faster under a pulse (pg), and broken up into dots where the charge is strong (kq)'),
};

/** Coral sparks 8 and 9: Coral sparks 7 with its coral (and only its coral) scaled by cs: its reactions slowed by cs², so
 *  the Gray-Scott pattern is cs times the size in the same regime (a pattern's scale goes with the square root of
 *  diffusion over reaction rate; the diffusions can't go up, being near the explicit limit), and its blur's relaxation
 *  (kb) with it, so b still finds its forks. The ripples, pulses and fuses are as they were: on big coral (8, cs 1.5) a
 *  few fat channels, on fine coral (9, cs 0.7) a dense maze. */
const csScaled = (cs: number, name: string, what: string): RuleDef => ({
  ...CORAL_SPARKS_7,
  name,
  description: CORAL_SPARKS_7.description + ` Here the coral is ${what}.`,
  params: [...CORAL_SPARKS_7.params, { name: 'cs', value: cs, min: 0.5, max: 2 }],
  paramHints: { ...CORAL_SPARKS_7.paramHints, cs: 'how big the coral is (its reactions slowed by cs², the ripples and pulses left as they are)' },
  formula: '// the coral\'s reactions slowed by cs² (so it\'s cs times the size), and its blur with them\nfloat cr = 1.0/(cs*cs);\n'
    + CORAL_SPARKS_7.formula
      .replace('delta_c = Dc*laplacian_c - c*d*d + F*(1.0 - c);', 'delta_c = Dc*laplacian_c + cr*(F*(1.0 - c) - c*d*d);')
      .replace('delta_d = Dd*laplacian_d + c*d*d*', 'delta_d = Dd*laplacian_d + cr*c*d*d*')
      .replace('- (F + k + kq*', '- cr*(F + k + kq*')
      .replace('delta_b = Db*laplacian_b + kb*(', 'delta_b = Db*laplacian_b + cr*kb*('),
});
export const CORAL_SPARKS_8 = csScaled(1.5, 'Coral sparks 8 (big coral)', 'one and a half times the size: fewer, fatter channels');
// (fine coral's charge lowers k, fattening its walls a touch: raising it made the coral go wavy where it was charged)
const CS9 = csScaled(0.7, 'Coral sparks 9 (fine coral)', 'finer: a dense maze');
export const CORAL_SPARKS_9: RuleDef = { ...CS9, params: CS9.params.map((p) => (p.name === 'kq' ? { ...p, value: -0.0005, min: -0.01 } : p)),
  paramHints: { ...CS9.paramHints, kq: 'how much strong charge shifts the coral\'s k (here down, fattening the walls a touch; up, it goes wavy)' } };

/** Coral sparks 10: Coral sparks 7 inside out (inv 1): the pulses, charge, sparks and fuses run in the gaps between the
 *  coral's walls rather than on them, and a fuse eats the walls within 3 cells of its tail (r2 there; its own cells have
 *  no coral to eat), so it widens the gap it runs down. Only gaps count: where there's coral about (cb, the coral
 *  blurred, over ~0.2), not the bare field. (Lab, without that: the empty field all charged and sparked, and ate the
 *  seed coral at once.) */
const CS10_R2 = 'max(max(max(sample_r2(3.0, 0.0), sample_r2(-3.0, 0.0)), max(sample_r2(0.0, 3.0), sample_r2(0.0, -3.0))), r2)';
const CS10_M = '(abs(inv - smoothstep(lo, hi, d))*(1.0 - inv*(1.0 - smoothstep(0.15, 0.3, cb))))';
export const CORAL_SPARKS_10: RuleDef = {
  ...CORAL_SPARKS_7,
  name: 'Coral sparks 10 (pulses between the walls)',
  description: 'Coral sparks 7 inside out: the pulses, charge, sparks and fuses (green) all run in the gaps between the coral\'s walls, and the fuses eat the walls beside them, widening the gaps they run down. '
    + CORAL_SPARKS_7.description,
  reagents: [...CORAL_SPARKS_7.reagents, 'cb'], rest: [...CORAL_SPARKS_7.rest, 0],
  seed: [...CORAL_SPARKS_7.seed, null], seedNoise: [...CORAL_SPARKS_7.seedNoise, 0],
  params: CORAL_SPARKS_7.params.map((p) => (p.name === 'inv' ? { ...p, value: 1 } : p)),
  formula: '// a fuse\'s tail (r2) within 3 cells: it eats the walls beside the gap it runs down\nfloat r2n = ' + CS10_R2 + ';\n'
    + CORAL_SPARKS_7.formula.replace('k2*smoothstep(0.02, 0.06, r2)', 'k2*smoothstep(0.02, 0.06, r2n)')
      .replaceAll('abs(inv - smoothstep(lo, hi, d))', CS10_M)
    + '\n// the coral blurred: the gaps only count where there\'s coral about\ndelta_cb = Db*laplacian_cb + kb*(smoothstep(lo, hi, d) - cb);',
  view: (() => {
    const v = CORAL_SPARKS_7.view!;
    return { ...v, custom: [...v.custom!, { on: false, low: 0, high: 1, power: 1, color: [0.5, 0.5, 0.5] as [number, number, number] }] };
  })(),
};

/** Coral sparks 11: Coral sparks 7 with healing fuses. Where a fuse is about to fizzle out (lit, its life fl under ~0.3),
 *  it lights a healer (e3, purple) in the gap beside it: the channel it's just cut. The healer runs back down it, and
 *  into the gaps round it, with its own life (f3, losing fd3 a cell), seeding coral behind it (kh, where its recovery r3
 *  has built up), so cuts are stitched back up from where they stopped, in a line. */
const CS11_M3 = '(1.0 - smoothstep(lo, hi, d))';
const CS11_N = (o: string) => `sample_e2(${o})*(1.0 - smoothstep(0.2, 0.35, sample_fl(${o})))`;
const CS11_X = (o: string) => `sample_f3(${o})*smoothstep(0.2, 0.5, sample_e3(${o}))`;
export const CORAL_SPARKS_11: RuleDef = {
  ...CORAL_SPARKS_7,
  name: 'Coral sparks 11 (healing fuses)',
  description: CORAL_SPARKS_7.description + ' Where a fuse fizzles out it lights a healer (purple), which runs back down the channel it cut, growing coral behind it: cuts stitched back up.',
  reagents: [...CORAL_SPARKS_7.reagents, 'e3', 'r3', 'f3'], rest: [...CORAL_SPARKS_7.rest, 0, 0, 0],
  seed: [...CORAL_SPARKS_7.seed, null, null, null], seedNoise: [...CORAL_SPARKS_7.seedNoise, 0, 0, 0],
  params: [...CORAL_SPARKS_7.params,
    { name: 'k3t', value: 0.5, min: 0, max: 1 }, { name: 'fd3', value: 0.02, min: 0.001, max: 0.2 }, { name: 'kh', value: 0.05, min: 0, max: 0.5 }],
  paramHints: { ...CORAL_SPARKS_7.paramHints,
    k3t: 'how hard a fizzling fuse lights a healer', fd3: 'how much life a healer loses each cell (lower, it heals further)',
    kh: 'how fast a healer seeds coral behind it' },
  formula: CORAL_SPARKS_7.formula
    .replace('k2*smoothstep(0.02, 0.06, r2))) - d)/timestep;', `k2*smoothstep(0.02, 0.06, r2))) - d)/timestep
  + kh*smoothstep(0.02, 0.06, r3)*max(0.3 - d, 0.0);`)
    .replace('spark, and behind a fuse;', 'spark, and behind a fuse; seeded behind a healer (kh);')
    + `
// healers: a third kind of pulse, in the gaps, lit beside a fuse that's fizzling out (lit, its life low), running on its
// own life (f3), fading (implicitly) once that's gone
float hk = max(max(${CS11_N('1.0, 0.0')}, ${CS11_N('-1.0, 0.0')}), max(${CS11_N('0.0, 1.0')}, ${CS11_N('0.0, -1.0')}));
delta_e3 = ${CS11_M3}*(D_e*laplacian_e3 + ce*smoothstep(0.1, 0.2, f3)*(e3*(1.0 - e3)*(e3 - ea) - r3) + k3t*smoothstep(0.3, 0.6, hk)*(1.0 - e3)) - (1.0 - ${CS11_M3})*e3
  + (e3/(1.0 + timestep*fz*(1.0 - smoothstep(0.1, 0.2, f3))) - e3)/timestep;
delta_r3 = ${CS11_M3}*eps*(e3 - gr*r3) - (1.0 - ${CS11_M3})*r3;
// a healer's life: full where it's lit, each cell it reaches taking the most of its lit neighbours', less fd3
float lm3 = (1.0 - fd3)*max(max(${CS11_X('1.0, 0.0')}, ${CS11_X('-1.0, 0.0')}), max(${CS11_X('0.0, 1.0')}, ${CS11_X('0.0, -1.0')}));
delta_f3 = ${CS11_M3}*(0.5*max(lm3 - f3, 0.0) + 0.5*smoothstep(0.3, 0.6, hk)*(1.0 - f3)) - (1.0 - ${CS11_M3})*f3
  + (f3/(1.0 + timestep*0.02*(1.0 - smoothstep(0.2, 0.5, e3))) - f3)/timestep;`,
  view: (() => {
    const v = CORAL_SPARKS_7.view!;
    const ch = (high: number, color: [number, number, number]) => ({ on: true, low: 0, high, power: 1, color });
    return { ...v, custom: [...v.custom!, ch(1, [0.75, 0.35, 1]), ch(0.35, [0.25, 0.1, 0.35]), { ...ch(1, [0.5, 0.5, 0.5]), on: false }] };
  })(),
};

/** Coral sparks 12: Coral sparks 7 with quick, gentle ripples that carry: twice as fast (c2 0.15, omega 0.074 for the same
 *  spacing), damped far less (wd 0.008, sponge 0.0008), rung softer (amp 0.05), so they cross much of the field and
 *  light fuses far from their spark. */
const CS12_SET: Record<string, number> = { c2: 0.15, omega: 0.074, wd: 0.008, sponge: 0.0008, amp: 0.05 };
export const CORAL_SPARKS_12: RuleDef = {
  ...CORAL_SPARKS_7,
  name: 'Coral sparks 12 (ripples that carry)',
  description: CORAL_SPARKS_7.description + ' Here the ripples are quicker and gentler, and carry much further, lighting fuses far from their spark.',
  params: CORAL_SPARKS_7.params.map((p) => (CS12_SET[p.name] !== undefined ? { ...p, value: CS12_SET[p.name] } : p)),
};

// (Coral sparks 15's short, hard healers, which 13 and 14 have too)
const CS15_SET: Record<string, number> = { fd3: 0.08, kh: 0.2 };

/** Coral sparks 13: Coral sparks 11 with scars. Coral a healer grows is hardened (h, laid down behind it, kh2, fading over
 *  ~2000 steps, hd) and half shielded from being eaten (hs), so healed seams outlast the coral round them and later fuses
 *  run round them: the coral keeps a memory of where it's been cut and healed. Its healers are 15's, short and hard.
 *  (Dan, at first, with 11's long healers, hs 0.9 and scars lasting ~10000 steps: it took over.) */
export const CORAL_SPARKS_13: RuleDef = {
  ...CORAL_SPARKS_11,
  name: 'Coral sparks 13 (healed scars)',
  description: CORAL_SPARKS_11.description + ' The coral they grow is scarred (pale blue), hardened against being eaten for a while, so healed seams outlast the coral round them.',
  reagents: [...CORAL_SPARKS_11.reagents, 'h'], rest: [...CORAL_SPARKS_11.rest, 0],
  seed: [...CORAL_SPARKS_11.seed, null], seedNoise: [...CORAL_SPARKS_11.seedNoise, 0],
  params: [...CORAL_SPARKS_11.params.map((p) => (CS15_SET[p.name] !== undefined ? { ...p, value: CS15_SET[p.name] } : p)),
    { name: 'kh2', value: 0.05, min: 0, max: 0.5 }, { name: 'hd', value: 0.0005, min: 0, max: 0.01 }, { name: 'hs', value: 0.5, min: 0, max: 1 }],
  paramHints: { ...CORAL_SPARKS_11.paramHints,
    kh2: 'how fast a healer scars (hardens) the coral it grows', hd: 'how fast scars fade', hs: 'how much a scar shields the coral from being eaten' },
  formula: CORAL_SPARKS_11.formula
    .replace('(1.0 - ps*smoothstep(0.1, 0.3, e + r))*(kw', '(1.0 - ps*smoothstep(0.1, 0.3, e + r))*(1.0 - hs*h)*(kw')
    .replace('seeded behind a healer (kh);', 'seeded behind a healer (kh); less where it\'s scarred (hs);')
    + '\n// scars: laid down behind a healer, fading slowly\ndelta_h = kh2*smoothstep(0.02, 0.06, r3)*(1.0 - h) - hd*h;',
  view: (() => {
    const v = CORAL_SPARKS_11.view!;
    return { ...v, custom: [...v.custom!, { on: true, low: 0, high: 1, power: 1, color: [0.35, 0.65, 0.8] as [number, number, number] }] };
  })(),
};

/** Coral sparks 14: Coral sparks 11 with healers lit by the ripples' weak outer fringe (|u| between uh and ~2.8 uh) in the
 *  gaps, rather than by fizzling fuses, so regrowth trails the ripple fronts out from each spark, in arcs. Its healers
 *  are 15's, short and hard (Dan, with 11's long ones: it took over, though it soon made a new maze). */
export const CORAL_SPARKS_14: RuleDef = {
  ...CORAL_SPARKS_11,
  name: 'Coral sparks 14 (healing rings)',
  description: CORAL_SPARKS_11.description.replace('Where a fuse fizzles out it lights a healer (purple), which runs back down the channel it cut, growing coral behind it: cuts stitched back up.',
    'The ripples\' weak outer fringes light healers (purple) in the gaps, which run on behind them growing coral: arcs of regrowth trailing the ripples.'),
  params: [...CORAL_SPARKS_11.params.map((p) => (CS15_SET[p.name] !== undefined ? { ...p, value: CS15_SET[p.name] } : p)), { name: 'uh', value: 0.02, min: 0, max: 0.5 }],
  paramHints: { ...CORAL_SPARKS_11.paramHints, uh: 'ripples a little over this (but not much: their fringe) light healers', k3t: 'how hard the ripples light a healer' },
  formula: CORAL_SPARKS_11.formula
    .replace(/float hk = [^\n]*\n/, 'float hk = smoothstep(uh*uh, 2.0*uh*uh, u*u)*(1.0 - smoothstep(4.0*uh*uh, 8.0*uh*uh, u*u));\n')
    .replace('lit beside a fuse that\'s fizzling out (lit, its life low)', 'lit by the ripples\' weak fringe (hk)'),
};

/** Coral sparks 15: Coral sparks 11 with short, hard healers: they lose a lot of life a cell (fd3 0.08, ~20 cells) but
 *  seed coral hard (kh 0.2), so they stitch the ends of cuts rather than flooding the gaps. */
export const CORAL_SPARKS_15: RuleDef = {
  ...CORAL_SPARKS_11,
  name: 'Coral sparks 15 (stitches)',
  description: CORAL_SPARKS_11.description.replace('cuts stitched back up.', 'short and hard, they stitch the ends of the cuts.'),
  params: CORAL_SPARKS_11.params.map((p) => (CS15_SET[p.name] !== undefined ? { ...p, value: CS15_SET[p.name] } : p)),
};

/**
 * KSE spirals: the fuzzer's f13775 (Kuramoto–Sivashinsky in a fluid that follows it, Dan's pick 2026-12-04: its start
 * looked really cool, bubbly cells eating into calm ground, but then the cells took everything) carried on a slow
 * Barkley medium, so that start comes round again and again. h is excited in waves that curl into spirals (R its
 * recovery: h(1 − h)(h − (R + b)/a)/ε, slowed by sb). The KSE's wrinkling term −ka·kf·∇²u has kf = g0 + (k1 − g0)·h: in
 * a wave the cells grow, a little stronger than plain (k1 1.2), and between waves kf is negative, so it smooths them
 * away, and u is let back to flat (dq). The fluid (vor, stirred by u's slopes across its flow) carries u as before.
 * Its ∇² and ∇⁴ are written out as stencils (the fluid's flow takes the FFT); c is u less its local average, shown so
 * the cells stay crisp however far u's level wanders.
 */
const KSS_STENCILS = [
  'float lap_u = (4.0*(sample_u(1.0, 0.0) + sample_u(-1.0, 0.0) + sample_u(0.0, 1.0) + sample_u(0.0, -1.0)) + sample_u(1.0, 1.0) + sample_u(-1.0, 1.0) + sample_u(1.0, -1.0) + sample_u(-1.0, -1.0) - 20.0*u)/6.0;',
  'float bilap_u = 20.0*u - 8.0*(sample_u(1.0, 0.0) + sample_u(-1.0, 0.0) + sample_u(0.0, 1.0) + sample_u(0.0, -1.0)) + 2.0*(sample_u(1.0, 1.0) + sample_u(-1.0, 1.0) + sample_u(1.0, -1.0) + sample_u(-1.0, -1.0)) + sample_u(2.0, 0.0) + sample_u(-2.0, 0.0) + sample_u(0.0, 2.0) + sample_u(0.0, -2.0);',
  'float lap_vor = (4.0*(sample_vor(1.0, 0.0) + sample_vor(-1.0, 0.0) + sample_vor(0.0, 1.0) + sample_vor(0.0, -1.0)) + sample_vor(1.0, 1.0) + sample_vor(-1.0, 1.0) + sample_vor(1.0, -1.0) + sample_vor(-1.0, -1.0) - 20.0*vor)/6.0;',
  'float lap_h = (4.0*(sample_h(1.0, 0.0) + sample_h(-1.0, 0.0) + sample_h(0.0, 1.0) + sample_h(0.0, -1.0)) + sample_h(1.0, 1.0) + sample_h(-1.0, 1.0) + sample_h(1.0, -1.0) + sample_h(-1.0, -1.0) - 20.0*h)/6.0;',
].join('\n');
function kseSpirals(name: string, set: Record<string, number>, note: string): RuleDef {
  const v = (k: string, d: number) => set[k] ?? d;
  return {
    name,
    description:
      'The rule fuzzer\'s f13775, Kuramoto–Sivashinsky cells stirred by a fluid, riding slow spiral waves (a Barkley ' +
      'medium, h): bubbly cells sprout behind each wave front and fade after it, so fronts of them keep sweeping over calm ' +
      'ground. ' + note,
    reagents: ['u', 'vor', 'h', 'R', 'c'],
    params: [
      { name: 'timestep', value: 0.02, min: 0, max: 0.03 },
      { name: 'ka', value: 0.778, min: 0.5, max: 1.2 },
      { name: 'kg', value: 1.23, min: 0, max: 2 },
      { name: 'dm', value: 0.0075, min: 0, max: 0.05 },
      { name: 'g0', value: v('g0', -1), min: -2, max: 0.5 },
      { name: 'k1', value: v('k1', 1.2), min: 0.8, max: 1.4 },
      { name: 'dq', value: 0.05, min: 0, max: 0.2 },
      { name: 'sb', value: v('sb', 0.03), min: 0.005, max: 0.1 },
      { name: 'a', value: 0.75, min: 0.5, max: 1 },
      { name: 'b', value: 0.02, min: 0, max: 0.1 },
      { name: 'eps', value: 0.02, min: 0.005, max: 0.1 },
      { name: 'Dh', value: 1, min: 0, max: 3 },
      { name: 'fnu', value: 0.0638, min: 0, max: 0.25 },
      { name: 'ffr', value: 0.0158, min: 0, max: 0.05 },
      { name: 'fbo', value: 0.0123, min: -0.05, max: 0.05 },
      { name: 'fang', value: 0.248, min: 0, max: 6.2832 },
    ],
    paramHints: {
      ka: 'how hard the cells wrinkle (their size goes as 1/√ka)', kg: 'how hard a front is pushed out along its slopes: the cells\' restlessness',
      dm: 'u let back to flat everywhere (a little)', g0: 'the wrinkling between waves: below 0 it smooths the cells away',
      k1: 'the wrinkling in a wave (1 as plain; over ~1.4 the cells flood everything)', dq: 'u let back to flat between waves',
      sb: 'the spiral waves\' pace: slower, wider bands and longer for the cells to grow', a: 'Barkley a: how readily h fires',
      b: 'Barkley b: the threshold\'s offset (over 0: excitable)', eps: 'Barkley ε: how sharp the wave fronts are',
      Dh: 'how fast h spreads: the waves\' speed and width', fnu: 'the fluid\'s viscosity', ffr: 'the fluid\'s friction',
      fbo: 'how hard u\'s slopes across the flow stir the fluid', fang: 'the angle of that stirring',
    },
    paintable: [],
    formula: [
      'float vel_x = flow_x_vor;', 'float vel_y = flow_y_vor;', KSS_STENCILS,
      'float hh = clamp(h, 0.0, 1.0);', 'float kf = g0 + (k1 - g0)*hh;',
      'delta_u = -ka*kf*lap_u - bilap_u - 0.5*kg*gradient_mag_squared_u - (dm + dq*(1.0 - hh))*u + (advect_u(vel_x, vel_y) - u)/timestep;',
      'delta_vor = (advect_vor(vel_x, vel_y) - vor)/timestep + fnu*lap_vor - ffr*vor + fbo*0.0625*((cos(fang)*vel_y + sin(fang)*vel_x)*(east_u - west_u) - (cos(fang)*vel_x - sin(fang)*vel_y)*(north_u - south_u))/(sqrt(vel_x*vel_x + vel_y*vel_y) + 0.02);',
      'delta_h = sb*h*(1.0 - h)*(h - (R + b)/a)/eps + Dh*lap_h;', 'delta_R = sb*(h - R);',
      'delta_c = (u - 0.125*(sample_u(3.0, 0.0) + sample_u(-3.0, 0.0) + sample_u(0.0, 3.0) + sample_u(0.0, -3.0) + sample_u(2.0, 2.0) + sample_u(-2.0, 2.0) + sample_u(2.0, -2.0) + sample_u(-2.0, -2.0)) - c)/timestep;',
    ].join('\n'),
    laplacian: 'spectral',
    size: { width: 256, height: 256 },
    rest: [0, 0, 0, 0, 0],
    seed: [0.5, 0, 1, 0, 0],
    seedNoise: [0, 0, 0, 0, 0],
    initial: [
      { chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 16, minSize: 3, maxSize: 8, seed: 1 } },
      { chem: 'u', op: 'add', fill: { type: 'white_noise', low: -0.01, high: 0.01 }, shape: { type: 'everywhere' } },
      // two broken waves (an excited bar, refractory beside it): two pairs of spirals
      { chem: 'h', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'rectangle', x0: 0.3, y0: 0.18, x1: 0.33, y1: 0.42 } },
      { chem: 'R', op: 'overwrite', fill: { type: 'constant', value: 0.6 }, shape: { type: 'rectangle', x0: 0.24, y0: 0.18, x1: 0.3, y1: 0.42 } },
      { chem: 'h', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'rectangle', x0: 0.65, y0: 0.48, x1: 0.68, y1: 0.72 } },
      { chem: 'R', op: 'overwrite', fill: { type: 'constant', value: 0.6 }, shape: { type: 'rectangle', x0: 0.59, y0: 0.48, x1: 0.65, y1: 0.72 } },
    ],
    // the custom palette as the fuzzer showed it, in its clips' colours: the waves (h) and the cells (c); u, whose level wanders, R and the flow left out
    view: { reagent: 'c', low: -2.5, high: 2.5, palette: 7, stepsPerFrame: 20, customOff: ['u', 'vor', 'R'], customStyle: 'clip' },
  };
}
export const KSE_SPIRALS = kseSpirals('KSE spirals (fuzzer f13775)', {}, 'Painting lights new waves.');
export const KSE_SPIRALS_2 = kseSpirals('KSE spirals 2 (slower, softer)', { g0: -0.6, k1: 1.1, sb: 0.02 },
  'Slower waves, so wider bands, and gentler cells than KSE spirals.');

export const BUILTIN_RULES = [GRAY_SCOTT, GS_HISTORY_WAVE, GS_HW_MEMORY, PHYLLOTAXIS, OREGONATOR, KLEIN_GORDON, SWIFT_HOHENBERG_FB, NEURAL_FIELD, SATURABLE_NLS, GRAY_SCOTT_ZOOM, GS_FLECK, META_GS, WEATHER_GS, GS_LINEAGES, GS_SELECTION, GS_SPECIES, GS_NICHES, GS_HW_NICHES, GS_BUBBLES, PF_BUBBLES, PF_BUBBLES_1, PF_BUBBLES_3, PF_BUBBLES_4, PF_BUBBLES_5, PF_BUBBLES_6, PF_BUBBLES_7, PF_BUBBLES_8, PF_BUBBLES_9, PF_BUBBLES_10, PF_BUBBLES_11, PF_BUBBLES_12, PF_BUBBLES_13, SMOKE, SMOKE_SMOOTH, SMOKE_WIDE, SMOKE_GS, SMOKE_HW, SMOKE_HISTORY, SMOKE_HISTORY_WAVE, SMOKE_HISTORY_WAVE_2, MOMENTUM_BUBBLES, MOMENTUM_BUBBLES_2, MOMENTUM_BUBBLES_3, MOMENTUM_BUBBLES_4, MOMENTUM_BUBBLES_5, MOMENTUM_BUBBLES_6, MOMENTUM_BUBBLES_7, MOMENTUM_BUBBLES_8, MOMENTUM_BUBBLES_9, MOMENTUM_BUBBLES_10, MOMENTUM_BUBBLES_11, MOMENTUM_BUBBLES_12, MOMENTUM_BUBBLES_13, MOMENTUM_BUBBLES_14, MOMENTUM_BUBBLES_15, MOMENTUM_BUBBLES_16, MOMENTUM_BUBBLES_17, MOMENTUM_BUBBLES_18, MUD_CRACKS, MUD_CRACKS_2, MUD_CRACKS_3, MUD_CRACKS_4, MUD_CRACKS_5, MUD_CRACKS_6, MUD_CRACKS_7, MUD_CRACKS_8, MUD_CRACKS_9, MUD_CRACKS_10, MUD_CRACKS_11, MUD_CRACKS_12, MOMENTUM_BUBBLES_19, MOMENTUM_BUBBLES_20, MOMENTUM_BUBBLES_21, MOMENTUM_BUBBLES_22, MOMENTUM_BUBBLES_23, LIGHTNING_1, LIGHTNING_2, LIGHTNING_3, LIGHTNING_4, LIGHTNING_5, LIGHTNING_6, RIPPLES, RIPPLES_DAMPED, RIPPLES_LENS, RIPPLES_VISCOUS, KSE, KSE_TRIAD, FLAME_FRONT, FLAME_RINGS, KSE_OCTAVES, KSE_FRONTS, FLAME_WAVES, KSE_OCTAVES_256, FLAME_WAVES_2, FLAME_WAVES_3, FLAME_WAVES_4, FLAME_WAVES_5, STABLE_FLUIDS, STABLE_SMOKE, SCHRODINGER_SMOKE, SCHRODINGER_SMOKE_PAIRS, SCHRODINGER_SMOKE_SWARM, FLUID_UPWIND, FLUID_LAX_WENDROFF, FLUID_LIMITED, FLUID_BILINEAR, SAND_RIPPLES, SAND_DUNES, SAND_DUNES_DEEPER, SAND_RIPPLES_WIND, SAND_RIPPLES_LONG, SAND_DUNES_WIND, SAND_DUNES_GUSTY, SAND_DUNES_GUSTY_LONG, SCHRODINGER_SMOKE_LEAPFROG_SWARM, CGL_SPIRALS, CGL_DEFECT_TURBULENCE, CGL_PHASE_TURBULENCE, CGL_FROZEN, CGL_FROM_SCHRODINGER, SAND_DUNES_FADING, SAND_DUNES_FADING_2, GAP_JUNCTION, GAP_JUNCTION_2, U_CAVITY, U_CAVITY_2, U_CAVITY_3, SENSOR_LOOP, FIGURE_EIGHT, U_CAVITY_4, U_CAVITY_5, U_CAVITY_6, PING_PONG, RELAY_FOUR, U_CAVITY_7, U_CAVITY_8, CORAL_RUNNER, CORAL_SPARKS, CORAL_SPARKS_2, CORAL_SPARKS_3, CORAL_SPARKS_4, CORAL_SPARKS_5, CORAL_SPARKS_6, CORAL_SPARKS_7, CORAL_SPARKS_8, CORAL_SPARKS_9, CORAL_SPARKS_10, CORAL_SPARKS_11, CORAL_SPARKS_12, CORAL_SPARKS_13, CORAL_SPARKS_14, CORAL_SPARKS_15, KSE_SPIRALS, KSE_SPIRALS_2, NESTED_BUBBLES, NESTED_BUBBLES_2, NESTED_BUBBLES_3, NESTED_BUBBLES_4, NESTED_BUBBLES_5,
  // (after BETSE, src/bioelectric.ts)
  BIO_MEMORY, BIO_PREPATTERN, BIO_ELECTROPHORESIS, BIO_EXCITABLE, BIO_MESSAGES, BIO_REGEN, BIO_EXCITABLE_PACE, BIO_EXCITABLE_PATCHY, BIO_REPAIR];

/** The Rules menu's families, in menu order (each built-in rule in one; scenes join their rule's family). */
export const RULE_FAMILIES: [string, RuleDef[]][] = [
  ['Gray-Scott', [GRAY_SCOTT, GRAY_SCOTT_ZOOM, GS_FLECK, GS_BUBBLES, NESTED_BUBBLES, NESTED_BUBBLES_2, NESTED_BUBBLES_3, NESTED_BUBBLES_4, NESTED_BUBBLES_5]],
  ['Bubbles', [PF_BUBBLES_1, PF_BUBBLES, PF_BUBBLES_3, PF_BUBBLES_4, PF_BUBBLES_5, PF_BUBBLES_6, PF_BUBBLES_7, PF_BUBBLES_8, PF_BUBBLES_9, PF_BUBBLES_10, PF_BUBBLES_11, PF_BUBBLES_12, PF_BUBBLES_13]],
  ['History + Wave', [GS_HISTORY_WAVE, GS_HW_MEMORY]],
  ['Parameters as fields', [META_GS, WEATHER_GS]],
  ['Heredity', [GS_LINEAGES, GS_SELECTION, GS_SPECIES, GS_NICHES, GS_HW_NICHES]],
  ['Waves & solitons', [SATURABLE_NLS, KLEIN_GORDON, RIPPLES, RIPPLES_DAMPED, RIPPLES_LENS, RIPPLES_VISCOUS]],
  ['Kuramoto–Sivashinsky', [KSE, KSE_TRIAD, FLAME_FRONT, FLAME_RINGS, FLAME_WAVES, FLAME_WAVES_2, FLAME_WAVES_3, FLAME_WAVES_4, FLAME_WAVES_5, KSE_OCTAVES, KSE_OCTAVES_256, KSE_FRONTS, KSE_SPIRALS, KSE_SPIRALS_2]],
  ['Fluids', [STABLE_FLUIDS, FLUID_UPWIND, FLUID_LAX_WENDROFF, FLUID_LIMITED, FLUID_BILINEAR, STABLE_SMOKE, SCHRODINGER_SMOKE, SCHRODINGER_SMOKE_PAIRS, SCHRODINGER_SMOKE_SWARM, SCHRODINGER_SMOKE_LEAPFROG_SWARM]],
  ['Sand', [SAND_RIPPLES, SAND_RIPPLES_WIND, SAND_RIPPLES_LONG, SAND_DUNES, SAND_DUNES_WIND, SAND_DUNES_DEEPER, SAND_DUNES_GUSTY, SAND_DUNES_GUSTY_LONG, SAND_DUNES_FADING, SAND_DUNES_FADING_2]],
  ['Smoke', [SMOKE, SMOKE_SMOOTH, SMOKE_WIDE, SMOKE_HISTORY, SMOKE_HISTORY_WAVE, SMOKE_HISTORY_WAVE_2, SMOKE_GS, SMOKE_HW]],
  ['Contraptions', [MOMENTUM_BUBBLES, MOMENTUM_BUBBLES_2, MOMENTUM_BUBBLES_3, MOMENTUM_BUBBLES_4, MOMENTUM_BUBBLES_5, MOMENTUM_BUBBLES_6, MOMENTUM_BUBBLES_7, MOMENTUM_BUBBLES_8, MOMENTUM_BUBBLES_9, MOMENTUM_BUBBLES_10, MOMENTUM_BUBBLES_11, MOMENTUM_BUBBLES_12, MOMENTUM_BUBBLES_13, MOMENTUM_BUBBLES_14, MOMENTUM_BUBBLES_15, MOMENTUM_BUBBLES_16, MOMENTUM_BUBBLES_17, MOMENTUM_BUBBLES_18, MOMENTUM_BUBBLES_19, MOMENTUM_BUBBLES_20, MOMENTUM_BUBBLES_21, MOMENTUM_BUBBLES_22, MOMENTUM_BUBBLES_23, GAP_JUNCTION, GAP_JUNCTION_2, U_CAVITY, U_CAVITY_2, U_CAVITY_3, SENSOR_LOOP, FIGURE_EIGHT, U_CAVITY_4, U_CAVITY_5, U_CAVITY_6, PING_PONG, RELAY_FOUR, U_CAVITY_7, U_CAVITY_8, CORAL_RUNNER, CORAL_SPARKS, CORAL_SPARKS_2, CORAL_SPARKS_3, CORAL_SPARKS_4, CORAL_SPARKS_5, CORAL_SPARKS_6, CORAL_SPARKS_7, CORAL_SPARKS_8, CORAL_SPARKS_9, CORAL_SPARKS_10, CORAL_SPARKS_11, CORAL_SPARKS_12, CORAL_SPARKS_13, CORAL_SPARKS_14, CORAL_SPARKS_15]],
  ['Other media', [OREGONATOR, NEURAL_FIELD, SWIFT_HOHENBERG_FB, PHYLLOTAXIS]],
  ['Lightning', [LIGHTNING_1, LIGHTNING_2, LIGHTNING_3, LIGHTNING_4, LIGHTNING_5, LIGHTNING_6]],
  ['Complex Ginzburg–Landau', [CGL_SPIRALS, CGL_FROZEN, CGL_PHASE_TURBULENCE, CGL_DEFECT_TURBULENCE, CGL_FROM_SCHRODINGER]],
  ['Mud cracks', [MUD_CRACKS, MUD_CRACKS_2, MUD_CRACKS_3, MUD_CRACKS_4, MUD_CRACKS_5, MUD_CRACKS_6, MUD_CRACKS_7, MUD_CRACKS_8, MUD_CRACKS_9, MUD_CRACKS_10, MUD_CRACKS_11, MUD_CRACKS_12]],
  ['Bioelectric', [BIO_MEMORY, BIO_REGEN, BIO_REPAIR, BIO_PREPATTERN, BIO_ELECTROPHORESIS, BIO_EXCITABLE, BIO_EXCITABLE_PACE, BIO_EXCITABLE_PATCHY, BIO_MESSAGES]],
];

/**
 * Named groups inside a family's rule menu (Dan: Mud cracks were twelve bare numbers), two or more to a group; a rule
 * not listed falls back to its numbered series (Lightning 1, 2, …) or stands alone.
 */
export const RULE_GROUPS = new Map<RuleDef, string>(([
  ['Ripples', [RIPPLES, RIPPLES_DAMPED, RIPPLES_LENS, RIPPLES_VISCOUS]],
  ['Solitons', [SATURABLE_NLS, KLEIN_GORDON]],
  ['Bubbles', [PF_BUBBLES_1, PF_BUBBLES, PF_BUBBLES_3, PF_BUBBLES_4, PF_BUBBLES_5]],
  ['Lava lamp', [PF_BUBBLES_6, PF_BUBBLES_7, PF_BUBBLES_8, PF_BUBBLES_9, PF_BUBBLES_10, PF_BUBBLES_11, PF_BUBBLES_12, PF_BUBBLES_13]],
  ['Kuramoto–Sivashinsky', [KSE, KSE_TRIAD, KSE_OCTAVES, KSE_OCTAVES_256, KSE_FRONTS, KSE_SPIRALS, KSE_SPIRALS_2]],
  ['Flames', [FLAME_FRONT, FLAME_RINGS, FLAME_WAVES, FLAME_WAVES_2, FLAME_WAVES_3, FLAME_WAVES_4, FLAME_WAVES_5]],
  ['Smoke', [SMOKE, SMOKE_SMOOTH, SMOKE_WIDE]],
  ['Smoke + History', [SMOKE_HISTORY, SMOKE_HISTORY_WAVE, SMOKE_HISTORY_WAVE_2]],
  ['Smoke + Gray-Scott', [SMOKE_GS, SMOKE_HW]],
  ['Moving bubbles', [MOMENTUM_BUBBLES, MOMENTUM_BUBBLES_2, MOMENTUM_BUBBLES_3, MOMENTUM_BUBBLES_4, MOMENTUM_BUBBLES_5, MOMENTUM_BUBBLES_6]],
  ['Bags, aim and launch', [MOMENTUM_BUBBLES_7, MOMENTUM_BUBBLES_8, MOMENTUM_BUBBLES_9, MOMENTUM_BUBBLES_10]],
  ['Tracks and traps', [MOMENTUM_BUBBLES_11, MOMENTUM_BUBBLES_12, MOMENTUM_BUBBLES_13, MOMENTUM_BUBBLES_14, MOMENTUM_BUBBLES_15, MOMENTUM_BUBBLES_16, MOMENTUM_BUBBLES_17, MOMENTUM_BUBBLES_18]],
  ['Road tips', [MOMENTUM_BUBBLES_19, MOMENTUM_BUBBLES_20, MOMENTUM_BUBBLES_21, MOMENTUM_BUBBLES_22, MOMENTUM_BUBBLES_23]],
  ['Wave doors and cavities', [GAP_JUNCTION, GAP_JUNCTION_2, U_CAVITY, U_CAVITY_2, U_CAVITY_3, U_CAVITY_4, U_CAVITY_5, U_CAVITY_6, U_CAVITY_7, U_CAVITY_8]],
  ['Pulse loops', [SENSOR_LOOP, FIGURE_EIGHT, PING_PONG, RELAY_FOUR]],
  ['Coral mazes', [CORAL_RUNNER, CORAL_SPARKS, CORAL_SPARKS_2, CORAL_SPARKS_7, CORAL_SPARKS_8, CORAL_SPARKS_9]],
  ['Coral ripples and fuses', [CORAL_SPARKS_3, CORAL_SPARKS_4, CORAL_SPARKS_5, CORAL_SPARKS_6, CORAL_SPARKS_10, CORAL_SPARKS_11, CORAL_SPARKS_12, CORAL_SPARKS_13, CORAL_SPARKS_14, CORAL_SPARKS_15]],
  ['Drying', [MUD_CRACKS, MUD_CRACKS_2]],
  ['Rain and weather', [MUD_CRACKS_3, MUD_CRACKS_4, MUD_CRACKS_5, MUD_CRACKS_6]],
  ['Plant cells', [MUD_CRACKS_7, MUD_CRACKS_8, MUD_CRACKS_9, MUD_CRACKS_12]],
  ['City streets', [MUD_CRACKS_10, MUD_CRACKS_11]],
  ['Rules', [GS_HISTORY_WAVE, GS_HW_MEMORY]],
] as [string, RuleDef[]][]).flatMap(([g, rs]) => rs.map((r) => [r, g] as const)));

export function defaultGlobals(rule: RuleDef): Record<string, number> {
  return Object.fromEntries(rule.params.map((p) => [p.name, p.value]));
}
