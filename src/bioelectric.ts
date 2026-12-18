/**
 * Bioelectric tissues, after BETSE (the Levin group's BioElectric Tissue Simulation Engine, gitlab.com/betse/betse):
 * a sheet of cells, each well mixed inside, joined to its neighbours by gap junctions, with a membrane
 * voltage V (mV) set by its channels. What each rule borrows from BETSE:
 * - gap junctions that close when the voltages either side differ (its Gap_Junction_i: open = gmin + the difference of
 *   two logistic steps at ±vth, vg wide), so cells unlike their neighbours seal themselves off;
 * - bistable membranes (voltage-gated K⁺/Na⁺ channels' positive feedback, here a cubic): a pattern of voltages that
 *   holds, the planarian two-head memory;
 * - ligand-gated channels with Hill functions (its networks' "ion channel gating"): a morphogen opening a channel;
 * - electrodiffusion through the junctions (its electroflux, linearised): a charged morphogen drifting down the
 *   voltage gradient (Levin's serotonin and left-right asymmetry);
 * - Morris–Lecar membranes (its vg_morrislecar): excitable cells, voltage waves running cell to cell.
 * The cells: Voronoi cells round seeds jittered about a grid cs pixels apart (from each pixel's own position, no reagents).
 */
import type { Overlay, RuleDef } from './rule';

const DIRS = ['east', 'west', 'north', 'south'] as const;
const STEP: Record<string, [number, number]> = { east: [1, 0], west: [-1, 0], north: [0, -1], south: [0, 1] };
/** The cell a pixel is in, as lines defining `${v}` (its id): cells round seeds jittered about a grid cs pixels apart,
 *  each pixel taking the nearest of the nine round it (Voronoi: irregular cells, as tissue's), a fixed size in pixels
 *  (Dan: at 512 the 1/32-of-the-field cells were too big to stay mixed; and the bricks looked blocky). */
const voronoi = (v: string, X: string, Y: string) => {
  const L = [`float ${v}_gx = floor(${X}/cs);`, `float ${v}_gy = floor(${Y}/cs);`, `float ${v}_d = 1e9;`, `float ${v} = 0.0;`];
  for (const j of [-1, 0, 1]) for (const i of [-1, 0, 1]) {
    const c = `${v}_${i + 1}${j + 1}`;
    L.push(`float ${c}x = ${v}_gx + ${i}.0;`, `float ${c}y = ${v}_gy + ${j}.0;`,
      // (hashes of the grid cell, 0 to 1, from whole numbers only: exact, so a pixel and its neighbours always agree on
      // the cells; sin hashes rounded differently in different copies and pixels leaked into the next cell)
      `float ${c}h = fmod(${c}x*37.0 + ${c}y*61.0 + ${c}x*${c}y*17.0 + ${c}x*${c}x*5.0 + 9700.0, 97.0)/97.0;`,
      `float ${c}k = fmod(${c}x*53.0 + ${c}y*29.0 + ${c}x*${c}y*7.0 + ${c}y*${c}y*11.0 + 8900.0, 89.0)/89.0;`,
      `float ${c}d = hypot((${c}x + 0.5 + 0.8*(${c}h - 0.5))*cs - ${X}, (${c}y + 0.5 + 0.8*(${c}k - 0.5))*cs - ${Y});`,
      `${v} = mix(${v}, ${c}x*4096.0 + ${c}y, step(${c}d, ${v}_d));`, `${v}_d = min(${v}_d, ${c}d);`);
  }
  return L.join('\n');
};
/** Per neighbour: same (1 inside this cell, 0 across a membrane) and gate (how open the junction is, from the voltage
 *  difference). */
const CELL_LINES = `float px = get_global_id(0) + 0.5;
float py = get_global_id(1) + 0.5;
${voronoi('me', 'px', 'py')}
${DIRS.map((d) => { const [dx, dy] = STEP[d];
    return `${voronoi(`n_${d}`, `(px + ${dx}.0)`, `(py + ${dy}.0)`)}
float same_${d} = step(abs(n_${d} - me), 0.5);
float gate_${d} = gmin + (1.0 - gmin)*(1.0/(1.0 + exp((V - ${d}_V - vth)/vg)) - 1.0/(1.0 + exp((V - ${d}_V + vth)/vg)));`; }).join('\n')}`;
/** q's spread: fast inside a cell (Dc), through the junctions (gj × gate) across membranes; with z, drift down V's
 *  difference too (electrodiffusion: a cation flows toward the lower voltage, z/VT per mV) */
const spread = (q: string, gj: string, drift?: string, gated = true) => DIRS.map((d) =>
  `(same_${d}*Dc + (1.0 - same_${d})*${gj}${gated ? `*gate_${d}` : ''})*(${d}_${q} - ${q}${drift ? ` + ${drift}*0.5*(${d}_${q} + ${q})*(${d}_V - V)` : ''})`).join(' + ');
const GATE_PARAMS = [
  { name: 'Dc', value: 0.2, min: 0, max: 0.25 },
  { name: 'gj', value: 0.02, min: 0, max: 0.25 },
  { name: 'vth', value: 10, min: 1, max: 200 },
  { name: 'vg', value: 4, min: 0.5, max: 20 },
  { name: 'gmin', value: 0.002, min: 0, max: 1 },
  { name: 'cs', value: 8, min: 3, max: 32 },
];
const GATE_HINTS: Record<string, string> = {
  Dc: 'How fast things spread inside a cell (well mixed: as high as it goes)',
  gj: 'How strongly gap junctions join neighbouring cells, wide open',
  vth: 'The voltage difference (mV) at which gap junctions close: neighbours more unlike than this seal off from each other. Raise it far to leave them all open',
  vg: 'How sharply the junctions close around vth (mV)',
  gmin: 'How open a closed junction still is',
  cs: 'How big the cells are (pixels): smaller, finer and smoother',
};
// (cell walls shown faintly: the custom palette's edge term)
const base = {
  laplacian: 'stencil' as const,
  size: { width: 256, height: 256 },
};

/** BETSE's bistable cells with voltage-gated gap junctions: a written pattern of voltages holds (pattern memory). */
export const BIO_MEMORY: RuleDef = {
  ...base,
  name: 'Bioelectric memory (voltage-gated gap junctions)',
  description: 'A sheet of cells after BETSE (the Levin group\'s bioelectric simulator), each with a membrane voltage V that is '
    + 'bistable: resting near −70 mV or depolarised near −10 mV (voltage-gated channels feeding back, as a cubic). Gap junctions join '
    + 'neighbours, but close when their voltages differ by more than vth, so a depolarised cell beside resting ones seals itself off '
    + 'and the pattern holds: a bioelectric memory, as the planarian two-head pattern is. It starts with the same face twice: on the '
    + 'left the junctions work and the face holds, cell for cell; in the box on the right they are held open (vth painted high) and it '
    + 'melts and spreads to fill the box. Paint depolarised cells with Seed (Erase '
    + 'rests them). Raise vth past ~60 to leave the junctions open: the depolarised state then invades and the pattern is lost.',
  reagents: ['V'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1 },
    ...GATE_PARAMS,
    { name: 'Vr', value: -70, min: -100, max: 0 },
    { name: 'Vt', value: -48, min: -100, max: 0 },
    { name: 'Vd', value: -10, min: -100, max: 30 },
    { name: 'rate', value: 2e-6, min: 0, max: 2e-5 },
  ],
  paramHints: { ...GATE_HINTS, Vr: 'The resting voltage (mV)', Vd: 'The depolarised voltage (mV)', Vt: 'The threshold between them (mV): nearer Vr, the depolarised state spreads more easily', rate: 'How fast a membrane settles to one of its two voltages' },
  paintable: ['vth'],
  formula: `${CELL_LINES}
delta_V = -rate*(V - Vr)*(V - Vt)*(V - Vd) + ${spread('V', 'gj')};`,
  rest: [-70],
  seed: [-10],
  seedNoise: [0],
  initial: [
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -70 }, shape: { type: 'everywhere' } },
    // (a face: two eyes and a mouth, as Levin's tadpole face pre-pattern; twice: the left one's junctions gated, the
    // right one's held open (vth painted high), so the one holds while the other spreads)
    ...[0, 0.5].flatMap((o): Overlay[] => [
      { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -10 }, shape: { type: 'circle', cx: o + 0.14, cy: 0.33, r: 0.075 } },
      { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -10 }, shape: { type: 'circle', cx: o + 0.36, cy: 0.33, r: 0.075 } },
      { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -10 }, shape: { type: 'rectangle', x0: o + 0.1, y0: 0.6, x1: o + 0.4, y1: 0.7 } },
    ]),
    { chem: 'vth', op: 'overwrite', fill: { type: 'constant', value: 200 }, shape: { type: 'rectangle', x0: 0.54, y0: 0.15, x1: 0.94, y1: 0.85 } },
  ],
  view: { reagent: 'V', low: -80, high: 0, stepsPerFrame: 20 },
};

/** Vmem and morphogens in a loop (BETSE's ligand-gated channels, Hill functions): a short-range morphogen opening a
 *  depolarising channel, a long-range one opening a hyperpolarising one, both made by depolarised cells: a
 *  self-organised pre-pattern of depolarised patches. */
export const BIO_PREPATTERN: RuleDef = {
  ...base,
  name: 'Bioelectric pre-pattern (morphogens gating channels)',
  description: 'Cells after BETSE whose voltage V and two morphogens close a loop, as Levin\'s pre-patterns do. Depolarised cells make '
    + 'm, which makes more of itself and of h (Gierer and Meinhardt\'s activator and inhibitor); m opens a Na⁺ channel (a Hill '
    + 'function: depolarising, so more m is made). m passes only through gap junctions, which close between cells of unlike '
    + 'voltage, so it stays in its patch; h passes freely and reaches further, holding other patches off. Cells only join in once '
    + 'competent (c), and competence spreads out from the middle as a front: behind it the tissue sorts itself into spaced '
    + 'depolarised cells, ring by ring, as feather buds and bristles are laid down behind a wave spreading over the skin: a '
    + 'bioelectric pre-pattern, each spot where an organ will form. Seed makes cells competent and depolarised. vth for how readily m is held in.',
  reagents: ['V', 'm', 'h', 'c'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1 },
    ...GATE_PARAMS.map((p) => (p.name === 'gj' ? { ...p, value: 0.005 } : p)),
    { name: 'gj_h', value: 0.25, min: 0, max: 0.25 },
    { name: 'gL', value: 0.002, min: 0, max: 0.02 },
    { name: 'gNa', value: 0.008, min: 0, max: 0.05 },
    { name: 'Km', value: 1, min: 0.01, max: 4 },
    { name: 'rate', value: 0.01, min: 0, max: 0.03 },
    { name: 'sat', value: 0.1, min: 0, max: 1 },
    { name: 'nu', value: 1, min: 0.1, max: 4 },
    { name: 'basal', value: 0.002, min: 0, max: 0.1 },
    { name: 'rc', value: 0.002, min: 0, max: 0.01 },
  ],
  paramHints: { ...GATE_HINTS, gj_h: 'How freely h passes the junctions (always open to it): further, the patches sit further apart',
    gL: 'The leak channel, pulling V to −70 mV', gNa: 'The Na⁺ channel m opens (toward +30 mV)',
    Km: 'How much m half-opens its channel (Hill, power 2)', rate: 'How fast the morphogens are made and broken down',
    sat: 'How soon m\'s making of itself saturates: higher, broader patches', nu: 'How fast h breaks down against m',
    basal: 'm made everywhere a little, so patches can start',
    rc: 'How fast competence c takes hold: the front sweeps faster' },
  paintable: ['vth'],
  formula: `${CELL_LINES}
// (competent: switched on sharply as the front passes, so each cell starts as the whole sheet once did)
float cc = smoothstep(0.4, 0.6, c);
float on = 0.25 + 0.75*smoothstep(-60.0, -30.0, V);
float am = m*m/(Km*Km + m*m);
delta_V = gL*(-70.0 - V) + gNa*cc*am*(30.0 - V) + ${spread('V', 'gj')};
// (nothing made or broken down until competence arrives)
delta_m = rate*cc*(on*m*m/(max(h, 0.01)*(1.0 + sat*m*m)) - m + basal) + ${spread('m', 'gj')};
// c: competence, a front sweeping through the tissue (Fisher's: taking hold where it has neighbours that have it)
delta_c = rc*c*(1.0 - c) + ${spread('c', '0.01', undefined, false)};
delta_h = rate*cc*(m*m - nu*h) + ${spread('h', 'gj_h', undefined, false)};`,
  rest: [-70, 0, 0, 0],
  seed: [-10, 3, null, 1],
  seedNoise: [0, 0, 0, 0],
  initial: [
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -70 }, shape: { type: 'everywhere' } },
    { chem: 'm', op: 'overwrite', fill: { type: 'white_noise', low: 0.5, high: 1.5 }, shape: { type: 'everywhere' } },
    { chem: 'h', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    // (competent at first only in the middle; the front then spreads out)
    { chem: 'c', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 0.04 } },
  ],
  view: { reagent: 'V', low: -80, high: 0, stepsPerFrame: 20 },
};

/** A charged morphogen through the junctions, drifting down the voltage gradient (BETSE's electrodiffusion; Levin's
 *  serotonin gathering on one side, set up by ion pumps, in left-right asymmetry). */
export const BIO_ELECTROPHORESIS: RuleDef = {
  ...base,
  name: 'Bioelectric gradient (a morphogen drifting in the voltage)',
  description: 'Cells after BETSE with ion pumps (pump, paintable: more pump, more depolarised, from −70 toward −10 mV) and a '
    + 'charged morphogen m that moves from cell to cell through the gap junctions, both spreading and drifting down the voltage '
    + 'difference (electrodiffusion, as a cation does: toward the more negative side). It starts as an embryo (a disc, sealed from the cells round it) with its pumps strongest on the '
    + 'left: m, even at first, drains from the left and gathers in a crescent on the right, where the cells are most negative, as '
    + 'Levin found serotonin gathering on one side of the early frog embryo, set up by its pumps (left-right asymmetry). Paint pump with the Params tool to move where m goes; z for its charge (negative: it goes the other way).',
  reagents: ['m', 'V'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1 },
    ...GATE_PARAMS.map((p) => (p.name === 'gj' ? { ...p, value: 0.2 } : p)),
    { name: 'gL', value: 0.01, min: 0, max: 0.05 },
    { name: 'pump', value: 0, min: 0, max: 1 },
    { name: 'z', value: 0.04, min: -0.08, max: 0.08 },
  ],
  paramHints: { ...GATE_HINTS, gL: 'How fast V settles to what the pumps set', pump: 'The ion pumps: 0 rests the cell at −70 mV, 1 depolarises it to −10',
    z: 'm\'s charge over the thermal voltage (per mV): positive, m drifts toward the more negative cells; negative, the other way' },
  paintable: ['pump', 'vth'],
  formula: `${CELL_LINES}
delta_V = gL*(-70.0 + 60.0*pump - V) + ${spread('V', 'Dc')};
delta_m = ${spread('m', 'gj', 'z')};`,
  rest: [1, -70],
  seed: [3, null],
  seedNoise: [0, 0],
  initial: [
    // (an embryo, a disc: the cells round it held far from its voltages (pump 2, +50 mV), so its junctions to them stay
    // shut; inside, pumps strongest on its left, m starting even)
    { chem: 'pump', op: 'overwrite', fill: { type: 'constant', value: 2 }, shape: { type: 'everywhere' } },
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: 50 }, shape: { type: 'everywhere' } },
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: 0 }, shape: { type: 'everywhere' } },
    { chem: 'pump', op: 'overwrite', fill: { type: 'ramp', from: 1, to: 0, axis: 'x' }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 0.36 } },
    { chem: 'V', op: 'overwrite', fill: { type: 'ramp', from: -10, to: -70, axis: 'x' }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 0.36 } },
    { chem: 'm', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'circle', cx: 0.5, cy: 0.5, r: 0.36 } },
  ],
  view: { reagent: 'm', low: 0, high: 3, stepsPerFrame: 50, customOff: ['V'] },
};

/** Morris–Lecar membranes (as BETSE's vg_morrislecar: Ca²⁺ in, K⁺ out) joined by gap junctions: excitable cells, a
 *  pacemaker's voltage spikes running out cell to cell. */
export const BIO_EXCITABLE: RuleDef = {
  ...base,
  name: 'Bioelectric excitable tissue (Morris–Lecar cells)',
  description: 'Cells after BETSE with Morris–Lecar membranes: a fast Ca²⁺ channel that depolarises and a slower K⁺ channel (w) '
    + 'that brings V back, so a cell kicked past threshold fires a spike, then rests. Gap junctions pass each spike to the '
    + 'neighbours, so spikes run across the sheet as waves, as in a heart or an early embryo\'s calcium waves. It starts with a wave '
    + 'broken off half way: its free end curls round into spirals that keep coming back (re-entry, as in a heart\'s arrhythmia), '
    + 'and a pacemaker off to one side whose rings fight them for the tissue. '
    + 'Seed kicks cells; paint more of the steady current Iapp to make a pacemaker that fires by itself. Lower vth to have the '
    + 'junctions close where neighbours differ, as they do in a spike\'s front: the tissue then stops passing them on (a block).',
  reagents: ['V', 'w'],
  params: [
    { name: 'timestep', value: 0.5, min: 0, max: 1 },
    ...GATE_PARAMS.map((p) => (p.name === 'gj' ? { ...p, value: 0.05 } : p.name === 'vth' ? { ...p, value: 200 } : p)),
    { name: 'slow', value: 10, min: 1, max: 40 },
    { name: 'Iapp', value: 80, min: -50, max: 300 },
    { name: 'gCa', value: 4.4, min: 0, max: 10 },
    { name: 'gK', value: 8, min: 0, max: 20 },
    { name: 'gL', value: 2, min: 0, max: 10 },
    { name: 'phi', value: 0.04, min: 0.001, max: 0.2 },
  ],
  paramHints: { ...GATE_HINTS, slow: 'The membranes slowed this many times (their capacitance, 20 μF/cm² × slow), so the junctions can keep up',
    Iapp: 'A steady current into the cell (μA/cm²): the sheet sits at 80, just short of firing by itself; about 90 and over, a cell fires again and again (a pacemaker)',
    gCa: 'The Ca²⁺ channel (fast, depolarising toward +120 mV)', gK: 'The K⁺ channel (slow, w: back toward −84 mV)',
    gL: 'The leak (toward −60 mV)', phi: 'How fast the K⁺ channel opens and closes: lower, longer spikes' },
  paintable: ['Iapp', 'vth'],
  formula: `${CELL_LINES}
float minf = 0.5*(1.0 + tanh((V + 1.2)/18.0));
float winf = 0.5*(1.0 + tanh((V - 2.0)/30.0));
float tauw = 1.0/cosh((V - 2.0)/60.0);
delta_V = (Iapp - gL*(V + 60.0) - gCa*minf*(V - 120.0) - gK*w*(V + 84.0))/(20.0*slow) + ${spread('V', 'gj')};
delta_w = phi*(winf - w)/(tauw*slow);`,
  rest: [-60, 0.01],
  seed: [30, null],
  seedNoise: [0, 0],
  initial: [
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -60 }, shape: { type: 'everywhere' } },
    { chem: 'w', op: 'overwrite', fill: { type: 'constant', value: 0.01 }, shape: { type: 'everywhere' } },
    // (a wave broken off half way: its free end curls into spirals that keep coming back round, re-entry, as in a
    // heart's arrhythmia; the band behind it still recovering, so it can only go one way)
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: 30 }, shape: { type: 'rectangle', x0: 0.45, y0: 0, x1: 0.5, y1: 0.5 } },
    { chem: 'w', op: 'overwrite', fill: { type: 'constant', value: 0.45 }, shape: { type: 'rectangle', x0: 0.38, y0: 0, x1: 0.45, y1: 0.5 } },
    // (and a pacemaker off to one side, its rings fighting the spirals for the tissue)
    { chem: 'Iapp', op: 'overwrite', fill: { type: 'constant', value: 110 }, shape: { type: 'circle', cx: 0.8, cy: 0.7, r: 0.05 } },
  ],
  view: { reagent: 'V', low: -60, high: 40, stepsPerFrame: 20 },
};

/** Message solitons (Dan: shoot a soliton at a window to change its state; which ones a window admits): cells are
 *  painted regions of L (a lock number; 0 is the sea between), each with a bistable V as in BIO_MEMORY. Messengers are
 *  Gray-Scott spots (mu, mv) riding painted lanes (vx, vy, params) and carrying p: an address (round(p)) and a bit
 *  (p above it: switch on; below: off). A membrane face passes a spot only when its address matches the cell's lock
 *  (a ligand-gated junction); inside, the spot dies, kicking V toward on or off. */
const FACE = (d: string) => `float lk_${d} = max(L, ${d}_L);
float same_${d} = step(abs(${d}_L - L), 0.5);
float key_${d} = max(p*step(L, 0.5), ${d}_p*step(${d}_L, 0.5));
float open_${d} = same_${d} + (1.0 - same_${d})*step(0.5, lk_${d})*(1.0 - smoothstep(0.3, 0.45, abs(key_${d} - lk_${d})));`;
const through = (q: string, D: string) => DIRS.map((d) => `open_${d}*(${d}_${q} - ${q})`).join(' + ').replace(/^/, `${D}*(`) + ')';
export const BIO_MESSAGES: RuleDef = {
  ...base,
  fixed: ['L'],
  name: 'Bioelectric messages (keyed solitons switching cells)',
  description: 'Cells (painted locks L 1, 2, 3…, sea between) each holding a bistable voltage V, and messenger spots riding the '
    + 'painted lanes, each carrying an address and a bit in p. A cell lets a messenger in only when the address matches its lock '
    + '(a ligand-gated junction): inside, the messenger dies, kicking the cell on (bit up) or off (bit down). The rest are '
    + 'turned away at its membrane. Here: "cell 1 on" reaches cell 1 and switches it on; the same message sent to cell 2 is '
    + 'refused; "cell 3 on" switches cell 3. p = address + 0.25 is on, address − 0.25 off (0.75: cell 1 off). Seed drops a '
    + '"cell 1 on" messenger; paint vx, vy with the Params tool for lanes. The cells\' voltage is slow (rate) so each switches '
    + 'as one.',
  reagents: ['V', 'mu', 'mv', 'p', 'L'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1 },
    { name: 'Dc', value: 0.2, min: 0, max: 0.25 },
    { name: 'Du', value: 0.2, min: 0, max: 0.25 },
    { name: 'Dv', value: 0.1, min: 0, max: 0.25 },
    { name: 'Fm', value: 0.035, min: 0, max: 0.1 },
    { name: 'km', value: 0.066, min: 0, max: 0.1 },
    { name: 'kin', value: 0.05, min: 0, max: 0.5 },
    { name: 'kick', value: 2, min: 0, max: 5 },
    { name: 'Dq', value: 0.5, min: 0, max: 1 },
    { name: 'Vr', value: -70, min: -100, max: 0 },
    { name: 'Vt', value: -48, min: -100, max: 0 },
    { name: 'Vd', value: -10, min: -100, max: 30 },
    { name: 'rate', value: 2e-7, min: 0, max: 2e-5 },
    { name: 'vx', value: 0, min: -0.2, max: 0.2 },
    { name: 'vy', value: 0, min: -0.2, max: 0.2 },
  ],
  paintable: ['vx', 'vy'],
  formula: `${DIRS.map(FACE).join('\n')}
float cell = step(0.5, L);
float sea = 1.0 - cell;
// (lanes in the sea only, y down as painted)
float ux = vx*sea;
float uy = -vy*sea;
float bit = p - floor(p + 0.5);
float tgt = mix(Vr, Vd, step(0.0, bit));
delta_V = cell*(-rate*(V - Vr)*(V - Vt)*(V - Vd) + Dc*(${DIRS.map((d) => `same_${d}*(${d}_V - V)`).join(' + ')}) + kick*mv*(tgt - V));
delta_mu = (advect_mu(ux, uy) - mu)/timestep + ${through('mu', 'Du')} - mu*mv*mv + Fm*(1.0 - mu);
delta_mv = (advect_mv(ux, uy) - mv)/timestep + ${through('mv', 'Dv')} + mu*mv*mv - (Fm + km + kin*cell)*mv;
// p: carried with the spot, each cell taking the spot-weighted mean round it (so it isn't diluted), kept where no spot
float W = mv + ${DIRS.map((d) => `open_${d}*${d}_mv`).join(' + ')} + 1e-6;
float mp = (mv*p + ${DIRS.map((d) => `open_${d}*${d}_mv*${d}_p`).join(' + ')})/W;
delta_p = Dq*smoothstep(0.0005, 0.005, W)*(mp - p);
delta_L = 0.0;`,
  rest: [-70, 1, 0, 0, 0],
  seed: [null, 0.5, 0.25, 1.25, null],
  seedNoise: [0, 0, 0, 0, 0],
  initial: [
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -70 }, shape: { type: 'everywhere' } },
    { chem: 'mu', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
    ...[1, 2, 3].flatMap((k, i): Overlay[] => [
      { chem: 'L', op: 'overwrite', fill: { type: 'constant', value: k }, shape: { type: 'circle', cx: 0.78, cy: 0.2 + 0.3 * i, r: 0.1 } },
      { chem: 'vx', op: 'overwrite', fill: { type: 'constant', value: 0.05 }, shape: { type: 'rectangle', x0: 0.05, y0: 0.2 + 0.3 * i - 0.04, x1: 0.7, y1: 0.2 + 0.3 * i + 0.04 } },
      // messengers: to cell 1 "1 on" (admitted), to cell 2 "1 on" (wrong address: turned away), to cell 3 "3 on"
      { chem: 'mv', op: 'overwrite', fill: { type: 'constant', value: 0.25 }, shape: { type: 'circle', cx: 0.12, cy: 0.2 + 0.3 * i, r: 0.02 } },
      { chem: 'mu', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'circle', cx: 0.12, cy: 0.2 + 0.3 * i, r: 0.02 } },
      { chem: 'p', op: 'overwrite', fill: { type: 'constant', value: [1.25, 1.25, 3.25][i] }, shape: { type: 'circle', cx: 0.12, cy: 0.2 + 0.3 * i, r: 0.03 } },
    ]),
  ],
  view: { reagent: 'V', low: -80, high: 0, stepsPerFrame: 10 },
};

/** Regeneration (Dan: delete a bit of the face and it grows back): the bioelectric memory as BIO_MEMORY's, and an
 *  anatomy A that grows to fill wherever the voltage says (depolarised) and recedes elsewhere. The voltage is the target
 *  shape, as Levin's: cut tissue and it regrows to it; depolarise cells somewhere new (as his ectopic eyes, induced
 *  with ion channels) and an eye grows there. */
const FACE_V: Overlay[] = [
  { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -10 }, shape: { type: 'circle', cx: 0.3, cy: 0.33, r: 0.1 } },
  { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -10 }, shape: { type: 'circle', cx: 0.7, cy: 0.33, r: 0.1 } },
  { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -10 }, shape: { type: 'rectangle', x0: 0.25, y0: 0.62, x1: 0.75, y1: 0.73 } },
];
export const BIO_REGEN: RuleDef = {
  ...BIO_MEMORY,
  fixed: ['V'],
  name: 'Bioelectric regeneration (anatomy regrowing to the voltage)',
  description: 'The bioelectric memory (cells after BETSE holding a pattern of depolarised cells, sealed in by voltage-gated '
    + 'gap junctions), and an anatomy A that grows wherever the voltage says, spreading from what is already there, and '
    + 'recedes elsewhere: the voltage is the target shape, as Levin\'s planarians and tadpoles regrow to theirs. It starts with '
    + 'half an eye and part of the mouth cut away, regrowing, and a patch of depolarised cells on the forehead where there is no eye '
    + 'yet: one grows there slowly, from nothing (as Levin\'s eyes induced on a tadpole\'s gut with an ion channel). Erase cuts '
    + 'tissue (A only: the voltage stays, the memory of the shape) and it grows back over a few thousand steps (keep the steps a '
    + 'frame low to watch it: AFAP at 1000 fps); Seed depolarises cells, a new target.',
  reagents: ['V', 'A'],
  params: [
    ...BIO_MEMORY.params,
    { name: 'Da', value: 0.02, min: 0, max: 0.25 },
    { name: 'grow', value: 0.002, min: 0, max: 0.02 },
    { name: 'sprout', value: 0.00002, min: 0, max: 0.001 },
    { name: 'shrink', value: 0.005, min: 0, max: 0.05 },
  ],
  paramHints: { ...BIO_MEMORY.paramHints, Da: 'How fast anatomy spreads', grow: 'How fast anatomy grows where the voltage asks for it (a front from what\'s left)',
    sprout: 'How fast anatomy starts from nothing where the voltage asks for it', shrink: 'How fast anatomy goes where the voltage doesn\'t ask for it' },
  formula: `${BIO_MEMORY.formula}
// (anatomy: grows where the cells are depolarised, from what's there (a front) and a little from nothing, and recedes
// where they rest)
float want = smoothstep(-50.0, -30.0, V);
delta_A = Da*laplacian_A + want*(grow*A*(1.0 - A) + sprout*(1.0 - A)) - shrink*(1.0 - want)*A;`,
  rest: [-70, 0],
  seed: [-10, null],
  seedNoise: [0, 0],
  initial: [
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -70 }, shape: { type: 'everywhere' } },
    ...FACE_V,
    ...FACE_V.map((o): Overlay => ({ ...o, chem: 'A', fill: { type: 'constant', value: 1 } })),
    // (cut: the right eye's outer half and the mouth's left end)
    { chem: 'A', op: 'overwrite', fill: { type: 'constant', value: 0 }, shape: { type: 'rectangle', x0: 0.7, y0: 0.2, x1: 0.85, y1: 0.46 } },
    { chem: 'A', op: 'overwrite', fill: { type: 'constant', value: 0 }, shape: { type: 'rectangle', x0: 0.22, y0: 0.6, x1: 0.45, y1: 0.75 } },
    // (a new target, no eye there yet)
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -10 }, shape: { type: 'circle', cx: 0.5, cy: 0.12, r: 0.08 } },
  ],
  view: { reagent: 'A', low: 0, high: 1, stepsPerFrame: 10 },
};

/** Morris–Lecar tissue started with three pacemakers of different rates: the fastest one's rings take over the others'
 *  ground (overdrive, as a heart's fastest pacemaker sets its beat). */
export const BIO_EXCITABLE_PACE: RuleDef = {
  ...BIO_EXCITABLE,
  name: 'Bioelectric excitable tissue 2 (racing pacemakers)',
  description: 'Bioelectric excitable tissue (Morris–Lecar cells after BETSE, joined by gap junctions) with three pacemakers '
    + 'firing at different rates (steady currents Iapp 95, 105 and 120). Where their rings meet they annihilate, and the '
    + 'fastest one\'s meeting lines are pushed back into the others\' ground until it sets the beat for the whole sheet, as a '
    + 'heart\'s fastest pacemaker does (overdrive). Paint Iapp to add or quicken pacemakers; Seed kicks cells.',
  initial: [
    BIO_EXCITABLE.initial[0], BIO_EXCITABLE.initial[1],
    ...([[0.2, 0.3, 95], [0.7, 0.2, 105], [0.55, 0.75, 120]] as const).map(([cx, cy, v]): Overlay =>
      ({ chem: 'Iapp', op: 'overwrite', fill: { type: 'constant', value: v }, shape: { type: 'circle', cx, cy, r: 0.05 } })),
  ],
};
/** Morris–Lecar tissue with patchy excitability: a broken wave wanders, breaking up and finding its way round. */
export const BIO_EXCITABLE_PATCHY: RuleDef = {
  ...BIO_EXCITABLE,
  name: 'Bioelectric excitable tissue 3 (patchy tissue)',
  description: 'Bioelectric excitable tissue (Morris–Lecar cells after BETSE, joined by gap junctions) whose cells are '
    + 'unevenly excitable (Iapp, smooth noise from 50 to 88): waves slow and stall in the poorer patches, so a broken wave '
    + 'wanders, its free ends curling one way and then another, as scarred heart tissue lets re-entry find its way round. '
    + 'Paint Iapp to change the patches; Seed kicks cells.',
  initial: [
    ...BIO_EXCITABLE.initial.filter((o) => o.chem !== 'Iapp'),
    { chem: 'Iapp', op: 'overwrite', fill: { type: 'smooth_noise', low: 50, high: 88, size: 40 }, shape: { type: 'everywhere' } },
  ],
};

/** Repair (Dan: the voltage pattern should be a message shared between cells, not stamped in): no fixed target. Each
 *  cell's voltage is bistable with its junctions open, so a depolarised patch's edge can move; depolarised cells give
 *  off a signal h that spreads far and fast (exact diffusion, by FFT) and raises every cell's threshold. A patch too small makes too
 *  little h and grows, one too big shrinks: each keeps its size, so half an eye grows back to a whole one. */
export const BIO_REPAIR: RuleDef = {
  ...base,
  laplacian: 'spectral',
  name: 'Bioelectric repair (patches that keep their size)',
  description: 'Cells after BETSE with a bistable voltage V and open gap junctions, so a patch of depolarised cells can grow or '
    + 'shrink at its edge, and a signal h that depolarised cells give off, spreading far and fast round them and raising every '
    + 'cell\'s threshold. Nothing is stamped in: the cells keep the pattern up between them. A patch too small makes too '
    + 'little h and grows, one too big makes too much and shrinks, so each keeps its size. It starts as a face with half the '
    + 'right eye and the mouth\'s end cut away; they grow back. Erase cuts (voltage and all); Seed depolarises cells: a small '
    + 'patch grows to the same size, if there\'s room. Whole parts cut away don\'t come back (nothing remembers where they were). Left long, '
    + 'the patches slowly stretch toward stripes, as patches held by a long-range signal tend to.',
  reagents: ['V', 'h'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1 },
    ...GATE_PARAMS.map((p) => (p.name === 'vth' ? { ...p, value: 200 } : p.name === 'gj' ? { ...p, value: 0.0075 } : p)),
    { name: 'Vr', value: -70, min: -100, max: 0 },
    { name: 'Vt', value: -66, min: -100, max: 0 },
    { name: 'Vd', value: -10, min: -100, max: 30 },
    { name: 'rate', value: 2e-6, min: 0, max: 2e-5 },
    { name: 'kh', value: 60, min: 0, max: 150 },
    { name: 'heat_D1', value: 40, min: 0, max: 200 },
    { name: 'dh', value: 0.05, min: 0, max: 0.5 },
  ],
  paramHints: { ...GATE_HINTS, Vr: 'The resting voltage (mV)', Vd: 'The depolarised voltage (mV)',
    Vt: 'The threshold with no signal (mV): near Vr, so a patch with little h round it grows', rate: 'How fast a membrane settles to one of its two voltages',
    kh: 'How far the signal raises the threshold (mV per unit h): more, smaller patches', heat_D1: 'How fast the signal spreads (exact diffusion, by FFT: far in one step)',
    dh: 'How fast the signal breaks down: slower, it reaches further and the patches are bigger' },
  paintable: ['vth'],
  formula: `${CELL_LINES}
float on = smoothstep(-50.0, -30.0, V);
float Vth = Vt + kh*h;
delta_V = -rate*(V - Vr)*(V - Vth)*(V - Vd) + ${spread('V', 'gj')};
// (the signal spread exactly, by FFT: far and fast, so it keeps up with the edges it governs)
delta_h = (heat1_h - h)/timestep + dh*(on - h);`,
  rest: [-70, 0],
  seed: [-10, null],
  seedNoise: [0, 0],
  initial: [
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -70 }, shape: { type: 'everywhere' } },
    { chem: 'h', op: 'overwrite', fill: { type: 'constant', value: 0.3 }, shape: { type: 'everywhere' } },
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -10 }, shape: { type: 'circle', cx: 0.3, cy: 0.33, r: 0.1 } },
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -10 }, shape: { type: 'circle', cx: 0.7, cy: 0.33, r: 0.1 } },
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -10 }, shape: { type: 'circle', cx: 0.5, cy: 0.72, r: 0.1 } },
    // (cut: the right eye's outer half)
    { chem: 'V', op: 'overwrite', fill: { type: 'constant', value: -70 }, shape: { type: 'rectangle', x0: 0.7, y0: 0.2, x1: 0.85, y1: 0.46 } },
  ],
  view: { reagent: 'V', low: -80, high: 0, stepsPerFrame: 10 },
};
