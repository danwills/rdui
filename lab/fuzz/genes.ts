// The fuzzer's genes: rules built from a reaction (one of a dozen kinetics families), a transport operator for each
// species (diffusion and a slosh of others: bilaplacian, cross-diffusion, anisotropic, ring-shaped nonlocal, chemotaxis,
// swirl, density-dependent, contour curvature, sharpening shock and Perona-Malik, dilation, Cahn-Hilliard, KPZ,
// eikonal, Mexican hat, fractional, p-Laplacian) and a few modifiers (memory, inertia and wave, twist (odd
// diffusion), conserved reactions, telegraph (lagged transport),
// saturation, forcing, thresholds, trails, wakes). A genome is
// plain JSON: it compiles to an ordinary RuleDef, and mutates and crosses with others. Used by lab/fuzz-worker.ts (which
// makes and breeds them) and lab/fuzz.ts (which runs them).
import type { RuleDef, ParamSpec, Overlay, Shape } from '../../src/rule';

export interface Genome {
  kin: string;
  /** every tunable number, by param name (kinetics, transport, modifiers alike) */
  p: Record<string, number>;
  /** each species' transport: its operator and, for some, the species it reads */
  tr: Record<string, { op: string; o?: string; lit?: Record<string, number> }>;
  mods: { op: string; s: string; o?: string; n: number; pn?: string }[];
  dt: number;
  init: 'noise' | 'smooth' | 'spots' | 'soup' | 'gnoise' | 'gsoup' | 'own';
  /** 2: compiled with each species' Scale (operators coupling species of different sizes); none: as first made */
  v?: number;
  /** for the wild kinetics: a tree rule's expressions per species; a hybrid's two systems and their couplings */
  x?: { trees?: Record<string, string[]>; a?: string; b?: string; couple?: string[] };
  /** a fluid it lives in (2026-12-03, Dan: RDs coupled to fluids, self-advecting): a vorticity vor whose velocity
   *  (exact, by FFT) carries every species, stirred by the chemistry: src of buoyancy (a's sideways slope), jacobian
   *  (where a's and b's slopes cross: no preferred direction) and spin (b off its middle) */
  fl?: { src: ('buoy' | 'jac' | 'spin' | 'tilt' | 'pull' | 'follow')[]; a: string; b: string };
  /** a kinetics' own start dealt from this number (K.starts): kses's broken waves, noise or rings */
  ks?: number;
}

export type Range = [number, number];
export interface Kinetics {
  species: string[];
  /** its params' ranges (and a log scale where they span decades) */
  p: Record<string, Range>;
  log?: string[];
  /** each species' reaction term */
  f: Record<string, string>;
  /** floats the terms share, written first */
  pre?: string;
  /** a guess at the rest state (the lab relaxes it) */
  rest: (p: Record<string, number>) => number[];
  /** diffusion ranges per species */
  D: Record<string, Range>;
  dt: number;
  /** FFT Laplacians (for kernel_): no bilaplacian then */
  spectral?: boolean;
  /** the exact Schrödinger step (wave_cos_, wave_sin_): it takes both FFT channels, so every other laplacian_ is the
   *  9-point stencil, written out */
  wave?: boolean;
  /** species no transport or modifier touches (walls, the Schrödinger step's ψ) */
  still?: string[];
  /** species left out of the clip's colours (the view's customOff): kses's u, whose level wanders far */
  hide?: string[];
  /** its own start dealt from a genome's number (ks), in place of initial: its name and overlays */
  starts?: (rnd: () => number) => { name: string; overlays: Overlay[] };
  /** a second species seeded with spots on a soup (solitons in Smoke) */
  spot2?: [string, number];
  /** the species to seed spots of, and with what */
  spot: [string, number];
  /** each species' typical range (for the Scale: rough, from the rest state and what these systems do), and the
   *  kinetics' rate (an expression: how fast its reactions go, per unit of span) */
  range?: (p: Record<string, number>) => Record<string, Range>;
  rate?: string;
  /** an element (one of rdui's own rules, elements.ts): its name and where from, its params' own values, its presets'
   *  values, the species that bring their own spreading, its start (as overlays) and painted params; alone: not for
   *  hybrids (it reads the FFT's second channel); discrete: a whole step, never split */
  name?: string;
  from?: string;
  def?: Record<string, number>;
  presets?: Record<string, number>[];
  own?: string[];
  alone?: boolean;
  /** an element reading the FFT's second channel: every other Laplacian the 9-point stencil, written out (as wave's) */
  fft?: boolean;
  discrete?: boolean;
  initial?: Overlay[];
  paint?: string[];
  /** names swapped for expressions throughout the formula (a hybrid's couplings by diffusion rate and by param) */
  retune?: Record<string, string>;
}

// Neighbourhoods (Dan, 2026-12-02: other isotropic shapes than the Laplacian's): a circle's mean from a point every
// ~2 cells of its edge (the fields are smooth at that scale; every sample costs), a band's (an annulus: the cell's own
// area left out) from up to 5 circles, weighted by their size
const num = (x: number) => { const y = +x.toPrecision(6); return Number.isInteger(y) ? y.toFixed(1) : String(y); };
const ringMean = (o: string, r: number, ph = 0) => {
  const n = Math.max(8, Math.ceil((2 * Math.PI * r) / 2));
  return `(${Array.from({ length: n }, (_, k) => { const a = ph + (2 * Math.PI * k) / n; return `sample_${o}(${num(r * Math.cos(a))}, ${num(r * Math.sin(a))})`; }).join(' + ')})/${num(n)}`;
};
const bandMean = (o: string, r1: number, r2: number) => {
  const rs: number[] = [];
  const step = Math.max(1, (r2 - r1) / 4);
  for (let r = r1; r <= r2 + 1e-6; r += step) rs.push(r);
  const w = rs.reduce((a, r) => a + r, 0);
  return `(${rs.map((r) => `${num(r / w)}*${ringMean(o, r)}`).join(' + ')})`;
};

// kses's starts (Dan, 2026-12-05: more irregular than the two bars): u's spots, and for the waves two bars, a few broken
// waves at random angles (an excited stroke, refractory along one side: each end curls into a spiral), noise in both v
// and w (many spirals), or broken rings (a ring with a stretch of it refractory: a spiral pair at the cut)
function ksesStart(rnd: () => number): { name: string; overlays: Overlay[] } {
  const ov: Overlay[] = [
    { chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 4 + Math.floor(rnd() * 24), minSize: 2 + Math.floor(rnd() * 3), maxSize: 6 + Math.floor(rnd() * 8), seed: 1 + Math.floor(rnd() * 999) } },
    { chem: 'u', op: 'add', fill: { type: 'white_noise', low: -0.01, high: 0.01 }, shape: { type: 'everywhere' } },
  ];
  const k = Math.floor(rnd() * 4), wave = (v: number, w: number, shape: Shape) => ov.push({ chem: 'v', op: 'overwrite', fill: { type: 'constant', value: v }, shape }, { chem: 'w', op: 'overwrite', fill: { type: 'constant', value: w }, shape });
  if (k === 0) {
    for (const [x, y] of [[0.3, 0.3], [0.65, 0.6]]) {
      ov.push({ chem: 'v', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'rectangle', x0: x, y0: y - 0.12, x1: x + 0.03, y1: y + 0.12 } });
      ov.push({ chem: 'w', op: 'overwrite', fill: { type: 'constant', value: 0.6 }, shape: { type: 'rectangle', x0: x - 0.06, y0: y - 0.12, x1: x, y1: y + 0.12 } });
    }
    return { name: 'two broken waves', overlays: ov };
  }
  if (k === 1) {
    const n = 2 + Math.floor(rnd() * 5);
    for (let i = 0; i < n; i++) {
      const cx = 0.1 + 0.8 * rnd(), cy = 0.1 + 0.8 * rnd(), a = rnd() * Math.PI, L = 0.08 + 0.22 * rnd(), c = Math.cos(a), sn = Math.sin(a);
      // (a bend now and then: three points)
      const bend = rnd() < 0.5 ? (rnd() - 0.5) * L : 0, pts = (o: number): [number, number][] => [[cx - c * L / 2 - sn * o, cy - sn * L / 2 + c * o], [cx - sn * (o + bend), cy + c * (o + bend)], [cx + c * L / 2 - sn * o, cy + sn * L / 2 + c * o]];
      wave(0, 0.6, { type: 'path', points: pts(0.025), w: 0.02 });
      wave(1, 0, { type: 'path', points: pts(0), w: 0.008 });
    }
    return { name: `${n} broken waves`, overlays: ov };
  }
  if (k === 2) {
    const size = 24 + rnd() * 72;
    ov.push({ chem: 'v', op: 'overwrite', fill: { type: 'gradient_noise', low: -1.5, high: 1.5, size, octaves: 2, roughness: 0.5 }, shape: { type: 'everywhere' } });
    ov.push({ chem: 'w', op: 'overwrite', fill: { type: 'gradient_noise', low: -0.2, high: 0.8, size: size * (0.6 + 0.8 * rnd()), octaves: 2, roughness: 0.5 }, shape: { type: 'everywhere' } });
    return { name: 'noisy waves', overlays: ov };
  }
  const n = 1 + Math.floor(rnd() * 3);
  for (let i = 0; i < n; i++) {
    const cx = 0.15 + 0.7 * rnd(), cy = 0.15 + 0.7 * rnd(), rr = 0.05 + 0.12 * rnd(), a = rnd() * 2 * Math.PI;
    wave(1, 0, { type: 'ellipse', cx, cy, rx: rr, ry: rr * (0.6 + 0.8 * rnd()), band: [-0.006, 0.006] });
    // (a stretch of it refractory: two free ends)
    wave(0, 0.7, { type: 'circle', cx: cx + rr * Math.cos(a), cy: cy + rr * Math.sin(a), r: rr * (0.4 + 0.5 * rnd()) });
  }
  return { name: n === 1 ? 'a broken ring' : `${n} broken rings`, overlays: ov };
}
const seeded = (seed: number) => { let x = seed >>> 0 || 1; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 4294967296); };

export const KINETICS: Record<string, Kinetics> = {
  // Gray-Scott on its edge: k just past the saddle-node line F = 4(F + k)², where solitons, mitosis, worms and
  // u-skates live
  gsedge: {
    species: ['u', 'v'], p: { F: [0.01, 0.07], dk: [-0.003, 0.006] }, pre: 'float k = 0.5*sqrt(F) - F + dk;',
    f: { u: '-u*v*v + F*(1.0 - u)', v: 'u*v*v - (F + k)*v' },
    rest: () => [1, 0], D: { u: [0.16, 0.22], v: [0.06, 0.11] }, dt: 1, spot: ['v', 0.25], range: () => ({ u: [0, 1], v: [0, 0.5] }), rate: '(F + k)',
  },
  // Lenia-like: growth set by a ring-shaped neighbourhood's mean (rings 0.4 R and 0.8 R out), as a bump round mu,
  // kept in 0-1: gliders, cells and other creatures
  // Lenia-like: growth set by the mean over a smooth ring round each cell (the FFT kernel: a wide Gaussian less a
  // narrow one), as a bump round mu, kept in 0-1: gliders, cells and other creatures. (Point samples on rings gave
  // salt and pepper: each cell saw its own few points.)
  lenia: {
    species: ['u'], p: { mu: [0.08, 0.45], sg: [0.008, 0.18], kernel_sigma: [3, 10], kernel_sigma2: [0.5, 2.5], kernel_b: [0.3, 0.85], gam: [0.05, 0.3] }, log: ['gam', 'sg'],
    // (the kernel's mass is 1 - b: K is 1 on a full field)
    pre: 'float K = kernel_u/(1.0 - kernel_b);', spectral: true,
    f: { u: 'gam*(2.0*exp(-(K - mu)*(K - mu)/(2.0*sg*sg)) - 1.0) + (clamp(u, 0.0, 1.0) - u)/timestep' },
    rest: () => [0], D: { u: [0, 0.03] }, dt: 1, spot: ['u', 0.8], range: () => ({ u: [0, 1] }),
  },
  gs: {
    species: ['u', 'v'], p: { F: [0.01, 0.07], k: [0.04, 0.07] },
    f: { u: '-u*v*v + F*(1.0 - u)', v: 'u*v*v - (F + k)*v' },
    rest: () => [1, 0], D: { u: [0.12, 0.25], v: [0.04, 0.13] }, dt: 1, spot: ['v', 0.25], range: () => ({ u: [0, 1], v: [0, 0.5] }), rate: '(F + k)',
  },
  schnakenberg: {
    species: ['u', 'v'], p: { A: [0.05, 0.25], B: [0.6, 1.2], gam: [0.02, 0.4] }, log: ['gam'],
    f: { u: 'gam*(A - u + u*u*v)', v: 'gam*(B - u*u*v)' },
    rest: (p) => [p.A + p.B, p.B / (p.A + p.B) ** 2], D: { u: [0.004, 0.03], v: [0.08, 0.25] }, dt: 1, spot: ['u', 1.5], range: (p) => ({ u: [0, 2.5 * (p.A + p.B)], v: [0, (2.5 * p.B) / (p.A + p.B) ** 2] }),
  },
  brusselator: {
    species: ['u', 'v'], p: { A: [1, 3], B: [1.5, 5], gam: [0.01, 0.15] }, log: ['gam'],
    f: { u: 'gam*(A - (B + 1.0)*u + u*u*v)', v: 'gam*(B*u - u*u*v)' },
    rest: (p) => [p.A, p.B / p.A], D: { u: [0.01, 0.06], v: [0.05, 0.25] }, dt: 1, spot: ['u', 1], range: (p) => ({ u: [0, 2.5 * p.A], v: [0, (2.5 * p.B) / p.A] }),
  },
  gierer: {
    species: ['u', 'v'], p: { mu: [0.5, 1.5], nu: [0.6, 2], kap: [0, 0.2], sig: [0, 0.05], gam: [0.02, 0.3] }, log: ['gam'],
    f: { u: 'gam*(u*u/((v + 0.001)*(1.0 + kap*u*u)) - mu*u + sig)', v: 'gam*(u*u - nu*v)' },
    rest: () => [1, 1], D: { u: [0.004, 0.03], v: [0.08, 0.25] }, dt: 1, spot: ['u', 2], range: () => ({ u: [0, 3], v: [0, 3] }),
  },
  fhn: {
    species: ['u', 'v'], p: { eps: [0.01, 0.2], a: [0, 1.2], b: [0.3, 1.5], I: [-0.5, 0.5], gam: [0.1, 1] }, log: ['eps', 'gam'],
    f: { u: 'gam*(u - u*u*u/3.0 - v + I)', v: 'gam*eps*(u + a - b*v)' },
    rest: () => [0, 0], D: { u: [0.05, 0.25], v: [0, 0.25] }, dt: 0.5, spot: ['u', 1.5], range: () => ({ u: [-2.2, 2.2], v: [-1.5, 1.5] }),
  },
  barkley: {
    species: ['u', 'v'], p: { a: [0.5, 1], b: [0.01, 0.1], eps: [0.01, 0.1], gam: [0.2, 1] }, log: ['eps'],
    f: { u: 'gam*u*(1.0 - u)*(u - (v + b)/a)', v: 'gam*eps*(u - v)' },
    rest: () => [0, 0], D: { u: [0.05, 0.25], v: [0, 0.05] }, dt: 1, spot: ['u', 1], range: () => ({ u: [0, 1], v: [0, 1] }),
  },
  predator: {
    species: ['u', 'v'], p: { h: [0.1, 0.5], e: [0.5, 2], m: [0.1, 0.6], gam: [0.05, 0.5] }, log: ['gam'],
    f: { u: 'gam*(u*(1.0 - u) - u*v/(u + h))', v: 'gam*(e*u*v/(u + h) - m*v)' },
    rest: () => [0.5, 0.3], D: { u: [0.02, 0.25], v: [0.02, 0.25] }, dt: 1, spot: ['v', 0.5], range: () => ({ u: [0, 1], v: [0, 1] }),
  },
  selkov: {
    species: ['u', 'v'], p: { a: [0.05, 0.12], b: [0.4, 0.8], gam: [0.05, 0.5] }, log: ['gam'],
    f: { u: 'gam*(-u + a*v + u*u*v)', v: 'gam*(b - a*v - u*u*v)' },
    rest: (p) => [p.b, p.b / (p.a + p.b * p.b)], D: { u: [0.01, 0.1], v: [0.05, 0.25] }, dt: 1, spot: ['u', 1], range: (p) => ({ u: [0, 2 * p.b + 0.5], v: [0, (2 * p.b) / (p.a + p.b * p.b)] }),
  },
  mayleonard: {
    species: ['u', 'v', 'w'], p: { al: [0.3, 1.6], be: [0.3, 1.6], gam: [0.05, 0.5] }, log: ['gam'],
    f: { u: 'gam*u*(1.0 - u - al*v - be*w)', v: 'gam*v*(1.0 - v - al*w - be*u)', w: 'gam*w*(1.0 - w - al*u - be*v)' },
    rest: (p) => [1, 1, 1].map(() => 1 / (1 + p.al + p.be)), D: { u: [0.02, 0.25], v: [0.02, 0.25], w: [0.02, 0.25] }, dt: 1, spot: ['u', 1], range: () => ({ u: [0, 1], v: [0, 1], w: [0, 1] }),
  },
  lambdaomega: {
    species: ['u', 'v'], p: { w0: [-1, 1], q: [-2, 2], gam: [0.02, 0.3] }, log: ['gam'],
    pre: 'float r2 = u*u + v*v;',
    f: { u: 'gam*((1.0 - r2)*u - (w0 + q*r2)*v)', v: 'gam*((1.0 - r2)*v + (w0 + q*r2)*u)' },
    rest: () => [0, 0], D: { u: [0.02, 0.25], v: [0.02, 0.25] }, dt: 1, spot: ['u', 1], range: () => ({ u: [-1, 1], v: [-1, 1] }),
  },
  // SmoothLife (Rafler, 2011), softened (Dan doesn't like sharp features): u drawn toward a transition that's on for
  // an annulus's mean n in a band from b1-b2 (alone, m low) to d1-d2 (alive, m high), m the cell's own soft disc's
  // mean; an and am how soft the band's edges and the alive-or-not are. The annulus by FFT, a difference of Gaussians
  // (its mass 1 - b put back; b near 1 a thin ring, lower a hump with a dent), the disc u blurred a little. From spots
  smoothlife: {
    // (ranges from a CPU survey from soups: a third kept moving; low b1, high d2 and smaller kernels more)
    species: ['u'], p: { b1: [0.2, 0.28], b2: [0.3, 0.42], d1: [0.2, 0.32], d2: [0.38, 0.55], an: [0.03, 0.1], am: [0.1, 0.3], gam: [0.05, 0.5], kernel_sigma: [3.5, 7], kernel_sigma2: [1.2, 3], kernel_b: [0.5, 0.9] }, log: ['gam'],
    spectral: true,
    pre: [
      'float sl_m = u + 1.125*laplacian_u;', 'float sl_n = kernel_u/(1.0 - kernel_b);',
      'float sl_t = 1.0/(1.0 + exp(-(sl_m - 0.5)*4.0/am));', 'float sl_lo = mix(b1, d1, sl_t);', 'float sl_hi = mix(b2, d2, sl_t);',
      'float sl_s = (1.0/(1.0 + exp(-(sl_n - sl_lo)*4.0/an)))*(1.0 - 1.0/(1.0 + exp(-(sl_n - sl_hi)*4.0/an)));',
    ].join('\n'),
    f: { u: 'gam*(sl_s - u)' },
    rest: () => [0], D: { u: [0, 0.05] }, dt: 1, spot: ['u', 1], range: () => ({ u: [0, 1] }),
  },
  // Cornus Ammonis's Smoke (Ready, smoke-smooth_monoid; rdui's SMOKE_SMOOTH): a vector field (a, b) that grows a little (amp),
  // spreads (a along x, b along y: with the curl and divergence, vector operators, so no favoured axes), is pushed
  // along itself by the Laplacian of c (minus its divergence) and turned by an angle from its own curl, clamped to ±1.
  // A whole map each step, written as deltas. From a soup (from faint noise it takes long to grow)
  smoke: {
    species: ['a', 'b', 'c'], p: { cs: [0.1, 0.5], ws: [0.08, 0.2], amp: [0.998, 1.01], sp: [0.1, 1], lps: [0, 0.08], lps2: [-0.12, 0.05] },
    pre: [
      'float s2 = 0.70710678;',
      'float curl = south_a - north_a - east_b + west_b + s2*(south_west_a + south_west_b) + s2*(south_east_a - south_east_b) + s2*(north_west_b - north_west_a) - s2*(north_east_b + north_east_a);',
      'float turn = cs*sign(curl)*pow(abs(curl), sp);', 'float wds = 2.0 + 4.0*s2;',
      'float wa = west_a + east_a + s2*(north_west_a + north_east_a + south_east_a + south_west_a) - wds*a;',
      'float wb = north_b + south_b + s2*(north_west_b + north_east_b + south_east_b + south_west_b) - wds*b;',
      'float lap_c = (4.0*(north_c + south_c + east_c + west_c) + north_east_c + north_west_c + south_east_c + south_west_c - 20.0*c)/6.0;',
      'float c2 = north_b - south_b - east_a + west_a + s2*(south_west_a - south_west_b) - s2*(south_east_a + south_east_b) + s2*(north_west_a + north_west_b) + s2*(north_east_b - north_east_a);',
      'float mag = sqrt(a*a + b*b);', 'float th = atan2(b, a + 1e-7);',
      'float ta = amp*a + ws*wa - lps*cos(th)*lap_c + lps2*mag*cos(th)*c2;', 'float tb = amp*b + ws*wb - lps*sin(th)*lap_c + lps2*mag*sin(th)*c2;',
      'float a2 = clamp(ta*cos(turn) - tb*sin(turn), -1.0, 1.0);', 'float b2 = clamp(ta*sin(turn) + tb*cos(turn), -1.0, 1.0);',
    ].join('\n'),
    f: { a: '(a2 - a)/timestep', b: '(b2 - b)/timestep', c: '(c2 - c)/timestep' },
    rest: () => [0, 0, 0], D: { a: [0, 0.05], b: [0, 0.05], c: [0, 0.05] }, dt: 1, spot: ['a', 1], range: () => ({ a: [-1, 1], b: [-1, 1], c: [-3, 3] }), rate: '1.0',
  },
  // Smoke with solitons (2026-12-02, Dan: Smoke properly meeting dots, worms and walls): Smoke as above, and Gray-Scott
  // in its soliton regime (u, v: dots and worms), and still walls w (drawn at the start, lab/fuzz.ts). The dots stir
  // the smoke (sv: a turn where v is) and soak it up (wv), so it flows round them; the smoke carries the dots along
  // its flow (adv: (a, b) as a velocity) and its strength moves their kill rate (km); in the walls the smoke dies
  // and no dot lives. (F, k where dots and worms stay apart: lower k's labyrinths filled the field, drowning the smoke)
  smokesol: {
    species: ['a', 'b', 'c', 'u', 'v', 'w'],
    p: { cs: [0.1, 0.5], ws: [0.08, 0.2], amp: [1.0, 1.01], sp: [0.1, 1], lps: [0, 0.08], lps2: [-0.12, 0.05], F: [0.03, 0.04], k: [0.0615, 0.065], sv: [-0.6, 0.6], wv: [0, 0.4], adv: [-1, 1], km: [-0.012, 0.012] },
    still: ['w'], spot2: ['v', 0.5],
    pre: [
      'float s2 = 0.70710678;',
      'float curl = south_a - north_a - east_b + west_b + s2*(south_west_a + south_west_b) + s2*(south_east_a - south_east_b) + s2*(north_west_b - north_west_a) - s2*(north_east_b + north_east_a);',
      'float turn = cs*sign(curl)*pow(abs(curl), sp) + sv*v;', 'float wds = 2.0 + 4.0*s2;',
      'float wa = west_a + east_a + s2*(north_west_a + north_east_a + south_east_a + south_west_a) - wds*a;',
      'float wb = north_b + south_b + s2*(north_west_b + north_east_b + south_east_b + south_west_b) - wds*b;',
      'float lap_c = (4.0*(north_c + south_c + east_c + west_c) + north_east_c + north_west_c + south_east_c + south_west_c - 20.0*c)/6.0;',
      'float c2 = north_b - south_b - east_a + west_a + s2*(south_west_a - south_west_b) - s2*(south_east_a + south_east_b) + s2*(north_west_a + north_west_b) + s2*(north_east_b - north_east_a);',
      'float mag = sqrt(a*a + b*b);', 'float th = atan2(b, a + 1e-7);', 'float keep = (1.0 - wv*v)*(1.0 - w);',
      'float ta = amp*a + ws*wa - lps*cos(th)*lap_c + lps2*mag*cos(th)*c2;', 'float tb = amp*b + ws*wb - lps*sin(th)*lap_c + lps2*mag*sin(th)*c2;',
      'float a2 = clamp(keep*(ta*cos(turn) - tb*sin(turn)), -1.0, 1.0);', 'float b2 = clamp(keep*(ta*sin(turn) + tb*cos(turn)), -1.0, 1.0);',
      'float fl_u = a*0.5*(east_u - west_u) + b*0.5*(north_u - south_u);', 'float fl_v = a*0.5*(east_v - west_v) + b*0.5*(north_v - south_v);',
    ].join('\n'),
    f: { a: '(a2 - a)/timestep', b: '(b2 - b)/timestep', c: '(c2 - c)/timestep', u: '-u*v*v + F*(1.0 - u) - adv*fl_u + 0.5*w*(1.0 - u)', v: 'u*v*v - (F + k + km*mag)*v - adv*fl_v - 0.5*w*v', w: '0.0' },
    rest: () => [0, 0, 0, 1, 0, 0], D: { a: [0, 0.05], b: [0, 0.05], c: [0, 0.05], u: [0.15, 0.22], v: [0.06, 0.11], w: [0, 0] }, dt: 1, spot: ['a', 1],
    range: () => ({ a: [-1, 1], b: [-1, 1], c: [-3, 3], u: [0, 1], v: [0, 0.6], w: [0, 1] }), rate: '1.0',
  },
  // Schrödinger (2026-12-02, Dan: further afield): ψ = p + iq takes the exact free step (FFT), then a phase from a
  // saturable self-focusing gf·I/(1 + sat·I) and from a medium m (cm·m: the medium as a refractive index), and a gain
  // gr·(1 - I/i0) less the medium's absorption gl·m, so it's active (a laser's field, not light passing through);
  // m relaxes toward the intensity I at em. The focusing's fastest ripples are 2π/√(2·gf·I) cells,
  // so gf·I is kept under 0.6 (more aliased); and a little viscosity nu (the stencil's) wears off the finest ripples,
  // which otherwise never go (cells under 1 made it worse: the free step turns those ~π a step, against the damping). Written as deltas of a whole split step (timestep ≤ 0.1: the finest
  // ripples turn under a radian a step). From its uniform state, which focusing breaks up
  schrod: {
    species: ['p', 'q', 'm'], p: { gf: [-0.2, 0.6], sat: [0, 2], cm: [-0.5, 0.5], gr: [0.01, 0.3], i0: [0.3, 1], gl: [0, 0.3], em: [0.01, 0.3], nu: [0.02, 0.1] }, log: ['gr', 'em', 'nu'],
    spectral: true, wave: true, still: ['p', 'q'],
    pre: [
      'float P0 = wave_cos_p + wave_sin_q;', 'float Q0 = wave_cos_q - wave_sin_p;', 'float I = P0*P0 + Q0*Q0;',
      'float ph = (gf*I/(1.0 + sat*I) + cm*m)*timestep;', 'float gn = exp((gr*(1.0 - I/i0) - gl*m)*timestep);',
      'float P2 = gn*(P0*cos(ph) - Q0*sin(ph));', 'float Q2 = gn*(P0*sin(ph) + Q0*cos(ph));',
    ].join('\n'),
    f: { p: '(P2 - p)/timestep + nu*laplacian_p', q: '(Q2 - q)/timestep + nu*laplacian_q', m: 'em*(I - m)' },
    // (uniform: gr(1 - I/i0) = gl·I, so I = gr/(gr/i0 + gl))
    rest: (p) => { const I = p.gr / (p.gr / p.i0 + p.gl); return [Math.sqrt(I), 0, I]; },
    D: { p: [0, 0], q: [0, 0], m: [0, 0.2] }, dt: 0.1, spot: ['p', 1.5], range: (p) => { const I = p.gr / (p.gr / p.i0 + p.gl); return { p: [-1.5 * Math.sqrt(I), 1.5 * Math.sqrt(I)], q: [-1.5 * Math.sqrt(I), 1.5 * Math.sqrt(I)], m: [0, 2 * I] }; },
    rate: 'gr',
  },
  // Dan's orbits (Ready, 2013), loosely: u + iv as a complex z, relaxing toward a fractal map's step,
  // julia's z^P + C with a complex power P = pr + i pq (the phase offset ph0 skewing it), held inside |z| < 2
  // rdui's other families, in the fuzzer's terms (2026-12-03, Dan: as broad as possible, coupled to each other):
  // the Oregonator (Belousov–Zhabotinsky: excitable, spirals), stiff, so a small step
  oregonator: {
    // (u held at 0 or more where it divides: noise took u + qo through 0; and slowed by rk, so its fronts, √(D·eps/rk),
    // are a cell or two wide, not a fraction: aliased)
    species: ['u', 'v'], p: { eps: [0.04, 0.12], fo: [0.6, 2], qo: [0.002, 0.02], rk: [0.02, 0.05] }, log: ['qo'],
    pre: 'float uo = max(u, 0.0);',
    f: { u: 'rk*(uo - uo*uo - fo*v*(uo - qo)/(uo + qo))/eps', v: 'rk*(u - v)' },
    rest: () => [0.01, 0.01], D: { u: [0.5, 1], v: [0, 0.3] }, dt: 0.2, spot: ['u', 0.8], range: () => ({ u: [0, 1], v: [0, 0.5] }), rate: '1.0',
  },
  // sine-Gordon (rdui's Ripples and Klein–Gordon): waves u with velocity v, a sine restoring force shaken
  // parametrically (dr at fr times twice its own frequency, where it resonates: Faraday ripples, oscillons) and damped;
  // stepped symplectically (u by the new velocity). Kinks √(c2/m2) wide: 2 cells or more (narrower aliased)
  // (its own clock ck, still: the app's time only moves on between batches of steps, a staircase at this rate)
  sinegordon: {
    species: ['u', 'v', 'ck'], still: ['ck'], p: { c2: [0.25, 0.45], m2: [0.005, 0.06], gmd: [0.002, 0.03], dr: [0.3, 1], fr: [0.85, 1.15] }, log: ['m2', 'gmd'],
    pre: 'float acc = c2*laplacian_u - m2*(1.0 + dr*sin(2.0*fr*sqrt(m2)*ck))*sin(u) - gmd*v;',
    f: { u: 'v + timestep*acc', v: 'acc', ck: '1.0' },
    rest: () => [0, 0, 0], D: { u: [0, 0.05], v: [0, 0.05], ck: [0, 0] }, dt: 0.5, spot: ['u', 2], range: () => ({ u: [-3.2, 3.2], v: [-1, 1] }), rate: 'sqrt(m2)',
  },
  // the complex Ginzburg–Landau equation (rdui's CGL): A = u + iv, A + dd(1 + i bb)∇²A − (1 + i cc)|A|²A: spirals,
  // defect and phase turbulence by bb, cc
  cgl: {
    species: ['u', 'v'], p: { bb: [-2, 2], cc: [-2, 2], dd: [0.08, 0.15] },
    pre: 'float aa = u*u + v*v;',
    f: { u: 'u - aa*(u - cc*v) + dd*(laplacian_u - bb*laplacian_v)', v: 'v - aa*(v + cc*u) + dd*(laplacian_v + bb*laplacian_u)' },
    rest: () => [1, 0], D: { u: [0, 0.05], v: [0, 0.05] }, dt: 0.25, spot: ['u', 1], range: () => ({ u: [-1.2, 1.2], v: [-1.2, 1.2] }), rate: '1.0',
  },
  // solidification (Kobayashi's phase field, isotropic: rdui's bubbles' and cracks' kin): a solid u growing into
  // undercooled melt, its latent heat kl warming v (temperature), which slows it: fingers and seaweed
  solidify: {
    species: ['u', 'v'], p: { ep2: [0.3, 1], tau: [1, 2], al: [0.6, 0.95], gm: [5, 15], te: [0.8, 1.2], kl: [1, 2.2] },
    pre: 'float mt = al/3.14159*atan(gm*(te - v));\nfloat du = (ep2*laplacian_u + u*(1.0 - u)*(u - 0.5 + mt))/tau;',
    f: { u: 'du', v: 'laplacian_v + kl*du' },
    rest: () => [0, 0], D: { u: [0, 0.05], v: [0, 0.1] }, dt: 0.25, spot: ['u', 1], range: () => ({ u: [0, 1], v: [0, 1.5] }), rate: '1.0',
  },
  // Swift–Hohenberg (rdui's SH): rr u − (k0² + ∇²)²u + g2 u² − u³, stripes or hexagons at 2π/k0 cells (8-16)
  sh: {
    species: ['u'], p: { rr: [0.02, 0.3], k0: [0.4, 0.8], g2: [0, 1] },
    f: { u: 'rr*u - (k0*k0*k0*k0*u + 2.0*k0*k0*laplacian_u + bilaplacian_u) + g2*u*u - u*u*u' },
    rest: () => [0], D: { u: [0, 0.05] }, dt: 0.02, spot: ['u', 0.5], range: () => ({ u: [-1, 1] }), rate: '1.0',
  },
  // Kuramoto–Sivashinsky, damped (rdui's KSE and flame fronts): unstable at long waves, settled by ∇⁴, its slopes
  // feeding it (cells that split and merge); dm holds its mean
  kse: {
    species: ['u'], p: { ka: [0.6, 1.2], kg: [0.5, 1.5], dm: [0.005, 0.05] }, log: ['dm'],
    f: { u: '-ka*laplacian_u - bilaplacian_u - 0.5*kg*gradient_mag_squared_u - dm*u' },
    rest: () => [0], D: { u: [0, 0.05] }, dt: 0.02, spot: ['u', 0.5], range: () => ({ u: [-4, 4] }), rate: '1.0',
  },
  // KSE on spiral waves (2026-12-05, from f13775, Dan: keep its start's look, bubbly cells eating into calm ground, going):
  // a slow Barkley medium v (w its recovery) carries the wrinkling, kf = g0 + (k1 - g0)·v: cells grow in a wave and are
  // smoothed away between (g0 < 0), u let back to flat there (dq). Its own start (spots, two broken waves: spirals);
  // shown by v and z, u less its local average (u's level wanders far, so it isn't coloured)
  kses: {
    species: ['u', 'v', 'w', 'z'], still: ['z'], own: ['u', 'v', 'w'], hide: ['u', 'w'],
    p: { ka: [0.6, 1.0], kg: [0.8, 1.5], dm: [0.004, 0.02], g0: [-1.2, -0.3], k1: [1.0, 1.25], dq: [0.02, 0.1], sb: [0.015, 0.04], Dv: [0.6, 1.5], bb: [0.01, 0.04] }, log: ['dm'],
    pre: 'float hv = clamp(v, 0.0, 1.0);\nfloat kf = g0 + (k1 - g0)*hv;',
    f: {
      u: '-ka*kf*laplacian_u - bilaplacian_u - 0.5*kg*gradient_mag_squared_u - (dm + dq*(1.0 - hv))*u',
      v: 'sb*v*(1.0 - v)*(v - (w + bb)/0.75)/0.02 + Dv*laplacian_v', w: 'sb*(v - w)',
      z: '(u - 0.125*(sample_u(3.0, 0.0) + sample_u(-3.0, 0.0) + sample_u(0.0, 3.0) + sample_u(0.0, -3.0) + sample_u(2.0, 2.0) + sample_u(-2.0, 2.0) + sample_u(2.0, -2.0) + sample_u(-2.0, -2.0)) - z)/timestep',
    },
    rest: () => [0, 0, 0, 0], D: { u: [0, 0.05], v: [0, 0.05], w: [0, 0.05], z: [0, 0.05] }, dt: 0.02, spot: ['u', 0.5],
    range: () => ({ u: [-4, 4], v: [0, 1], w: [0, 1], z: [-2.5, 2.5] }), rate: '1.0',
    initial: [
      { chem: 'u', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 16, minSize: 3, maxSize: 8, seed: 1 } },
      { chem: 'u', op: 'add', fill: { type: 'white_noise', low: -0.01, high: 0.01 }, shape: { type: 'everywhere' } },
      { chem: 'v', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'rectangle', x0: 0.3, y0: 0.18, x1: 0.33, y1: 0.42 } },
      { chem: 'w', op: 'overwrite', fill: { type: 'constant', value: 0.6 }, shape: { type: 'rectangle', x0: 0.24, y0: 0.18, x1: 0.3, y1: 0.42 } },
      { chem: 'v', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'rectangle', x0: 0.65, y0: 0.48, x1: 0.68, y1: 0.72 } },
      { chem: 'w', op: 'overwrite', fill: { type: 'constant', value: 0.6 }, shape: { type: 'rectangle', x0: 0.59, y0: 0.48, x1: 0.65, y1: 0.72 } },
    ],
    starts: ksesStart,
  },
  julia: {
    species: ['u', 'v'], p: { pr: [1.5, 3.5], pq: [-0.4, 0.4], cr: [0.1, 0.7], ci: [-0.3, 0.3], ph0: [-0.6, 0.6], rl: [0.5, 1.2], gam: [0.02, 0.5] }, log: ['gam'],
    pre: 'float lm = 0.5*log(max(u*u + v*v, 1e-8));\nfloat ph = atan2(v, u + 1e-7) + ph0;\nfloat pm = min(exp(pr*lm - pq*ph), 4.0);\nfloat pa = pq*lm + pr*ph;',
    f: { u: 'gam*(pm*cos(pa) + cr - rl*u) + (clamp(u, -2.0, 2.0) - u)/timestep', v: 'gam*(pm*sin(pa) + ci - rl*v) + (clamp(v, -2.0, 2.0) - v)/timestep' },
    // (they live with u spreading 2-10 times faster than v: equal, the field just oscillates as one)
    rest: () => [0, 0], D: { u: [0.12, 0.3], v: [0.01, 0.12] }, dt: 1, spot: ['u', 0.5], range: () => ({ u: [-2, 2], v: [-2, 2] }),
  },
  // and nova: a relaxed Newton step on z^P = 1 (the step's size a complex R = rr + i rq), plus C
  nova: {
    species: ['u', 'v'], p: { pr: [1.5, 4], pq: [-0.3, 0.3], rr: [0.2, 1.2], rq: [-0.5, 0.5], cr: [-0.5, 0.5], ci: [-0.5, 0.5], ph0: [-0.6, 0.6], gam: [0.02, 0.5] }, log: ['gam'],
    pre: [
      'float lm = 0.5*log(max(u*u + v*v, 1e-8));', 'float ph = atan2(v, u + 1e-7) + ph0;',
      // z^P - 1, and P z^(P-1)
      'float pm = min(exp(pr*lm - pq*ph), 8.0);', 'float pa = pq*lm + pr*ph;', 'float nr = pm*cos(pa) - 1.0;', 'float ni = pm*sin(pa);',
      'float qm = min(exp((pr - 1.0)*lm - pq*ph), 8.0);', 'float qa = pq*lm + (pr - 1.0)*ph;',
      'float dr = qm*(pr*cos(qa) - pq*sin(qa));', 'float di = qm*(pr*sin(qa) + pq*cos(qa));',
      'float dd = dr*dr + di*di + 1e-4;', 'float xr = clamp((nr*dr + ni*di)/dd, -4.0, 4.0);', 'float xi = clamp((ni*dr - nr*di)/dd, -4.0, 4.0);',
    ].join('\n'),
    f: { u: 'gam*(cr - (rr*xr - rq*xi)) + (clamp(u, -3.0, 3.0) - u)/timestep', v: 'gam*(ci - (rr*xi + rq*xr)) + (clamp(v, -3.0, 3.0) - v)/timestep' },
    rest: () => [1, 0], D: { u: [0.12, 0.3], v: [0.01, 0.12] }, dt: 1, spot: ['u', -0.5], range: () => ({ u: [-2, 2], v: [-2, 2] }),
  },
  // nova 2 (2026-12-02): nova's capped z^P let C push most of them out to the clamp (u pinned near 3 in its clips),
  // so the step is taken exactly, as (z - z^(1-P))/P (only z^(1-P) capped, inside the unit circle), and C is smaller
  nova2: {
    species: ['u', 'v'], p: { pr: [1.5, 4], pq: [-0.3, 0.3], rr: [0.2, 1.2], rq: [-0.5, 0.5], cr: [-0.25, 0.25], ci: [-0.25, 0.25], ph0: [-0.6, 0.6], gam: [0.02, 0.5] }, log: ['gam'],
    pre: [
      'float lm = 0.5*log(max(u*u + v*v, 1e-8));', 'float ph = atan2(v, u + 1e-7) + ph0;',
      'float em = min(exp((1.0 - pr)*lm + pq*ph), 4.0);', 'float ea = (1.0 - pr)*ph - pq*lm;',
      'float ar = u - em*cos(ea);', 'float ai = v - em*sin(ea);', 'float pp = pr*pr + pq*pq;',
      'float xr = (ar*pr + ai*pq)/pp;', 'float xi = (ai*pr - ar*pq)/pp;',
    ].join('\n'),
    f: { u: 'gam*(cr - (rr*xr - rq*xi)) + (clamp(u, -3.0, 3.0) - u)/timestep', v: 'gam*(ci - (rr*xi + rq*xr)) + (clamp(v, -3.0, 3.0) - v)/timestep' },
    rest: () => [1, 0], D: { u: [0.12, 0.3], v: [0.01, 0.12] }, dt: 1, spot: ['u', -0.5], range: () => ({ u: [-1.5, 1.5], v: [-1.5, 1.5] }),
  },
  // a sparse random polynomial in u and v (or u, v, w), cubic damping keeping it bounded: the wild card. Its terms are
  // chosen when a genome is made (lit: which monomials, their coefficients are params)
  poly: {
    species: ['u', 'v'], p: { gam: [0.02, 0.5], cu: [0.5, 2], cv: [0.5, 2] }, log: ['gam'],
    f: { u: '', v: '' }, rest: () => [0, 0], D: { u: [0.01, 0.25], v: [0.01, 0.25] }, dt: 1, spot: ['u', 0.8], range: () => ({ u: [-1.5, 1.5], v: [-1.5, 1.5] }),
  },
  poly3: {
    species: ['u', 'v', 'w'], p: { gam: [0.02, 0.5], cu: [0.5, 2], cv: [0.5, 2], cw: [0.5, 2] }, log: ['gam'],
    f: { u: '', v: '', w: '' }, rest: () => [0, 0, 0], D: { u: [0.01, 0.25], v: [0.01, 0.25], w: [0.01, 0.25] }, dt: 1, spot: ['u', 0.8], range: () => ({ u: [-1.5, 1.5], v: [-1.5, 1.5], w: [-1.5, 1.5] }),
  },
};

// the monomials a polynomial's terms are drawn from
const MONO2 = ['1.0', 'u', 'v', 'u*v', 'u*u', 'v*v', 'u*u*v', 'u*v*v'];
const MONO3 = ['1.0', 'u', 'v', 'w', 'u*v', 'v*w', 'u*w', 'u*u', 'v*v', 'w*w', 'u*v*w'];

// --- the wild ones
// a tree rule: each species' reaction a sum of random expressions (tanh, sin, products, rational terms, …) of all of
// them, each with its own coefficient, held in by a cubic damping
const UN: ((a: string) => string)[] = [(a) => `tanh(${a})`, (a) => `sin(${a})`, (a) => `cos(${a})`, (a) => `(${a})*(${a})`, (a) => `abs(${a})`,
  (a) => `smoothstep(0.0, 1.0, ${a})`, (a) => `exp(-(${a})*(${a}))`, (a) => `tanh(4.0*(${a}))`];
const BI: ((a: string, b: string) => string)[] = [(a, b) => `${a}*${b}`, (a, b) => `(${a} - ${b})`, (a, b) => `(${a} + ${b})`, (a, b) => `${a}/(1.0 + ${b}*${b})`,
  (a, b) => `max(${a}, ${b})`, (a, b) => `min(${a}, ${b})`, (a, b) => `sin(3.0*${a} + ${b})`, (a, b) => `${a}*${a}*${b}`];
export function randomTree(sp: string[], depth = 0): string {
  if (depth >= 3 || Math.random() < 0.25 + 0.2 * depth) {
    const r = Math.random();
    return r < 0.75 ? pick(sp) : r < 0.95 ? f(+(Math.random() * 2 - 1).toFixed(2)) : `sin(${f(+(0.002 + Math.random() * 0.03).toFixed(4))}*time)`;
  }
  return Math.random() < 0.4 ? pick(UN)(randomTree(sp, depth + 1)) : pick(BI)(randomTree(sp, depth + 1), randomTree(sp, depth + 1));
}
// Smoke with dots (2026-12-03, Dan: no walls, they never change and he's after dynamic patterns): Smoke with solitons
// less its walls. New rules and Smoke with solitons' children are this one
{
  const S = KINETICS.smokesol;
  KINETICS.smokedots = {
    ...S, species: S.species.filter((s) => s !== 'w'), still: undefined,
    pre: S.pre!.replace('float keep = (1.0 - wv*v)*(1.0 - w);', 'float keep = 1.0 - wv*v;'),
    f: { ...S.f, u: S.f.u.replace(' + 0.5*w*(1.0 - u)', ''), v: S.f.v.replace(' - 0.5*w*v', '') },
    rest: () => [0, 0, 0, 1, 0], D: Object.fromEntries(Object.entries(S.D).filter(([s]) => s !== 'w')),
    range: () => { const r = S.range!({}); delete r.w; return r; },
  };
  delete KINETICS.smokedots.f.w;
  if (/\bw\b/.test(KINETICS.smokedots.pre! + Object.values(KINETICS.smokedots.f).join())) throw new Error('smokedots: w left');
}
/** Smoke with solitons' children are Smoke with dots: its walls dropped. */
function noWalls(g: Genome) {
  if (g.kin !== 'smokesol') return;
  g.kin = 'smokedots';
  delete g.tr.w;
  for (const t of Object.values(g.tr)) if (t.o === 'w') t.o = 'v';
  g.mods = g.mods.filter((m) => m.s !== 'w' && m.o !== 'w');
  if (g.fl) { if (g.fl.a === 'w') g.fl.a = 'v'; if (g.fl.b === 'w') g.fl.b = 'u'; }
}
const SPECIES = ['u', 'v', 'w', 'z'];
const HYB_OPS = ['laplacian', 'bilaplacian', 'x_gradient', 'y_gradient', 'gradient_mag_squared', 'north', 'south', 'east', 'west', 'north_east', 'north_west', 'south_east', 'south_west', 'north2', 'south2', 'east2', 'west2', 'sample', 'advect', 'advect_cubic'];
const rename = (t: string, m: Record<string, string>) => t.replace(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, (w) => m[w] ?? w);
// the classic two-species systems a hybrid couples
const PAIRS = ['gs', 'schnakenberg', 'brusselator', 'gierer', 'fhn', 'barkley', 'predator', 'selkov', 'lambdaomega', 'julia', 'nova2', 'oregonator', 'sinegordon', 'cgl', 'solidify'];

/** A genome's kinetics: a classic one as it is, a tree or hybrid built from its genes. */
export function kinOf(g: Genome): Kinetics {
  if (g.kin === 'tree') {
    const sp = Object.keys(g.x!.trees!), p: Record<string, Range> = { gam: [0.02, 0.5] }, fs: Record<string, string> = {}, D: Record<string, Range> = {};
    for (const s of sp) {
      const ts = g.x!.trees![s];
      ts.forEach((_t, i) => (p[`k${i}_${s}`] = [-1, 1]));
      p[`dm_${s}`] = [0.2, 2];
      fs[s] = `gam*(${ts.map((t, i) => `k${i}_${s}*${t}`).join(' + ')} - dm_${s}*${s}*${s}*${s} - 0.05*${s})`;
      D[s] = [0.005, 0.25];
    }
    // (the cubic damping holds them to about ±1.5)
    return { species: sp, p, log: ['gam'], f: fs, rest: () => sp.map(() => 0), D, dt: 1, spot: [sp[0], 0.8], range: () => Object.fromEntries(sp.map((x) => [x, [-1.5, 1.5]])) };
  }
  if (g.kin === 'hybrid') {
    const A = KINETICS[g.x!.a!], B = KINETICS[g.x!.b!];
    // B's species become w, z and its params get a 2
    // (and the floats its pre declares get a b)
    // (declared: not a cast's (float) u)
    // (an element's _hb: e plus b would be eb, a species)
    const m: Record<string, string> = { ...Object.fromEntries([...(B.pre ?? '').matchAll(/\b(?:float\d?|int)\s+(\w+)\s*[=;,]/g)].map(([, x]) => [x, B.own ? `${x}_hb` : `${x}b`])), u: 'w', v: 'z' };
    for (const k of Object.keys(B.p)) m[k] = `${k}2`;
    // (and the operators on its species: laplacian_u → laplacian_w, and so on, for kinetics that write their own)
    // (species past two, a clock say: B's get a 2)
    const xa = A.species.slice(2), xb = B.species.slice(2);
    for (const s of xb) m[s] = `${s}2`;
    for (const op of HYB_OPS) for (const [s, t] of [['u', 'w'], ['v', 'z'], ...xb.map((x) => [x, `${x}2`])]) m[`${op}_${s}`] = `${op}_${t}`;
    // (an element's operators on its species, whatever they are: sample_u → sample_w, and so on)
    if (B.own) for (const t of [B.pre ?? '', ...Object.values(B.f)]) for (const [w] of t.matchAll(/\b[A-Za-z_]\w*\b/g)) if (!m[w]) for (const s of B.species) if (w.endsWith(`_${s}`) && w.length > s.length + 1) m[w] = w.slice(0, -s.length) + m[s];
    const p: Record<string, Range> = { ...A.p, ...Object.fromEntries(Object.entries(B.p).map(([k, r]) => [m[k], r])) };
    const fs: Record<string, string> = { ...A.f };
    for (const [s, t] of Object.entries(B.f)) fs[m[s]] = rename(t, m);
    const range = (q: Record<string, number>): Record<string, Range> => {
      const a = A.range?.(q) ?? {}, b = B.range?.(Object.fromEntries(Object.keys(B.p).map((k) => [k, q[m[k]]]))) ?? {};
      return { ...a, ...(b.u ? { w: b.u } : {}), ...(b.v ? { z: b.v } : {}), ...Object.fromEntries(xb.filter((x) => b[x]).map((x) => [`${x}2`, b[x]])) };
    };
    // v2: each coupling reads its species as -1..1 over their ranges, and pushes the target by up to its own span
    // at its own system's rate (so a Gray-Scott v and a Brusselator w, ten times the size, couple evenly)
    const rateA = A.rate ?? 'gam', rateB = rename(B.rate ?? 'gam', m);
    // coupling strategies (Dan, 2026-12-04: the ways reagents couple, by diffusion rates and the like): "t|e" adds e to
    // t's reaction (as first made); "S:t|e" with e (read as -1..1 over its range) D: scaling t's diffusion rate (its
    // Laplacian, wherever it's used), P: scaling the param t (as Dan's Ready c_to_F, c_to_k), G: pacing t's reaction,
    // X: pushing t by e's Laplacian (cross-diffusion), A: carrying t up or down e's slope
    const retune: Record<string, string> = {};
    (g.x!.couple ?? []).forEach((c, i) => {
      const st = /^([A-Z]):([^|]+)\|(.+)$/.exec(c);
      const [t, e] = st ? [st[2], st[3]] : c.split('|');
      p[`h${i}`] = (g.v ?? 1) >= 2 ? [-1, 1] : [-0.3, 0.3];
      if ((g.v ?? 1) < 2) { fs[t] = `${fs[t]} + h${i}*(${e})`; return; }
      // (from the genome's params where it has them yet, else their ranges' middles)
      const rg = range({ ...Object.fromEntries(Object.keys(p).map((k) => [k, (p[k][0] + p[k][1]) / 2])), ...g.p });
      const cen = (x: string) => { const [lo, hi] = rg[x] ?? [0, 1]; return `(${by(f(2 / Math.max(hi - lo, 0.05)))}${less(x, (lo + hi) / 2)})`; };
      if (st) {
        const sp = (x: string) => { const [l, u] = rg[x] ?? [0, 1]; return Math.max(u - l, 0.05); };
        const h = `h${i}`, n = `tanh(${cen(e)})`, lap = `laplacian_${t}`;
        if (st[1] === 'D') retune[lap] = `(1.0 + 0.9*${h}*${n})*${retune[lap] ?? lap}`;
        else if (st[1] === 'P') retune[t] = `(${retune[t] ?? t}*(1.0 + 0.5*${h}*${n}))`;
        else if (st[1] === 'G') fs[t] = `(${fs[t]})*(1.0 + 0.9*${h}*${n})`;
        else if (st[1] === 'X') fs[t] = `${fs[t]} + ${h}*0.2*${by(f(sp(t) / sp(e)))}laplacian_${e}`;
        else if (st[1] === 'A') {
          const v = (a: string, b: string) => `${h}*tanh(${by(f(4 / sp(e)))}0.5*(${a}_${e} - ${b}_${e}))`;
          fs[t] = `${fs[t]} + (sample_${t}(-${v('east', 'west')}, -${v('north', 'south')}) - ${t})/timestep`;
        }
        return;
      }
      const [lo, hi] = rg[t] ?? [0, 1];
      fs[t] = `${fs[t]} + h${i}*${t < 'w' ? rateA : rateB}*${by(f(Math.max(hi - lo, 0.05)))}(${rename(e, Object.fromEntries(SPECIES.map((x) => [x, cen(x)])))})`;
    });
    const D: Record<string, Range> = { ...A.D, w: B.D.u, z: B.D.v, ...Object.fromEntries(xb.map((x) => [`${x}2`, B.D[x]])) };
    const still = [...(A.still ?? []), ...(B.still ?? []).map((x) => m[x] ?? x)];
    // (an element's own values, start, painted params and spreading, B's renamed)
    const mp = (x: string) => m[x] ?? x, el = A.own || B.own;
    const els: Partial<Kinetics> = el ? {
      def: { ...A.def, ...Object.fromEntries(Object.entries(B.def ?? {}).map(([k, v]) => [mp(k), v])) },
      own: [...(A.own ?? []), ...(B.own ?? []).map(mp)],
      initial: [...(A.initial ?? []), ...(B.initial ?? []).map((o) => ({ ...o, chem: mp(o.chem) }))],
      paint: [...(A.paint ?? []), ...(B.paint ?? []).map(mp)].slice(0, 7),
      ...(A.spectral || B.spectral ? { spectral: true } : {}), ...(A.discrete || B.discrete ? { discrete: true } : {}),
    } : {};
    return {
      ...els, ...(Object.keys(retune).length ? { retune } : {}),
      species: ['u', 'v', 'w', 'z', ...xa, ...xb.map((x) => `${x}2`)], p, log: [...(A.log ?? []), ...(B.log ?? []).map((k) => m[k])], f: fs,
      ...(still.length ? { still } : {}),
      pre: [A.pre, B.pre && rename(B.pre, m)].filter(Boolean).join('\n') || undefined,
      rest: (q) => { const ra = A.rest(q), rb = B.rest(Object.fromEntries(Object.keys(B.p).map((k) => [k, q[m[k]]]))); return [ra[0], ra[1], rb[0], rb[1], ...ra.slice(2), ...rb.slice(2)]; },
      D, dt: Math.min(A.dt, B.dt), spot: A.spot, range,
    };
  }
  return KINETICS[g.kin];
}
const coupling = (a?: string, b?: string) => {
  if (!a || !b || Math.random() < 0.35) {
    const t = pick(SPECIES), src = SPECIES.filter((x) => (t < 'w') !== (x < 'w'));
    return `${t}|${Math.random() < 0.5 ? pick(src) : Math.random() < 0.5 ? `${pick(src)}*${t}` : `tanh(${pick(src)} - ${t})`}`;
  }
  // (a strategy: one side's species (or param) moved by one of the other's species)
  const A = KINETICS[a], B = KINETICS[b];
  const sa = A.species.filter((x) => !A.still?.includes(x)), sb = B.species.filter((x) => !B.still?.includes(x)).map((x) => (x === 'u' ? 'w' : x === 'v' ? 'z' : `${x}2`));
  const onA = Math.random() < 0.5, t = pick(onA ? sa : sb), e = pick(onA ? sb : sa);
  const k = pickW(COUPLE);
  if (k === 'P') return `P:${pick(onA ? Object.keys(A.p) : Object.keys(B.p).map((x) => `${x}2`))}|${e}`;
  return `${k}:${t}|${e}`;
};
// (how often each strategy: diffusion rate and param most, as Dan's Ready patterns do)
const COUPLE = { D: { w: 3 }, P: { w: 3 }, G: { w: 1 }, X: { w: 1 }, A: { w: 1 } };

/** Transport operators: what each species does besides react. `o` operators read another species; `lit` ones fix a
 *  structural number (a radius, an angle) into the formula. Each gives its term and its own params' ranges. */
interface Transport {
  w: number;
  o?: boolean;
  p: (s: string, D: Range) => Record<string, Range>;
  lit?: () => Record<string, number>;
  term: (s: string, o: string, lit: Record<string, number>, k: Scale) => string;
  /** floats it needs first */
  pre?: (s: string, o: string, lit: Record<string, number>, k: Scale) => string;
}
/** Each species' typical span (its kinetics' range), so that operators coupling species of different sizes (Gray-Scott's
 *  v in 0-0.5, FitzHugh-Nagumo's u in ±2) read their inputs normalised and scale what they put out to the species they
 *  feed (Dan, 2026-12-01). Every factor is a literal, and all are 1 (and lo 0) for v1 genomes, which compile as made. */
export interface Scale {
  v2: boolean;
  /** span and bottom of x's range, as literals */
  sp: (x: string) => string;
  lo: (x: string) => string;
  /** 1/span, span squared, 1/span squared, and span a / span b */
  inv: (x: string) => string;
  sq: (x: string) => string;
  isq: (x: string) => string;
  r: (a: string, b: string) => string;
  /** x read as 0-1 over its range (raw for v1) */
  n: (x: string) => string;
}
// a factor written in front of a term: nothing for 1
const by = (fac: string) => (fac === '1.0' ? '' : `${fac}*`);
// x less lo, tidily
const less = (x: string, lo: number) => (lo === 0 ? x : lo < 0 ? `(${x} + ${f(-lo)})` : `(${x} - ${f(lo)})`);
// a float literal (rounded to 6 figures, and never a bare integer)
const f = (x: number) => { const y = +x.toPrecision(6); return Number.isInteger(y) ? y.toFixed(1) : String(y); };
const grad = (r: string, axis: 'x' | 'y') => (axis === 'x' ? `0.5*(sample_${r}(1.0, 0.0) - sample_${r}(-1.0, 0.0))` : `0.5*(sample_${r}(0.0, 1.0) - sample_${r}(0.0, -1.0))`);
const dd = (r: string, axis: 'x' | 'y') => (axis === 'x' ? `(sample_${r}(1.0, 0.0) + sample_${r}(-1.0, 0.0) - 2.0*${r})` : `(sample_${r}(0.0, 1.0) + sample_${r}(0.0, -1.0) - 2.0*${r})`);
const dxy = (r: string) => `0.25*(sample_${r}(1.0, 1.0) - sample_${r}(1.0, -1.0) - sample_${r}(-1.0, 1.0) + sample_${r}(-1.0, -1.0))`;
// the mean of o on a circle r out, from 12 points (rounder than 8)
const circle = (o: string, r: number) => `(${Array.from({ length: 12 }, (_, k) => `sample_${o}(${f(r * Math.cos((k * Math.PI) / 6))}, ${f(r * Math.sin((k * Math.PI) / 6))})`).join(' + ')})/12.0`;
// the most and least of s's 8 neighbours (the diagonals 1 out, not 1.4: rounder)
const extremes = (s: string) => {
  const n = ['1.0, 0.0', '-1.0, 0.0', '0.0, 1.0', '0.0, -1.0', '0.7071, 0.7071', '-0.7071, 0.7071', '0.7071, -0.7071', '-0.7071, -0.7071'].map((o) => `sample_${s}(${o})`);
  const fold = (f: string) => n.slice(1).reduce((a, b) => `${f}(${a}, ${b})`, n[0]);
  return `float mx_${s} = ${fold('max')};\nfloat mn_${s} = ${fold('min')};`;
};
export const TRANSPORT: Record<string, Transport> = {
  lap: { w: 8, p: (s, D) => ({ [`D_${s}`]: D }), term: (s) => `D_${s}*laplacian_${s}` },
  none: { w: 1, p: () => ({}), term: () => '0.0' },
  // Swift-Hohenberg-like: diffusion (sometimes negative: growth at a wavelength) checked by a fourth-order term
  bilap: { w: 2, p: (s, D) => ({ [`D_${s}`]: [-0.1, D[1]], [`E_${s}`]: [0.001, 0.02] }), term: (s) => `D_${s}*laplacian_${s} - E_${s}*bilaplacian_${s}` },
  cross: { w: 2, o: true, p: (s, D) => ({ [`D_${s}`]: D, [`X_${s}`]: [-0.1, 0.1] }), term: (s, o, _l, k) => `D_${s}*laplacian_${s} + X_${s}*${by(k.r(s, o))}laplacian_${o}` },
  // spreading faster along one direction (at angle th) than across it
  // (Dan, 2026-12-01: an instant no to anything that looks anisotropic. Kept for old genomes, never picked, as are
  // drift, warp and vec)
  aniso: {
    w: 0, p: (s, D) => ({ [`D_${s}`]: D, [`an_${s}`]: [0.1, 1.9] }), lit: () => ({ th: Math.random() * Math.PI }),
    term: (s, _o, l) => {
      const c = f(Math.cos(l.th)), n = f(Math.sin(l.th)), mc = f(-Math.cos(l.th)), mn = f(-Math.sin(l.th));
      return `D_${s}*(an_${s}*(sample_${s}(${c}, ${n}) + sample_${s}(${mc}, ${mn}) - 2.0*${s}) + (2.0 - an_${s})*(sample_${s}(${mn}, ${c}) + sample_${s}(${n}, ${mc}) - 2.0*${s}))`;
    },
  },
  // nonlocal: pulled toward (or, negative, pushed from) the mean on a ring rr cells out, of itself or another
  ring: {
    w: 2, o: true, p: (s, D) => ({ [`D_${s}`]: D, [`R_${s}`]: [-0.15, 0.15] }), lit: () => ({ rr: 2 + Math.random() * 8 }),
    pre: (s, o, l) => {
      const r = f(l.rr), m = f(-l.rr), d = f(l.rr * Math.SQRT1_2), md = f(-l.rr * Math.SQRT1_2);
      return `float ring_${s} = 0.125*(sample_${o}(${r}, 0.0) + sample_${o}(${m}, 0.0) + sample_${o}(0.0, ${r}) + sample_${o}(0.0, ${m}) + sample_${o}(${d}, ${d}) + sample_${o}(${md}, ${d}) + sample_${o}(${d}, ${md}) + sample_${o}(${md}, ${md}));`;
    },
    term: (s, o, _l, k) => `D_${s}*laplacian_${s} + R_${s}*${by(k.r(s, o))}(ring_${s} - ${o})`,
  },
  // chemotaxis: drifting up (or down) the other species' gradient, -chi div(s grad o)
  chemo: {
    w: 2, o: true, p: (s, D) => ({ [`D_${s}`]: D, [`chi_${s}`]: [-0.5, 0.5] }),
    term: (s, o, _l, k) => `D_${s}*laplacian_${s} - chi_${s}*${by(k.inv(o))}(${s}*laplacian_${o} + ${grad(s, 'x')}*${grad(o, 'x')} + ${grad(s, 'y')}*${grad(o, 'y')})`,
  },
  // carried along the other species' gradient turned by an angle: round its contours at 90°, up or down them at 0, 180
  swirl: {
    w: 2, o: true, p: (s, D) => ({ [`D_${s}`]: D, [`sw_${s}`]: [-3, 3] }), lit: () => ({ th: Math.random() * 2 * Math.PI }),
    pre: (s, o, l, k) => `float gx_${s} = ${grad(o, 'x')};\nfloat gy_${s} = ${grad(o, 'y')};\nfloat vx_${s} = sw_${s}*${by(k.inv(o))}(${f(Math.cos(l.th))}*gx_${s} - ${f(Math.sin(l.th))}*gy_${s});\nfloat vy_${s} = sw_${s}*${by(k.inv(o))}(${f(Math.sin(l.th))}*gx_${s} + ${f(Math.cos(l.th))}*gy_${s});`,
    term: (s) => `D_${s}*laplacian_${s} + (advect_${s}(vx_${s}, vy_${s}) - ${s})/timestep`,
  },
  // a steady drift, at angle th
  drift: {
    w: 0, p: (s, D) => ({ [`D_${s}`]: D, [`dr_${s}`]: [0.02, 0.3] }), lit: () => ({ th: Math.random() * 2 * Math.PI }),
    term: (s, _o, l) => `D_${s}*laplacian_${s} + (advect_${s}(dr_${s}*${f(Math.cos(l.th))}, dr_${s}*${f(Math.sin(l.th))}) - ${s})/timestep`,
  },
  // spreading faster (or slower) where there's more of it: the Laplacian of s + nl s²/2
  nonlin: {
    w: 2, p: (s, D) => ({ [`D_${s}`]: [D[0], D[1] / 2], [`nl_${s}`]: [-0.9, 3] }),
    term: (s, _o, _l, k) => `D_${s}*(max(1.0 + nl_${s}*${by(k.inv(s))}${s}, 0.05)*laplacian_${s} + nl_${s}*${by(k.inv(s))}gradient_mag_squared_${s})`,
  },
  // (s, o) as a vector field, s its x or y part (ax): grad-div (squeezing: spreads along the field) and minus
// curl-curl (shearing: spreads across it), an elastic medium's two halves; equal, they'd make an ordinary Laplacian
  vec: {
    w: 0, o: true, p: (s, D) => ({ [`D_${s}`]: [0, D[1] / 2], [`gd_${s}`]: [-0.05, 0.12], [`cc_${s}`]: [-0.05, 0.12] }), lit: () => ({ ax: Math.random() < 0.5 ? 0 : 1 }),
    term: (s, o, l) => {
      const [a, b] = l.ax ? [dd(s, 'y'), dd(s, 'x')] : [dd(s, 'x'), dd(s, 'y')];
      return `D_${s}*laplacian_${s} + gd_${s}*(${a} + ${dxy(o)}) + cc_${s}*(${b} - ${dxy(o)})`;
    },
  },
  // the curvature of o's contours, div(grad o/|grad o|), pushing s: fed at o's bulges, starved in its dents
  // (or, negative, the other way round); scaled by |grad s|, it moves s's own fronts like a curvature flow
  curv: {
    w: 2, o: true, p: (s, D) => ({ [`D_${s}`]: D, [`cv_${s}`]: [-0.3, 0.3] }), lit: () => ({ fr: Math.random() < 0.5 ? 0 : 1 }),
    pre: (s, o) => `float ox_${s} = ${grad(o, 'x')};\nfloat oy_${s} = ${grad(o, 'y')};\nfloat og_${s} = ox_${s}*ox_${s} + oy_${s}*oy_${s} + 1e-6;\nfloat ka_${s} = clamp((${dd(o, 'x')}*oy_${s}*oy_${s} - 2.0*ox_${s}*oy_${s}*${dxy(o)} + ${dd(o, 'y')}*ox_${s}*ox_${s})/(og_${s}*sqrt(og_${s})), -2.0, 2.0);`,
    term: (s, _o, l, k) => `D_${s}*laplacian_${s} + cv_${s}*${l.fr ? `ka_${s}*sqrt(gradient_mag_squared_${s})*4.0` : `${by(k.sp(s))}ka_${s}`}`,
  },
  // sharpening: a shock filter (Kramer-Bruckner's), s pushed toward its neighbours' most where it's a bump (curving
  // down) and their least where it's a dip, so edges steepen; never past the neighbours, so it can't blow up
  shock: {
    w: 2, p: (s, D) => ({ [`D_${s}`]: [0, D[1] / 2], [`sk_${s}`]: [0.02, 0.3] }),
    pre: (s) => extremes(s),
    term: (s, _o, _l, k) => `D_${s}*laplacian_${s} + sk_${s}*mix(mx_${s} - ${s}, mn_${s} - ${s}, 0.5 + 0.5*tanh(20.0*${by(k.inv(s))}laplacian_${s}))`,
  },
  // sharpening too: Perona-Malik, diffusing across small steps but hardly across big ones (bigger than pk), where it
  // runs backward and steepens them
  pm: {
    w: 2, p: (s, D) => ({ [`D_${s}`]: D, [`pk_${s}`]: [0.02, 0.5] }),
    term: (s, _o, _l, k) => `D_${s}*(${['1.0, 0.0', '-1.0, 0.0', '0.0, 1.0', '0.0, -1.0'].map((o) => { const d = `(sample_${s}(${o}) - ${s})`; return `${d}/(1.0 + ${d}*${d}/(${by(k.sq(s))}pk_${s}*pk_${s}))`; }).join(' + ')})`,
  },
  // grassfire: s spreading out as the most of its neighbours (dilation), or eaten in as the least (erosion)
  dilate: {
    w: 2, p: (s, D) => ({ [`D_${s}`]: [0, D[1] / 2], [`dl_${s}`]: [0, 0.1], [`er_${s}`]: [0, 0.1] }),
    pre: (s) => extremes(s),
    term: (s) => `D_${s}*laplacian_${s} + dl_${s}*(mx_${s} - ${s}) + er_${s}*(mn_${s} - ${s})`,
  },
  // Cahn-Hilliard: conserved, s unmixing into two phases (either side of c) that coarsen, their walls ch thick
  ch: {
    w: 2, p: (s) => ({ [`ch_${s}`]: [0.01, 0.06], [`cm_${s}`]: [0, 1], [`ca_${s}`]: [0.05, 0.5], [`E_${s}`]: [0.001, 0.02] }),
    term: (s, _o, _l, k) => {
      // (c over s's range, and the cube back to s's size)
      const cm = k.v2 ? `(${k.lo(s)} + cm_${s}*${k.sp(s)})` : `cm_${s}`;
      const c = (x: string) => `(${x} - ${cm})*(${x} - ${cm})*(${x} - ${cm})`, n = ['1.0, 0.0', '-1.0, 0.0', '0.0, 1.0', '0.0, -1.0'].map((o) => c(`sample_${s}(${o})`));
      const cubes = `${n.join(' + ')} - 4.0*${c(s)}`;
      return `ch_${s}*(${k.v2 ? `${by(k.isq(s))}(${cubes})` : cubes} - ca_${s}*laplacian_${s}) - E_${s}*bilaplacian_${s}`;
    },
  },
  // KPZ: growth where s is steep ((kp/2)|grad s|^2), the fronts going cusped and faceted
  kpz: {
    w: 2, p: (s, D) => ({ [`D_${s}`]: D, [`kp_${s}`]: [-0.5, 0.5] }),
    term: (s, _o, _l, k) => `D_${s}*laplacian_${s} + kp_${s}*${by(k.inv(s))}gradient_mag_squared_${s}`,
  },
  // eikonal: s's fronts moving at a steady speed ek along their normal (out, or in), like a burning edge
  eik: {
    w: 2, p: (s, D) => ({ [`D_${s}`]: [0, D[1] / 2], [`ek_${s}`]: [-0.2, 0.2] }),
    term: (s) => `D_${s}*laplacian_${s} + ek_${s}*sqrt(gradient_mag_squared_${s})`,
  },
  // a Mexican hat: pulled toward o's mean on a near circle and pushed from its mean on a far one (excite near,
  // inhibit far), the classic recipe for spots and stripes at a set size, here in one species' transport
  mexhat: {
    w: 2, o: true, p: (s, D) => ({ [`D_${s}`]: [0, D[1] / 2], [`mh_${s}`]: [0.02, 0.15], [`mf_${s}`]: [0.3, 1.2] }), lit: () => { const r1 = 1.5 + Math.random() * 3; return { r1, r2: r1 * (1.8 + Math.random() * 1.5) }; },
    pre: (s, o, l) => `float mhn_${s} = ${circle(o, l.r1)};\nfloat mhf_${s} = ${circle(o, l.r2)};`,
    term: (s, o, _l, k) => `D_${s}*laplacian_${s} + mh_${s}*${by(k.r(s, o))}(mhn_${s} - ${o} - mf_${s}*(mhf_${s} - ${o}))`,
  },
  // fractional (heavy-tailed) spreading: pulled toward its means on circles 1, 2, 4, 8 and 16 out, the far ones weighted
  // 2^-(fa k): fa small spreads in long jumps (Levy flights), fa big is nearly ordinary diffusion
  frac: {
    w: 2, p: (s, D) => ({ [`D_${s}`]: D, [`fa_${s}`]: [0.3, 2] }),
    term: (s) => `D_${s}*(${[1, 2, 4, 8, 16].map((r, k) => `pow(2.0, -fa_${s}*${f(k)})*(${circle(s, r)} - ${s})`).join(' + ')})`,
  },
  // the p-Laplacian, div(|grad s|^(p-2) grad s), by neighbour differences, normalised to plain diffusion for steps
  // under 0.1 (so it's stable): p under 2 hardly spreads big steps, so edges stay steep and tops flatten (terraces),
  // over 2 spreads them fast (to 4 times)
  plap: {
    w: 2, p: (s, D) => ({ [`D_${s}`]: D, [`pp_${s}`]: [1.2, 3] }),
    term: (s, _o, _l, k) => `D_${s}*(${['1.0, 0.0', '-1.0, 0.0', '0.0, 1.0', '0.0, -1.0'].map((o) => { const d = `(sample_${s}(${o}) - ${s})`; return `${d}*min(pow(1.0 + 100.0*${by(k.isq(s))}${d}*${d}, 0.5*pp_${s} - 1.0), 4.0)`; }).join(' + ')})`,
  },
  // pulled toward itself ro cells away, the offset turning round in time: a nonlocal coupling that orbits
  // (Dan, 2026-12-01: not keen on neighbourhoods that keep rotating; kept for old genomes, never picked)
  orbit: {
    w: 0, p: (s, D) => ({ [`D_${s}`]: D, [`O_${s}`]: [0, 0.2], [`ow_${s}`]: [-0.05, 0.05] }), lit: () => ({ ro: 2 + Math.random() * 10 }),
    term: (s, _o, l) => `D_${s}*laplacian_${s} + O_${s}*(sample_${s}(${f(l.ro)}*cos(ow_${s}*time), ${f(l.ro)}*sin(ow_${s}*time)) - ${s})`,
  },
  // pulled toward itself at an offset set by the other species: the other one warps it
  warp: {
    w: 0, o: true, p: (s, D) => ({ [`D_${s}`]: D, [`W_${s}`]: [0, 0.3], [`wa_${s}`]: [-6, 6] }), lit: () => ({ th: Math.random() * 2 * Math.PI }),
    term: (s, o, l) => `D_${s}*laplacian_${s} + W_${s}*(sample_${s}(wa_${s}*${o}*${f(Math.cos(l.th))}, wa_${s}*${o}*${f(Math.sin(l.th))}) - ${s})`,
  },
  // phase coupling with the neighbours (as Kuramoto oscillators): sin of the differences
  phase: {
    w: 1, p: (s, D) => ({ [`D_${s}`]: [0, D[1] / 2], [`K_${s}`]: [-0.3, 0.3] }),
    // (v2: s's span read as a half turn, the sum scaled back to s's size)
    term: (s, _o, _l, k) => {
      const [a, b] = k.v2 ? [f(Math.PI / +k.sp(s)), f(+k.sp(s) / Math.PI)] : ['1.0', '1.0'];
      return `D_${s}*laplacian_${s} + K_${s}*${by(b)}(${['1.0, 0.0', '-1.0, 0.0', '0.0, 1.0', '0.0, -1.0'].map((o) => (k.v2 ? `sin(${by(a)}(sample_${s}(${o}) - ${s}))` : `sin(sample_${s}(${o}) - ${s})`)).join(' + ')})`;
    },
  },
  // an annulus: pulled toward (or pushed from) o's mean over a band r1-r2 out, the cell's own area left out
  annulus: {
    // (pushed from it, s runs away faster than most reactions pull it back: less that way)
    w: 3, o: true, p: (s, D) => ({ [`D_${s}`]: [0, D[1] / 2], [`ab_${s}`]: [-0.1, 0.3] }),
    lit: () => { const r1 = 1.5 + Math.random() * 3.5; return { r1, r2: Math.min(12, r1 * (1.5 + Math.random() * 1.5)) }; },
    pre: (s, o, l) => `float ann_${s} = ${bandMean(o, l.r1, l.r2)};`,
    term: (s, o, _l, k) => `D_${s}*laplacian_${s} + ab_${s}*${by(k.r(s, o))}(ann_${s} - ${o})`,
  },
  // a windmill: o's mean along m arms curving out to R (tw radians a cell: a twisted windmill), the same at every
  // m-th turn, and handed (so it can turn things)
  windmill: {
    w: 2, o: true, p: (s, D) => ({ [`D_${s}`]: [0, D[1] / 2], [`wm_${s}`]: [-0.3, 0.3] }),
    lit: () => ({ m: 3 + Math.floor(Math.random() * 5), tw: (0.15 + Math.random() * 0.45) * (Math.random() < 0.5 ? -1 : 1), R: 4 + Math.random() * 7, ph: Math.random() * 2 * Math.PI }),
    pre: (s, o, l) => {
      const pts: string[] = [];
      for (let a = 0; a < l.m; a++) for (let r = 1.5; r <= l.R + 1e-6; r += 1.5) { const t = l.ph + (2 * Math.PI * a) / l.m + l.tw * r; pts.push(`sample_${o}(${f(r * Math.cos(t))}, ${f(r * Math.sin(t))})`); }
      return `float wml_${s} = (${pts.join(' + ')})/${f(pts.length)};`;
    },
    term: (s, o, _l, k) => `D_${s}*laplacian_${s} + wm_${s}*${by(k.r(s, o))}(wml_${s} - ${o})`,
  },
  // diffusing faster or slower where the other species is
  gated: {
    w: 2, o: true, p: (s, D) => ({ [`D_${s}`]: D, [`dg_${s}`]: [-0.95, 0.95] }),
    term: (s, o, _l, k) => `D_${s}*(1.0 + dg_${s}*tanh(${k.v2 ? `(2.0*${k.n(o)} - 1.0)*2.0` : o}))*laplacian_${s}`,
  },
};

/** Rules of a retired kinetics, by their summaries (Lenia: Dan doesn't like its sharp features), never made or bred. */
export const RETIRED_KIN = /^lenia\b/;
/** And with a retired operator too (orbit, and the anisotropic ones). */
export const RETIRED = new RegExp(`^lenia\\b| (${Object.entries(TRANSPORT).filter(([, t]) => t.w === 0).map(([k]) => k).join('|')})\\b`);

/** Modifiers: each n-numbered, so a genome can have several. Some add a species. */
interface Mod {
  w: number;
  o?: boolean;
  p: (n: number) => Record<string, Range>;
  /** a species it adds */
  adds?: (n: number, s: string) => string;
}
export const MODS: Record<string, Mod> = {
  // a slow memory of s (diffusing a little), fed back into o
  memory: { w: 3, o: true, p: (n) => ({ [`em${n}`]: [0.001, 0.05], [`cm${n}`]: [-0.1, 0.1], [`Dm${n}`]: [0, 0.1] }), adds: (n) => `m${n}` },
  // s with momentum: a wave-like medium (its velocity q, damped)
  inertia: { w: 1, p: (n) => ({ [`gi${n}`]: [0.02, 0.5] }), adds: (n) => `q${n}` },
  // s's reaction squashed by tanh: no runaway
  saturate: { w: 2, p: (n) => ({ [`sat${n}`]: [1, 20] }) },
  // a beat: s nudged up and down in time
  forcing: { w: 1, p: (n) => ({ [`fa${n}`]: [0.001, 0.02], [`fw${n}`]: [0.005, 0.2] }) },
  // a switch: s pushed where o is over a threshold
  threshold: { w: 2, o: true, p: (n) => ({ [`tc${n}`]: [-0.05, 0.05], [`t0${n}`]: [0, 1], [`tw${n}`]: [0.01, 0.3] }) },
  // s's reaction only (or mostly) where o is high
  gate: { w: 2, o: true, p: (n) => ({ [`ga${n}`]: [0.3, 1], [`gt${n}`]: [-0.5, 1] }) },
  // a twist: odd (chiral) diffusion between s and o, each pushed by the other's Laplacian with opposite signs,
  // as in the complex Ginzburg-Landau's imaginary diffusion or Schrodinger's waves; it turns patterns one way
  twist: { w: 2, o: true, p: (n) => ({ [`om${n}`]: [-0.1, 0.1] }) },
  // conserved: s's reaction moved around rather than made or destroyed (Cahn-Hilliard style: s changes by minus the
  // Laplacian of its reaction, which cr carries a step behind), cf of the plain reaction left in
  conserve: { w: 2, p: (n) => ({ [`cv${n}`]: [0.05, 0.6], [`cf${n}`]: [0, 0.6] }), adds: (n) => `cr${n}` },
  // telegraph (Cattaneo): s's transport, whatever it is, given a lag (tg, relaxing to it over tau steps): spreading
  // with a top speed, its fronts going out as waves
  telegraph: { w: 2, p: (n) => ({ [`tau${n}`]: [1, 20] }), adds: (n) => `tg${n}` },
  // waves: inertia stepped symplectically (the momentum first): its high notes don't grow by themselves
  wave: { w: 2, p: (n) => ({ [`gv${n}`]: [0.1, 1] }), adds: (n) => `qw${n}` },
  // a patchy medium: one of the kinetics' params varies over space (a frozen smooth-noise field)
  hetero: { w: 2, p: (n) => ({ [`hv${n}`]: [0.1, 1.2] }), adds: (n) => `hz${n}` },
  // one of the kinetics' params switches back and forth in time
  switch: { w: 2, p: (n) => ({ [`sv${n}`]: [0.05, 0.5], [`sf${n}`]: [0.002, 0.05] }) },
  // after Dan's historyWave moreLifelike: a slow trail laid down by s (filling to 1, fading, spreading a little)
  // that bends one of the kinetics' params where it lies, so movers can't go back over their own tracks
  trail: { w: 3, p: (n) => ({ [`et${n}`]: [0.002, 0.05], [`dt${n}`]: [0.0002, 0.005], [`Dt${n}`]: [0, 0.02], [`ct${n}`]: [-0.9, 0.9] }), adds: (n) => `tr${n}` },
  // and its wake: a damped wave (height wk, velocity wv) driven by s's edges (its Laplacian: no build-up under
  // still shapes), bending a param as it ripples past
  wake: { w: 2, p: (n) => ({ [`cw${n}`]: [0.05, 0.4], [`gw${n}`]: [0.001, 0.03], [`ow${n}`]: [0.0005, 0.01], [`bw${n}`]: [0.05, 1], [`kw${n}`]: [-0.4, 0.4] }), adds: (n) => `wk${n}` },
};

// --- random choice
const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const pickW = (m: Record<string, { w: number }>) => {
  const e = Object.entries(m), t = e.reduce((s, [, v]) => s + v.w, 0);
  let x = Math.random() * t;
  for (const [k, v] of e) if ((x -= v.w) < 0) return k;
  return e[0][0];
};
const inRange = (r: Range, log = false) => (log && r[0] > 0 ? Math.exp(Math.log(r[0]) + Math.random() * (Math.log(r[1]) - Math.log(r[0]))) : r[0] + Math.random() * (r[1] - r[0]));

/** Every param's range in this genome (its kinetics', transports', modifiers'). */
// the fluid's params: vorticity viscosity and friction, and each source's strength (sized for drifts of ~0.05-0.5 cells
// a step: chemistry's own fronts move ~0.1)
// (floors: with both friction and viscosity low, vorticity piled up at the grid's scale and blew up)
const FLUID_P: Record<string, Range> = { fnu: [0.05, 0.25], ffr: [0.008, 0.05] }, FLUID_SRC: Record<string, Record<string, Range>> = { buoy: { fbo: [-0.02, 0.02] }, jac: { fjc: [-0.3, 0.3] }, spin: { fsp: [-0.004, 0.004] },
  // (buoyancy with its down from the sim, Dan 2026-12-03: only ever up was a bit fake; the same strength as buoy's,
  // |down| ≤ 1: tilt, b's value turns it (ftw turns across b's span, fang at none); pull, down b's slope; follow, down
  // along the flow, turned by fang)
  tilt: { fbo: [-0.02, 0.02], ftw: [0.3, 2], fang: [0, 6.2832] }, pull: { fbo: [-0.02, 0.02] }, follow: { fbo: [-0.02, 0.02], fang: [0, 6.2832] } };
// (what new rules are dealt: buoyancy only ever up isn't, the old rules keep theirs)
const SRC_NEW = ['tilt', 'pull', 'follow', 'jac', 'spin'] as const;
/** Can this kinetics live in a fluid: not one of the FFT ones (the flow takes both channels). */
export const fluidOK = (g: Genome) => !kinOf(g).spectral;
/** The genome in a fluid, one or two sources stirring it. */
export function withFluid(g: Genome): Genome {
  const K = kinOf(g), sp = K.species.filter((s) => !K.still?.includes(s));
  // (one buoyancy at most: they'd share fbo)
  const buoy = pick(['tilt', 'pull', 'follow'] as const);
  const src = SRC_NEW.filter((t) => (['tilt', 'pull', 'follow'].includes(t) ? t === buoy && Math.random() < 0.6 : Math.random() < 0.5));
  // (b other than a where there's a choice: a's slopes crossing its own are nothing)
  const a = pick(sp), b = sp.length > 1 ? pick(sp.filter((s) => s !== a)) : a;
  g.fl = { src: src.length ? src : [pick([buoy, 'jac', 'spin'] as const)], a, b };
  // (the bilaplacian can't share the FFT with the flow)
  for (const [s, t] of Object.entries(g.tr)) if (FFT_CLASH.has(t.op)) g.tr[s] = { op: 'lap', lit: t.lit };
  for (const [k, r] of Object.entries(ranges(g))) if (g.p[k] === undefined) g.p[k] = inRange(r, isLog(g, k));
  return g;
}
export function ranges(g: Genome): Record<string, Range> {
  const K = kinOf(g), out: Record<string, Range> = { ...K.p };
  if (g.fl) { Object.assign(out, FLUID_P); for (const s of g.fl.src) Object.assign(out, FLUID_SRC[s]); }
  for (const [s, t] of Object.entries(g.tr)) Object.assign(out, TRANSPORT[t.op].p(s, K.D[s] ?? [0.01, 0.25]));
  for (const m of g.mods) Object.assign(out, MODS[m.op].p(m.n));
  if (g.kin.startsWith('poly')) for (const k of Object.keys(g.p)) if (/^c\d+_/.test(k)) out[k] = [-1, 1];
  return out;
}
const isLog = (g: Genome, k: string) => (kinOf(g).log ?? []).includes(k) || k === 'fnu' || k === 'ffr' || /^(em|gi|fw|et|dt|gw|ow)\d/.test(k);

/** A new random genome. */
/** rdui's own rules as elements (elements.ts, added by lab/fuzz/pool.mjs): their kinetics' names, and those that couple. */
export const ELEMENTS: string[] = [], EL_PAIRS: string[] = [];
export function addElements(els: Record<string, Kinetics>) {
  for (const [k, K] of Object.entries(els)) { KINETICS[k] = K; ELEMENTS.push(k); if (!K.alone) EL_PAIRS.push(k); }
}
/** One of rdui's own rules: alone, from its own start (with one of its presets' values, or its own), or coupled to a
 *  classic or another element; mostly its own spreading only, now and then a modifier or a fluid, a few values nudged. */
function elementGenome(): Genome {
  let g: Genome;
  const preset = (k: string, ren: (x: string) => string) => {
    const K = KINETICS[k], pr = K.presets?.length ? pick(K.presets) : {};
    for (const [x, v] of Object.entries({ ...K.def, ...pr })) if (x !== 'timestep' && K.p[x]) g.p[ren(x)] = v;
    return pr.timestep ?? K.dt;
  };
  if (Math.random() < 0.45 || !EL_PAIRS.length) {
    const kin = pick(ELEMENTS);
    g = { v: 3, kin, p: {}, tr: {}, mods: [], dt: 1, init: 'own' };
    g.dt = preset(kin, (x) => x);
  } else {
    const e = pick(EL_PAIRS), o = Math.random() < 0.5 ? pick(EL_PAIRS) : pick(PAIRS), [a, b] = Math.random() < 0.5 ? [e, o] : [o, e];
    g = { v: 3, kin: 'hybrid', p: {}, tr: {}, mods: [], dt: 1, init: Math.random() < 0.5 ? 'own' : pick(['noise', 'smooth', 'spots'] as const), x: { a, b, couple: Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => coupling(a, b)) } };
    const ta = KINETICS[a].own ? preset(a, (x) => x) : KINETICS[a].dt, tb = KINETICS[b].own ? preset(b, (x) => `${x}2`) : KINETICS[b].dt;
    g.dt = Math.min(ta, tb);
  }
  const K = kinOf(g);
  for (const s of K.species) {
    const op = K.own?.includes(s) && Math.random() < 0.85 ? 'none' : pickOp(K), o = TRANSPORT[op].o ? pick(K.species) : undefined;
    g.tr[s] = { op, o, lit: TRANSPORT[op].lit?.() ?? {} };
  }
  if (Math.random() < 0.3) { const op = pickW(MODS); g.mods.push({ op, s: actOn(K), o: MODS[op].o ? pick(K.species) : undefined, n: 1, pn: pickParam(K) }); }
  const R = ranges(g);
  for (const [k, r] of Object.entries(R)) {
    if (g.p[k] === undefined) g.p[k] = inRange(r, isLog(g, k));
    else if (Math.random() < 0.25) g.p[k] = Math.min(r[1], Math.max(r[0], r[0] > 0 ? g.p[k] * Math.exp(0.15 * gauss()) : g.p[k] + 0.05 * (r[1] - r[0]) * gauss()));
  }
  return fluidOK(g) && Math.random() < 0.2 ? withFluid(g) : g;
}

/** Coral sparks crossed with the rest (Dan, 2026-12-18: fuzz nearby, taking in other rules' parts too): one of the coral
 *  elements (Coral runner and sparks 1-15, his favourites 7, 11, 12, 15 most), alone with a transport or modifier
 *  swapped in, or coupled to another element or a classic, from its own start (the coral grows from its seed). */
export const CORAL_ELS = ['el:b136', ...Array.from({ length: 15 }, (_, i) => `el:b${137 + i}`)];
export const isCoral = (g: Genome) => [g.kin, g.x?.a, g.x?.b].some((k) => k && CORAL_ELS.includes(k));
export function coralGenome(): Genome {
  const favs = ['el:b143', 'el:b147', 'el:b148', 'el:b151'];
  const c = Math.random() < 0.6 ? pick(favs) : pick(CORAL_ELS.filter((k) => KINETICS[k]));
  for (;;) {
    const g = elementGenome();
    // (alone a third of the time, else coupled to anything an element can pair with)
    if (Math.random() < 0.35) { g.kin = c; delete g.x; } else if (g.kin === 'hybrid') { if (Math.random() < 0.5) g.x!.a = c; else g.x!.b = c; } else continue;
    g.init = 'own';
    g.p = {}; g.tr = {}; g.mods = []; delete g.fl;
    const K = kinOf(g);
    if (g.x) g.x.couple = Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => coupling(g.x!.a, g.x!.b));
    g.dt = g.x ? Math.min(KINETICS[g.x.a!].dt, KINETICS[g.x.b!].dt) : KINETICS[c].dt;
    // (the coral's own species as they are but for one now and then: with 13-16 of them, 15% each swapped most of the rule out)
    const swap = Math.random() < 0.5 ? pick(K.species) : '';
    for (const s of K.species) {
      const op = K.own?.includes(s) && s !== swap ? 'none' : pickOp(K), o = TRANSPORT[op].o ? pick(K.species) : undefined;
      g.tr[s] = { op, o, lit: TRANSPORT[op].lit?.() ?? {} };
    }
    if (Math.random() < 0.5) { const op = pickW(MODS); g.mods.push({ op, s: actOn(K), o: MODS[op].o ? pick(K.species) : undefined, n: 1, pn: pickParam(K) }); }
    for (const [k, r] of Object.entries(ranges(g))) if (g.p[k] === undefined) g.p[k] = inRange(r, isLog(g, k));
    // (the elements' own numbers, as the rules have them, nudged a little)
    for (const k of [g.kin, g.x?.a, g.x?.b]) if (k && KINETICS[k]?.def) for (const [x, v] of Object.entries(KINETICS[k].def!)) {
      const key = g.x && k === g.x.b && k !== g.x.a ? `${x}2` : x;
      if (g.p[key] !== undefined && typeof v === 'number') g.p[key] = Math.random() < 0.3 ? v * Math.exp(0.15 * gauss()) : v;
    }
    return g;
  }
}

// (the classics picked evenly: not the elements, added to KINETICS later)
const CLASSIC = Object.keys(KINETICS).filter((k) => !['lenia', 'nova', 'smoke', 'smoothlife', 'schrod', 'smokesol', 'smokedots'].includes(k));
export function randomGenome(force?: string): Genome {
  // (rdui's own rules, as elements, a third of the time: Dan, 2026-12-04, mix things up a bit more)
  if (force === 'el' || (!force && ELEMENTS.length && Math.random() < 0.3)) return elementGenome();
  // wild half the time: a tree rule, or two classics coupled
  // and the life-like ones (Gray-Scott's edge) more often than the other classics
  // (no Lenia, since 2026-12-01: Dan doesn't like its sharp features)
  // and some of Dan's: his moreLifelike Gray-Scott (a trail and a wake), his complex orbits (julia, nova; nova 2 now for nova)
  // (2026-12-02, Dan: further from Gray-Scott, fewer spinning spirals; his Smoke and orbits in the mix; SmoothLife
  // only a little, as he hasn't liked it much)
  const r = Math.random(), kin = force ?? (r < 0.22 ? 'tree' : r < 0.34 ? 'hybrid' : r < 0.4 ? 'gsedge' : r < 0.46 ? 'lifelike' : r < 0.49 ? 'smoothlife' : r < 0.53 ? 'schrod' : r < 0.6 ? pick(CLASSIC) : r < 0.65 ? 'smoke' : r < 0.7 ? 'smokedots' : r < 0.78 ? pick(['julia', 'nova2']) : pick(CLASSIC));
  if (kin === 'lifelike') return lifelike();
  const g: Genome = { v: 3, kin, p: {}, tr: {}, mods: [], dt: 1, init: kin === 'lenia' ? pick(['soup', 'soup', 'spots'] as const) : kin === 'smoothlife' || kin === 'smoke' || kin === 'smokedots' ? 'gsoup' : kin === 'schrod' ? 'gnoise' : kin === 'solidify' || kin === 'oregonator' ? 'spots' : kin === 'kses' ? 'own' : pick(['noise', 'smooth', 'spots'] as const) };
  if (kin === 'tree') {
    const sp = SPECIES.slice(0, 2 + Math.floor(Math.random() * 3));
    g.x = { trees: Object.fromEntries(sp.map((s) => [s, Array.from({ length: 2 + Math.floor(Math.random() * 3) }, () => (Math.random() < 0.6 ? `tanh(${randomTree(sp)})` : randomTree(sp)))])) };
  } else if (kin === 'hybrid') { const a = pick(PAIRS), b = pick(PAIRS); g.x = { a, b, couple: Array.from({ length: 1 + Math.floor(Math.random() * 3) }, () => coupling(a, b)) }; }
  const K = kinOf(g);
  g.dt = K.dt;
  if (kin.startsWith('poly')) {
    // 2-4 random monomials per species, each with its own coefficient
    const mono = kin === 'poly' ? MONO2 : MONO3;
    K.species.forEach((s) => {
      const n = 2 + Math.floor(Math.random() * 3), terms = [...mono].sort(() => Math.random() - 0.5).slice(0, n);
      terms.forEach((_t, i) => (g.p[`c${i}_${s}`] = (Math.random() * 2 - 1)));
      (g.tr[s] ??= { op: 'lap' }).lit = Object.fromEntries(terms.map((t, i) => [`m${i}`, mono.indexOf(t)]));
    });
  }
  for (const s of K.species) {
    // (julia and nova: mostly plain diffusion, as they live so rarely)
    // (and Smoke mostly its own spreading, SmoothLife plain diffusion, as they were made; ψ only its Schrödinger step)
    // (Smoke with solitons: its dots plain diffusion; nothing on still species)
    // (the families with their own spatial terms, rdui's others: mostly no more)
    const op = K.still?.includes(s) ? 'none' : ['cgl', 'sinegordon', 'solidify', 'sh', 'kse', 'kses'].includes(kin) && Math.random() < 0.6 ? 'none' : kin.startsWith('smoke') && kin !== 'smoke' && (s === 'u' || s === 'v') ? 'lap' : kin.startsWith('smoke') && kin !== 'smoke' && Math.random() < 0.7 ? 'none' : (kin === 'julia' || kin.startsWith('nova') || kin === 'smoothlife') && Math.random() < 0.6 ? 'lap' : kin === 'smoke' && Math.random() < 0.7 ? 'none' : pickOp(K), o = TRANSPORT[op].o ? pick(K.species) : undefined;
    g.tr[s] = { op, o, lit: { ...(g.tr[s]?.lit ?? {}), ...(TRANSPORT[op].lit?.() ?? {}) } };
  }
  const nm = Math.random() < 0.4 ? 0 : Math.random() < 0.7 ? 1 : 2;
  for (let n = 1; n <= nm; n++) {
    const op = pickW(MODS);
    g.mods.push({ op, s: actOn(K), o: MODS[op].o ? pick(K.species) : undefined, n, pn: pickParam(K) });
  }
  for (const [k, r] of Object.entries(ranges(g))) if (g.p[k] === undefined) g.p[k] = inRange(r, isLog(g, k));
  if (K.starts) g.ks = Math.floor(Math.random() * 1e9);
  // (in a fluid a quarter of the time: Dan, 2026-12-03)
  return fluidOK(g) && Math.random() < 0.25 ? withFluid(g) : g;
}

/** A child: params jittered, and now and then an operator swapped or a modifier added or dropped. */
export function mutate(parent: Genome, strength = 1): Genome {
  const g: Genome = unretire({ ...structuredClone(parent), v: 3 }), K = kinOf(g);
  const r = Math.random();
  if (g.kin === 'tree' && Math.random() < 0.25 * strength) {
    // a new expression in place of one of a species'
    const s = pick(K.species), ts = g.x!.trees![s];
    ts[Math.floor(Math.random() * ts.length)] = Math.random() < 0.6 ? `tanh(${randomTree(K.species)})` : randomTree(K.species);
  } else if (g.kin === 'hybrid' && Math.random() < 0.2 * strength) g.x!.couple![Math.floor(Math.random() * g.x!.couple!.length)] = coupling(g.x!.a, g.x!.b);
  if (r < 0.15 * strength) {
    // swap one species' transport
    const s = actOn(K), op = pickOp(K);
    g.tr[s] = { op, o: TRANSPORT[op].o ? pick(K.species) : undefined, lit: { ...Object.fromEntries(Object.entries(g.tr[s].lit ?? {}).filter(([k]) => /^m\d/.test(k))), ...(TRANSPORT[op].lit?.() ?? {}) } };
  } else if (r < 0.25 * strength && g.mods.length < 3) {
    const op = pickW(MODS), n = Math.max(0, ...g.mods.map((m) => m.n)) + 1;
    g.mods.push({ op, s: actOn(K), o: MODS[op].o ? pick(K.species) : undefined, n, pn: pickParam(K) });
  } else if (r < 0.32 * strength && g.mods.length) {
    g.mods.splice(Math.floor(Math.random() * g.mods.length), 1);
  } else if (r < 0.36 * strength && g.fl) {
    // the fluid's sources dealt again
    const fl = withFluid({ ...g, fl: undefined }).fl!;
    g.fl = { ...fl, a: g.fl.a, b: g.fl.b };
  } else if (r < 0.42 * strength && g.fl?.src.includes('buoy')) {
    // (an only-up buoyancy's child: its down from the sim instead, the strength kept)
    g.fl = { ...g.fl, src: g.fl.src.map((t) => (t === 'buoy' ? pick(['tilt', 'pull', 'follow'] as const) : t)) };
    for (const [k, rg] of Object.entries(ranges(g))) if (g.p[k] === undefined) g.p[k] = inRange(rg, isLog(g, k));
  }
  // (the block soup's children start from the gradient-noise one: Dan, 2026-12-03, the blocks looked low-fi)
  if (g.init === 'soup') g.init = 'gsoup';
  // (an operator swapped in that can't share the FFT with the fluid: plain diffusion instead)
  if (g.fl) for (const [s, t] of Object.entries(g.tr)) if (FFT_CLASH.has(t.op)) g.tr[s] = { op: 'lap', lit: t.lit };
  const R = ranges(g);
  for (const k of Object.keys(g.p)) if (!R[k]) delete g.p[k];
  for (const [k, rg] of Object.entries(R)) {
    if (g.p[k] === undefined) { g.p[k] = inRange(rg, isLog(g, k)); continue; }
    if (Math.random() > 0.6) continue;
    // a log-normal nudge for positive ranges, a fraction of the range otherwise, kept in range
    const x = rg[0] > 0 ? g.p[k] * Math.exp(0.3 * strength * gauss()) : g.p[k] + 0.12 * strength * (rg[1] - rg[0]) * gauss();
    g.p[k] = Math.min(rg[1], Math.max(rg[0], x));
  }
  // (a start dealt again now and then, where the kinetics deals its own)
  if (K.starts && (g.ks === undefined || Math.random() < 0.2 * strength)) g.ks = Math.floor(Math.random() * 1e9);
  return g;
}
// a kinetics param for hetero and switch to vary (not its rate gam: that's just faster or slower)
/** Dan's historyWave moreLifelike, loosely: Gray-Scott near its edge, with a trail and a wake laid by v, bending F and k. */
function lifelike(): Genome {
  const g = randomGenome(Math.random() < 0.7 ? 'gsedge' : 'gs');
  for (const s of ['u', 'v']) if (Math.random() < 0.8) g.tr[s] = { op: 'lap' };
  const ps = Object.keys(kinOf(g).p), other = () => pick(ps);
  g.mods = [{ op: 'trail', s: 'v', n: 1, pn: ps.includes('F') ? 'F' : other() }];
  if (Math.random() < 0.7) g.mods.push({ op: 'wake', s: 'v', n: 2, pn: other() });
  if (Math.random() < 0.25) { const op = pickW(MODS); g.mods.push({ op, s: pick(['u', 'v']), o: MODS[op].o ? pick(['u', 'v']) : undefined, n: g.mods.length + 1, pn: other() }); }
  for (const k of Object.keys(g.p)) if (!ranges(g)[k]) delete g.p[k];
  for (const [k, r] of Object.entries(ranges(g))) if (g.p[k] === undefined) g.p[k] = inRange(r, isLog(g, k));
  // often near Dan's own numbers (F 0.054, k 0.063, D 0.164 and half that, the trail taking F down by 2/3; its feed
  // 0.005 b is 0.0025 of v read over 0-0.5), from spots
  // (from noise his goes uniform)
  if (g.kin === 'gs' && Math.random() < 0.7) Object.assign(g.p, { F: 0.054 + 0.008 * gauss(), k: 0.063 + 0.002 * gauss(), ct1: -0.3 - 0.5 * Math.random(), et1: 0.0025 * Math.exp(gauss()), dt1: 0.0005 * Math.exp(gauss()) }, g.tr.u.op === 'lap' && g.tr.v.op === 'lap' ? { D_u: 0.164, D_v: 0.082 } : {});
  g.init = 'spots';
  return g;
}
const pickParam = (K: Kinetics) => pick(Object.keys(K.p).filter((k) => k !== 'gam').concat(Object.keys(K.p).length === 1 ? ['gam'] : []));
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

// (in an FFT kinetics' rules, the bilaplacian's transports: it can't share the FFT with kernel_, and bilap swapped
// for lap kept its negative diffusion, which blew up)
const FFT_CLASH = new Set(['bilap', 'ch']);
// (what a transport or modifier may act on: not a kinetics' still species, e.g. walls, or ψ, whose step is whole)
const actOn = (K: Kinetics) => pick(K.species.filter((s) => !K.still?.includes(s)));
const pickOp = (K: Kinetics) => { for (;;) { const op = pickW(TRANSPORT); if (!(K.spectral && FFT_CLASH.has(op))) return op; } };
/** Operators since retired (weight 0) swapped for live ones, so children don't carry them on. */
function unretire(g: Genome) {
  // (and nova to nova 2, its C brought into nova 2's range)
  const half = (k: string) => { if (g.p[k] !== undefined) g.p[k] /= 2; };
  if (g.kin === 'nova') { g.kin = 'nova2'; half('cr'); half('ci'); }
  // (and Smoke with solitons to Smoke with dots: no walls)
  noWalls(g);
  if (g.x?.a === 'nova') { g.x.a = 'nova2'; half('cr'); half('ci'); }
  if (g.x?.b === 'nova') { g.x.b = 'nova2'; half('cr2'); half('ci2'); }
  const K = kinOf(g);
  for (const [s, t] of Object.entries(g.tr)) if (TRANSPORT[t.op].w === 0 || (K.spectral && FFT_CLASH.has(t.op))) {
    const op = pickOp(K);
    for (const k of Object.keys(g.p)) if (k.endsWith(`_${s}`) && !/^c\d+_/.test(k) && !/^k\d+_/.test(k) && !/^dm_/.test(k)) delete g.p[k];
    g.tr[s] = { op, o: TRANSPORT[op].o ? pick(K.species) : undefined, lit: { ...Object.fromEntries(Object.entries(t.lit ?? {}).filter(([k]) => /^m\d/.test(k))), ...(TRANSPORT[op].lit?.() ?? {}) } };
    for (const [k, r] of Object.entries(TRANSPORT[op].p(s, K.D[s] ?? [0.01, 0.25]))) g.p[k] = inRange(r);
  }
  return g;
}

/** A child of two: one's kinetics, each species' transport from either (where the species match), modifiers pooled. */
export function cross(a: Genome, b: Genome): Genome {
  const [x, y] = Math.random() < 0.5 ? [a, b] : [b, a];
  const g: Genome = unretire({ ...structuredClone(x), v: 3 }), K = kinOf(g);
  // two trees over the same species: swap some expressions too
  if (g.kin === 'tree' && y.kin === 'tree' && Object.keys(y.x!.trees!).length === K.species.length) for (const s of K.species) if (y.x!.trees![s] && Math.random() < 0.5) g.x!.trees![s] = [...y.x!.trees![s]];
  for (const s of K.species) if (y.tr[s] && Math.random() < 0.5 && !g.kin.startsWith('poly')) {
    if (TRANSPORT[y.tr[s].op].w === 0) continue;
    g.tr[s] = structuredClone(y.tr[s]);
    if (g.tr[s].o && !K.species.includes(g.tr[s].o!)) g.tr[s].o = pick(K.species);
    for (const [k, v] of Object.entries(y.p)) if (k.endsWith(`_${s}`)) g.p[k] = v;
  }
  // (the fluid from either parent)
  if (!g.fl && y.fl && fluidOK(g) && Math.random() < 0.5) {
    const sp = K.species.filter((s) => !K.still?.includes(s));
    g.fl = { src: [...y.fl.src], a: sp.includes(y.fl.a) ? y.fl.a : pick(sp), b: sp.includes(y.fl.b) ? y.fl.b : pick(sp) };
    for (const k of Object.keys(y.p)) if (/^f(nu|fr|bo|jc|sp)$/.test(k)) g.p[k] = y.p[k];
  }
  if (g.fl || K.spectral) for (const [s, t] of Object.entries(g.tr)) if (FFT_CLASH.has(t.op)) g.tr[s] = { op: 'lap', lit: t.lit };
  if (g.init === 'soup') g.init = 'gsoup';
  const pool = [...x.mods, ...y.mods].filter(() => Math.random() < 0.5).slice(0, 3);
  g.mods = pool.map((m, i) => ({ ...m, n: i + 1, s: K.species.includes(m.s) && !K.still?.includes(m.s) ? m.s : actOn(K), o: m.o && !K.species.includes(m.o) ? pick(K.species) : m.o, pn: m.pn && K.p[m.pn] ? m.pn : pickParam(K) }));
  const R = ranges(g);
  const old = [...x.mods, ...y.mods];
  for (const m of g.mods) {
    // the modifier's own params, from whichever parent had it
    const src = old.find((q) => q.op === m.op && q.s === m.s) ?? old.find((q) => q.op === m.op);
    const from = src && (x.mods.includes(src) ? x : y);
    for (const k of Object.keys(MODS[m.op].p(m.n))) g.p[k] = from ? from.p[k.replace(/\d+$/, String(src!.n))] ?? inRange(R[k]) : inRange(R[k]);
  }
  for (const k of Object.keys(g.p)) if (!R[k]) delete g.p[k];
  for (const [k, rg] of Object.entries(R)) if (g.p[k] === undefined) g.p[k] = inRange(rg, isLog(g, k));
  return g;
}

/** In words: "brusselator · u ring(v) · v lap · memory(u→v)". */
export function summary(g: Genome) {
  const kin = g.kin === 'hybrid' ? `${g.x!.a}+${g.x!.b} (${g.x!.couple!.map((c) => c.replace('|', '←')).join(', ')})` : g.kin === 'tree' ? `tree ×${Object.keys(g.tr).length}` : g.kin;
  return [kin, ...Object.entries(g.tr).map(([s, t]) => `${s} ${t.op}${t.o ? `(${t.o})` : ''}`), ...g.mods.map((m) => `${m.op}(${m.s}${m.o ? `→${m.o}` : ''})`), ...(g.fl ? [`fluid(${g.fl.src.join('+')}: ${g.fl.a}${g.fl.src.some((t) => t !== 'buoy' && t !== 'follow') ? `, ${g.fl.b}` : ''})`] : [])].join(' · ');
}

/** The genome as an rdui rule (its rest a guess, which the lab relaxes and the worker writes back). */
export function compile(g: Genome, id: string, rest?: number[]): RuleDef {
  const K = kinOf(g);
  // (a kinetics' still species, walls or ψ, untouched however breeding has dealt the operators)
  const still = K.still;
  if (still) g = { ...g, tr: Object.fromEntries(Object.entries(g.tr).map(([s, t]) => [s, still.includes(s) ? { op: 'none' } : t])), mods: g.mods.filter((m) => !still.includes(m.s) && !(m.o && still.includes(m.o))) };
  // each species' span, for the operators that couple them (v2 genomes; v1 ones as they were made)
  const v2 = (g.v ?? 1) >= 2, kr = K.range?.(g.p) ?? {}, one = (x: number) => (v2 ? f(x) : '1.0');
  const lo = (x: string) => (kr[x] ?? [0, 1])[0], span = (x: string) => { const r = kr[x] ?? [0, 1]; return Math.max(r[1] - r[0], 0.05); };
  const k: Scale = {
    v2, sp: (x) => one(span(x)), lo: (x) => (v2 ? f(lo(x)) : '0.0'), inv: (x) => one(1 / span(x)), sq: (x) => one(span(x) ** 2), isq: (x) => one(span(x) ** -2),
    r: (a, b) => (a === b ? '1.0' : one(span(a) / span(b))),
    n: (x) => (v2 ? `${by(f(1 / span(x)))}${less(x, lo(x))}` : x),
  };
  const species = [...K.species];
  const pre: string[] = [];
  if (K.pre) pre.push(K.pre);
  // reactions
  const R: Record<string, string> = {};
  for (const s of K.species) {
    if (g.kin.startsWith('poly')) {
      const mono = g.kin === 'poly' ? MONO2 : MONO3, lit = g.tr[s].lit ?? {};
      const terms = Object.entries(lit).filter(([k]) => /^m\d/.test(k)).map(([k, v]) => `c${k.slice(1)}_${s}*${mono[v]}`);
      R[s] = `gam*(${terms.join(' + ') || '0.0'} - c${s}*${s}*${s}*${s})`;
    } else R[s] = K.f[s];
  }
  // v3 (2026-12-02): the orbits' safety clamp, (clamp(s, lo, hi) - s)/timestep, held out of the reaction the modifiers
  // see and added to the step as it is: saturated or conserved (moved around by a Laplacian) as if chemistry, its slope
  // of 1 made a grid-scale instability (f8632's aliased fronts)
  const hold: Record<string, string> = {};
  if ((g.v ?? 1) >= 3) for (const s of K.species) {
    const clamp = /\s*\+\s*\(clamp\((\w+), (-?[\d.]+), (-?[\d.]+)\) - \1\)\/timestep/g;
    R[s] = R[s].replace(clamp, (m) => { hold[s] = (hold[s] ? hold[s] + ' + ' : '') + m.replace(/^\s*\+\s*/, ''); return ''; });
  }
  // modifiers on the reactions and their extra species
  const extra: Record<string, string> = {}, extraTerms: Record<string, string[]> = {};
  const inertia = new Map<string, string>();
  // params varied over space or in time, first (so they reach every reaction)
  for (const m of g.mods) {
    if (!['hetero', 'switch', 'trail', 'wake'].includes(m.op) || !m.pn || !K.p[m.pn]) continue;
    const n = m.n, mul = {
      hetero: `(1.0 + hv${n}*(hz${n} - 0.5))`, switch: `(1.0 + sv${n}*tanh(8.0*sin(sf${n}*time)))`,
      trail: `(1.0 + ct${n}*tr${n})`, wake: `(1.0 + kw${n}*tanh(wk${n}))`,
    }[m.op];
    for (const s of K.species) R[s] = rename(R[s], { [m.pn]: `(${m.pn}*${mul})` });
    if (pre.length) pre[0] = rename(pre[0], { [m.pn]: `(${m.pn}*${mul})` });
    if (m.op === 'hetero') { species.push(`hz${n}`); extra[`hz${n}`] = `delta_hz${n} = 0.0;`; }
    if (m.op === 'trail') { species.push(`tr${n}`); extra[`tr${n}`] = `delta_tr${n} = et${n}*${v2 ? `clamp(${k.n(m.s)}, 0.0, 1.0)` : `max(${m.s}, 0.0)`}*(1.0 - tr${n}) - dt${n}*tr${n} + Dt${n}*laplacian_tr${n};`; }
    if (m.op === 'wake') {
      species.push(`wk${n}`, `wv${n}`);
      // (stepped symplectically, the height by the new velocity: plain Euler grows any undamped wave)
      extra[`wk${n}`] = `float aw${n} = cw${n}*laplacian_wk${n} - gw${n}*wv${n} - ow${n}*wk${n} + bw${n}*${by(k.inv(m.s))}laplacian_${m.s};\ndelta_wv${n} = aw${n};\ndelta_wk${n} = wv${n} + timestep*aw${n};`;
    }
  }
  for (const m of g.mods) {
    const n = m.n;
    if (m.op === 'gate') R[m.s] = `(${R[m.s]})*(1.0 - ga${n} + ga${n}*smoothstep(gt${n}, gt${n} + 0.2, ${k.n(m.o!)}))`;
    if (m.op === 'saturate') R[m.s] = `tanh(sat${n}*${by(k.inv(m.s))}(${R[m.s]}))${v2 ? `*${k.sp(m.s)}` : ''}/sat${n}`;
    else if (m.op === 'forcing') (extraTerms[m.s] ??= []).push(`fa${n}*${by(k.sp(m.s))}sin(fw${n}*time)`);
    else if (m.op === 'twist' && m.o && m.o !== m.s) { (extraTerms[m.s] ??= []).push(`om${n}*${by(k.r(m.s, m.o))}laplacian_${m.o}`); (extraTerms[m.o] ??= []).push(`-om${n}*${by(k.r(m.o, m.s))}laplacian_${m.s}`); }
    else if (m.op === 'threshold') (extraTerms[m.s] ??= []).push(`tc${n}*${by(k.sp(m.s))}smoothstep(t0${n}, t0${n} + tw${n}, ${k.n(m.o!)})`);
    else if (m.op === 'memory') {
      const ms = `m${n}`;
      species.push(ms);
      extra[ms] = `delta_${ms} = Dm${n}*laplacian_${ms} + em${n}*(${m.s} - ${ms});`;
      (extraTerms[m.o ?? m.s] ??= []).push(`cm${n}*${by(k.r(m.o ?? m.s, m.s))}${ms}`);
    } else if ((m.op === 'inertia' || m.op === 'wave') && !inertia.has(m.s)) {
      const q = m.op === 'wave' ? `qw${n}` : `q${n}`;
      species.push(q);
      inertia.set(m.s, q);
    } else if (m.op === 'telegraph' && !species.includes(`tg${n}`)) species.push(`tg${n}`);
  }
  // conserved: the reaction so far, a step behind in cr, and s moved by minus its Laplacian
  for (const m of g.mods) if (m.op === 'conserve' && !species.includes(`cr${m.n}`)) {
    const c = `cr${m.n}`;
    species.push(c);
    extra[c] = `delta_${c} = ((${R[m.s]}) - ${c})/timestep;`;
    R[m.s] = `cf${m.n}*(${R[m.s]}) - cv${m.n}*laplacian_${c}`;
  }
  // transports
  const T: Record<string, string> = {};
  for (const s of K.species) {
    const t = g.tr[s], op = TRANSPORT[(K.spectral || (g.fl && fluidOK(g))) && t.op === 'bilap' ? 'lap' : g.fl && fluidOK(g) && t.op === 'ch' ? 'none' : t.op], lit = t.lit ?? {};
    if (op.pre) pre.push(op.pre(s, t.o ?? s, lit, k));
    T[s] = op.term(s, t.o ?? s, lit, k);
  }
  // the fluid: its velocity from the vorticity vor (exact), vor carried along itself, spread, slowed by friction and
  // stirred by the chemistry's sources (each species by its span, so the strengths mean the same in any kinetics)
  const flu = g.fl && fluidOK(g) ? g.fl : undefined;
  if (flu) {
    const ok = (x: string) => (K.species.includes(x) && !K.still?.includes(x) ? x : K.species.find((s) => !K.still?.includes(s))!);
    const a = ok(flu.a), b = ok(flu.b);
    pre.push('float vel_x = flow_x_vor;', 'float vel_y = flow_y_vor;');
    const src = flu.src.map((t) => ({
      buoy: `fbo*${by(k.inv(a))}0.5*(east_${a} - west_${a})`,
      jac: `fjc*${by(k.inv(a))}${by(k.inv(b))}0.25*((east_${a} - west_${a})*(north_${b} - south_${b}) - (north_${a} - south_${a})*(east_${b} - west_${b}))`,
      spin: `fsp*(${k.n(b)} - 0.5)`,
      // (the buoyancy torque down × ∇a, down a unit (or shorter) vector; buoy's is down = (0, 1))
      tilt: `fbo*${by(k.inv(a))}0.5*(cos(fang + 6.2832*ftw*${k.n(b)})*(east_${a} - west_${a}) - sin(fang + 6.2832*ftw*${k.n(b)})*(north_${a} - south_${a}))`,
      pull: `fbo*${by(k.inv(a))}0.5*((north_${b} - south_${b})*(east_${a} - west_${a}) - (east_${b} - west_${b})*(north_${a} - south_${a}))/(sqrt((east_${b} - west_${b})*(east_${b} - west_${b}) + (north_${b} - south_${b})*(north_${b} - south_${b})) + ${by(k.sp(b))}0.02)`,
      follow: `fbo*${by(k.inv(a))}0.5*((cos(fang)*vel_y + sin(fang)*vel_x)*(east_${a} - west_${a}) - (cos(fang)*vel_x - sin(fang)*vel_y)*(north_${a} - south_${a}))/(sqrt(vel_x*vel_x + vel_y*vel_y) + 0.02)`,
    })[t]);
    species.push('vor');
    extra.vor = `delta_vor = (advect_vor(vel_x, vel_y) - vor)/timestep + fnu*laplacian_vor - ffr*vor + ${src.join(' + ')};`;
  }
  const lines: string[] = [...pre];
  for (const s of K.species) {
    // (telegraph: the transport lagged, stepped symplectically)
    const tm = g.mods.find((m) => m.op === 'telegraph' && m.s === s);
    if (tm && T[s] && T[s] !== '0.0') {
      const t = `tg${tm.n}`;
      lines.push(`float a${t} = (${T[s]} - ${t})/tau${tm.n};`);
      extra[t] = `delta_${t} = a${t};`;
      T[s] = `(${t} + timestep*a${t})`;
    } else if (tm) extra[`tg${tm.n}`] = `delta_tg${tm.n} = 0.0;`;
    const rhs = [T[s], R[s], ...(extraTerms[s] ?? [])].filter((x) => x && x !== '0.0').join(' + ') || '0.0';
    const q = inertia.get(s), im = g.mods.find((m) => (m.op === 'inertia' || m.op === 'wave') && m.s === s);
    // (in a fluid: carried along it, semi-Lagrangian)
    const h = (hold[s] ? ` + ${hold[s]}` : '') + (flu && !K.still?.includes(s) ? ` + (advect_${s}(vel_x, vel_y) - ${s})/timestep` : '');
    if (q && im!.op === 'wave') lines.push(`float a${q} = ${rhs} - gv${im!.n}*${q};`, `delta_${q} = a${q};`, `delta_${s} = ${q} + timestep*a${q}${h};`);
    else if (q) {
      const gi = `gi${im!.n}`;
      lines.push(`delta_${s} = ${q}${h};`, `delta_${q} = ${rhs} - ${gi}*${q};`);
    } else lines.push(`delta_${s} = ${rhs}${h};`);
  }
  lines.push(...Object.values(extra));
  // (a hybrid's couplings by diffusion rate and by param, throughout)
  if (K.retune) lines.splice(0, lines.length, ...lines.map((l) => rename(l, K.retune!)));
  // params: timestep, then every gene's (its range for the sliders, widened a little)
  const rg = ranges(g);
  const params: ParamSpec[] = [{ name: 'timestep', value: g.dt, min: 0, max: Math.max(1, g.dt * 1.5) },
    ...Object.entries(g.p).map(([name, value]) => {
      const r = rg[name] ?? [Math.min(0, value), Math.max(1, value)];
      return { name, value, min: Math.min(r[0], value), max: Math.max(r[1], value) };
    })];
  const r0 = rest ?? [...K.rest(g.p), ...species.slice(K.species.length).map((s) => (s.startsWith('hz') ? 0.5 : 0))];
  // the start: the rest state, then noise or spots on it
  const initial: Overlay[] = species.map((s, i) => ({ chem: s, op: 'overwrite', fill: { type: 'constant', value: r0[i] ?? 0 }, shape: { type: 'everywhere' } }));
  const amp = (i: number) => 0.05 * Math.max(0.2, Math.abs(r0[i] ?? 0));
  for (const s of species) if (s.startsWith('hz')) initial.push({ chem: s, op: 'overwrite', fill: { type: 'smooth_noise', low: 0, high: 1, size: 64, octaves: 3, roughness: 0.5 }, shape: { type: 'everywhere' } });
  if (g.init === 'own') initial.push(...(K.starts && g.ks !== undefined ? K.starts(seeded(g.ks)).overlays : K.initial ?? []));
  if (g.init === 'gsoup') initial.push({ chem: K.spot[0], op: 'overwrite', fill: { type: 'gradient_noise', low: 0, high: K.spot[1], size: 48, octaves: 3, roughness: 0.5 }, shape: { type: 'everywhere' } });
  if (g.init === 'spots' || g.init === 'soup') initial.push({ chem: K.spot[0], op: 'overwrite', fill: { type: 'constant', value: K.spot[1] }, shape: { type: 'spots', count: 16, minSize: 3, maxSize: 8, seed: 1 } });
  if (g.init !== 'own') for (const [i, s] of K.species.entries()) {
    initial.push(g.init === 'smooth'
      ? { chem: s, op: 'add', fill: { type: 'smooth_noise', low: -4 * amp(i), high: 4 * amp(i), size: 24, octaves: 3, roughness: 0.5 }, shape: { type: 'everywhere' } }
      : { chem: s, op: 'add', fill: { type: 'white_noise', low: -amp(i), high: amp(i) }, shape: { type: 'everywhere' } });
  }
  return {
    name: `Fuzz ${id}`,
    description: `A fuzzed rule: ${summary(g)}.`,
    reagents: species,
    params,
    paintable: (K.paint ?? []).filter((q) => g.p[q] !== undefined).slice(0, 7),
    ...(K.discrete ? { discrete: true } : {}),
    // (with the Schrödinger step or a fluid, the 9-point stencil for every other Laplacian)
    formula: K.wave || K.fft || (g.fl && fluidOK(g)) ? lines.join('\n').replace(/\bbilaplacian_(\w+)/g, (_m, r) => `(20.0*${r} - 8.0*(sample_${r}(1.0, 0.0) + sample_${r}(-1.0, 0.0) + sample_${r}(0.0, 1.0) + sample_${r}(0.0, -1.0)) + 2.0*(sample_${r}(1.0, 1.0) + sample_${r}(-1.0, 1.0) + sample_${r}(1.0, -1.0) + sample_${r}(-1.0, -1.0)) + sample_${r}(2.0, 0.0) + sample_${r}(-2.0, 0.0) + sample_${r}(0.0, 2.0) + sample_${r}(0.0, -2.0))`).replace(/\blaplacian_(\w+)/g, (_m, r) => `((4.0*(sample_${r}(1.0, 0.0) + sample_${r}(-1.0, 0.0) + sample_${r}(0.0, 1.0) + sample_${r}(0.0, -1.0)) + sample_${r}(1.0, 1.0) + sample_${r}(-1.0, 1.0) + sample_${r}(1.0, -1.0) + sample_${r}(-1.0, -1.0) - 20.0*${r})/6.0)`) : lines.join('\n'),
    ...(K.spectral || (g.fl && fluidOK(g)) ? { laplacian: 'spectral' as const } : {}),
    rest: r0,
    seed: species.map((s) => (s === K.spot[0] ? K.spot[1] : null)),
    seedNoise: species.map(() => 0),
    initial,
    view: { reagent: species[0], low: 0, high: 1, stepsPerFrame: 20, ...(K.hide?.length ? { customOff: K.hide } : {}) },
  };
}

// A plain-words account of a genome, for the review page under its summary (Dan, 2026-12-03: the summary string,
// but more informative and suggestive)
const KIN_WORDS: Record<string, string> = {
  gs: 'Gray-Scott (spots, worms and mazes, by feed F and kill k)', gsedge: 'Gray-Scott at the edge of life (k set just past where spots survive)',
  lenia: 'Lenia (smooth Life, one ring kernel)', schnakenberg: 'Schnakenberg activator–substrate (Turing spots and stripes)',
  brusselator: 'the Brusselator (a chemical oscillator: waves or Turing patterns)', gierer: 'Gierer–Meinhardt activator–inhibitor (spots, stripes)',
  fhn: 'FitzHugh–Nagumo excitable medium (pulses, spirals)', barkley: 'Barkley excitable medium (sharp spiral waves)',
  predator: 'predator–prey (chasing waves)', selkov: 'Sel’kov glycolysis oscillator', mayleonard: 'May–Leonard rock–paper–scissors (three species chasing)',
  lambdaomega: 'λ–ω oscillator (phase waves, spirals)', smoothlife: 'SmoothLife (continuous Game of Life)',
  smoke: 'Smoke (by Cornus Ammonis): a vector field (a, b) turned by its own curl, c its echo',
  smokesol: 'Smoke (by Cornus Ammonis) with soliton dots (u, v) it carries and that stir it, and still walls w',
  smokedots: 'Smoke (by Cornus Ammonis) with soliton dots (u, v) it carries and that stir it',
  schrod: 'laser light: a Schrödinger wave ψ = p + iq with gain and saturable focusing, in a medium m that follows its brightness',
  julia: 'Dan’s complex orbits: each cell steps a Julia map z → z² + c', nova: 'Dan’s complex orbits: Newton’s method (nova)', nova2: 'Dan’s complex orbits: Newton’s method (nova)',
  poly: 'random quadratic reactions', poly3: 'random cubic reactions',
  oregonator: 'the Oregonator (Belousov–Zhabotinsky: excitable, spiral waves)',
  sinegordon: 'sine-Gordon waves u (velocity v), parametrically shaken: ripples, kinks, oscillons',
  cgl: 'the complex Ginzburg–Landau equation (A = u + iv: spirals, defect and phase turbulence)',
  solidify: 'solidification: a solid u growing into undercooled melt, its latent heat warming v (fingers, seaweed)',
  sh: 'Swift–Hohenberg (stripes or hexagons at a set wavelength)', kse: 'Kuramoto–Sivashinsky (flame-front cells that split and merge)',
  kses: 'Kuramoto–Sivashinsky cells riding slow spiral waves (a Barkley medium v): fronts of bubbly cells sweeping over calm ground',
};
const sgn = (x: number | undefined, pos: string, neg: string) => (x === undefined ? pos : x >= 0 ? pos : neg);
function trWords(g: Genome, s: string, t: { op: string; o?: string }) {
  const o = t.o ?? s, of = o === s ? 'its own' : `${o}’s`, p = g.p;
  const w: Record<string, string> = {
    lap: 'diffuses', none: 'stays put', bilap: 'diffuses with a preferred wavelength (Swift–Hohenberg-like)',
    cross: `diffuses, and ${sgn(p[`X_${s}`], 'with', 'against')} ${o}’s spread (cross-diffusion)`, aniso: 'spreads more one way (anisotropic)',
    ring: `is pulled toward or pushed from ${of} mean on a ring`, chemo: `${sgn(p[`chi_${s}`], 'climbs', 'flees')} ${of} gradient (chemotaxis)`,
    swirl: `is carried round ${of} contours (swirl)`, drift: 'drifts', nonlin: 'spreads faster where there’s more of it', vec: 'is carried by a vector field',
    curv: `is moved by the curvature of ${of} contours`, shock: 'sharpens its edges (shock filter)', pm: 'keeps its edges sharp (Perona–Malik)',
    dilate: 'grows or erodes like a grassfire', ch: 'separates into phases (Cahn–Hilliard)', kpz: 'grows like a rough surface, cusped and faceted (KPZ)',
    eik: `has fronts moving ${sgn(p[`ek_${s}`], 'outward', 'inward')} at a steady speed (eikonal)`, mexhat: `follows ${of} Mexican-hat neighbourhood (near pull, far push)`,
    frac: 'spreads in long jumps (fractional diffusion)', plap: 'spreads as a p-Laplacian (terraces or fast smoothing)', orbit: 'orbits', warp: 'is warped',
    phase: 'phase-locks with its neighbours (Kuramoto)', annulus: `${sgn(p[`ab_${s}`], 'is pulled toward', 'is pushed from')} ${of} mean on an annulus`,
    windmill: `reads ${of} twisted-windmill neighbourhood`, gated: `diffuses faster or slower where ${o} is`,
  };
  return w[t.op] ?? t.op;
}
function modWords(m: Genome['mods'][number]) {
  const o = m.o ?? m.s, pn = m.pn ? ` the parameter ${m.pn}` : '';
  const w: Record<string, string> = {
    memory: `${o} feels a slow memory of ${m.s}`, inertia: `${m.s} has momentum`, saturate: `${m.s}’s reaction saturates`,
    forcing: `${m.s} is shaken in time`, threshold: `${m.s} switches on where ${o} passes a threshold`, gate: `${m.s}’s reaction is gated by ${o}`,
    twist: `${m.s} and ${o} twist into each other (odd diffusion)`, conserve: `${m.s}’s reaction moves it around rather than making it`,
    telegraph: `${m.s}’s spreading lags (telegraph: wavy)`, wave: `${m.s} carries waves`, hetero: `a patchy medium varies${pn}`,
    switch: `${pn.trim() || 'a parameter'} swings back and forth in time`, trail: `${m.s} leaves a trail that bends${pn}`, wake: `${m.s} leaves a rippling wake that bends${pn}`,
  };
  return w[m.op] ?? m.op;
}
export function blurb(g: Genome): string {
  const K = kinOf(g);
  const el = (k: string) => (KINETICS[k]?.name ? `rdui’s “${KINETICS[k].name}” (${KINETICS[k].from})` : k);
  const kin = g.kin === 'hybrid' ? `${KIN_WORDS[g.x!.a!]?.replace(/ \(.*\)$/, '') ?? el(g.x!.a!)} coupled to ${KIN_WORDS[g.x!.b!]?.replace(/ \(.*\)$/, '') ?? el(g.x!.b!)}`
    : g.kin === 'tree' ? `random formula reactions among ${K.species.join(', ')}` : KIN_WORDS[g.kin] ?? el(g.kin);
  const parts = [kin[0].toUpperCase() + kin.slice(1) + '.'];
  // (the couplings with a strategy)
  const cw = (g.x?.couple ?? []).map((c) => /^([A-Z]):([^|]+)\|(.+)$/.exec(c)).filter((st) => st).map((st) => {
    const [, k, t, e] = st!;
    return ({ D: `${e} sets how fast ${t} spreads`, P: `${e} tunes ${t}`, G: `${e} speeds or slows ${t}’s reaction`, X: `${t} is pushed by ${e}’s spreading`, A: `${t} rides ${e}’s slopes` } as Record<string, string>)[k];
  });
  if (cw.length) parts.push(cw.join('; ') + '.');
  if (g.init === 'own') parts.push(K.starts && g.ks !== undefined ? `From its own start: ${K.starts(seeded(g.ks)).name}.` : 'From its own start.');
  const tr = Object.entries(g.tr).filter(([s]) => !K.still?.includes(s));
  // (alike ones grouped: "u and v diffuse")
  const by = new Map<string, string[]>();
  for (const [s, t] of tr) { const w = trWords(g, s, t); by.set(w, [...(by.get(w) ?? []), s]); }
  const list = (ss: string[]) => (ss.length > 1 ? `${ss.slice(0, -1).join(', ')} and ${ss[ss.length - 1]}` : ss[0]);
  // (the verb made plural for a group: diffuses → diffuse, stays → stay, is → are, has → have)
  const plural = (w: string) => w.replace(/^is\b/, 'are').replace(/^has\b/, 'have').replace(/^(\w+?)(e?s)\b/, (_m, st, es) => (es === 'es' && /(ss|sh|ch|x)$/.test(st) ? st : st + (es === 'es' ? 'e' : '')));
  const ts = [...by].map(([w, ss]) => `${list(ss)} ${ss.length > 1 ? plural(w) : w}`);
  if (ts.length) parts.push(ts.join('; ') + '.');
  if (g.mods.length) parts.push(g.mods.map(modWords).join('; ') + '.');
  if (g.fl && fluidOK(g)) {
    const src = g.fl.src.map((x) => ({ buoy: `${g.fl!.a} rising or sinking (buoyancy)`, tilt: `${g.fl!.a} rising or sinking, which way set by ${g.fl!.b}`, pull: `${g.fl!.a} sinking toward ${g.fl!.b} (or away)`, follow: `${g.fl!.a} rising or sinking along the flow, its down turning with it`, jac: `where ${g.fl!.a}’s and ${g.fl!.b}’s slopes cross`, spin: `${g.fl!.b} spinning it` })[x]);
    parts.push(`All of it carried by a fluid that it stirs: ${src.join(', ')}.`);
  }
  return parts.join(' ');
}
