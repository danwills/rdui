// node lab/run.mjs u-loop '{}'
// The whole contraption closed into one loop, with two pulse types so its tracks can cross. U cavity 3's wave gate and
// elliptical cavity, but no source loop: the waves leaving by door 2 hit an exit sensor in the lower section, which
// starts a type-B pulse on a return track; that runs up through the cavity (crossing the ellipse's type-A track at its
// bottom and top, and both walls) and across to a gated source by the wave gate, which fires the next burst: the gate
// starts an A pulse round the ellipse, that opens door 2, the waves leave, the exit sensor fires... One kick (a B
// pulse at the exit sensor) and it should keep going.
// The track value: 1 = A, 2 = B, 3 = both (a crossing), 4 = an A to B join, 5 = a B to A join (a converter of strength
// xk), so the converters need no paintables of their own and the rule fits in 7.
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

// (the track masks, from steps of the track value)
const s = (v: number) => `step(${v}, track)`;
const tA = `(${s(0.5)} - ${s(1.5)} + ${s(2.5)})`, tB = s(1.5), xab = `(${s(3.5)} - ${s(4.5)})`, xba = s(4.5);
export const U_LOOP_RULE: R.RuleDef = {
  ...R.U_CAVITY_3,
  name: 'U loop (lab)',
  reagents: ['a', 'b', 'u', 'v', 'e', 'r', 'e2', 'r2', 'clock'],
  rest: [1, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [0.5, 0.25, null, null, 1, null, null, null, null],
  seedNoise: [0, 0.25, 0, 0, 0, 0, 0, 0, 0],
  params: [...R.U_CAVITY_3.params.map((p) => (p.name === 'track' ? { ...p, max: 5 } : p)), { name: 'xk', value: 0.05, min: 0, max: 0.2 }],
  formula: `delta_a = D * D_a * laplacian_a - a*b*b + F*(1.0 - a);
delta_b = D * D_b * laplacian_b + a*b*b - (F + k)*b + (b/(1.0 + timestep*doorm*door_kill*max(e + e2, 0.0)) - b)/timestep;
delta_e = ${tA}*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + det*min(sg*u*u, 1.0) + xk*${xba}*max(e2 - 0.5, 0.0)) - (1.0 - ${tA})*e;
delta_r = ${tA}*eps*(e - gr*r) - (1.0 - ${tA})*r;
delta_e2 = ${tB}*(D_e*laplacian_e2 + ce*(e2*(1.0 - e2)*(e2 - ea) - r2) + det*min(sg*u*u, 1.0) + xk*${xab}*max(e - 0.5, 0.0)) - (1.0 - ${tB})*e2;
delta_r2 = ${tB}*eps*(e2 - gr*r2) - (1.0 - ${tB})*r2;
delta_v = ((v + timestep*(c2*laplacian_u - pin*b*u + (emit + gsrc*(max(e, 0.0) + max(e2, 0.0)))*sin(omega*clock)))/(1.0 + timestep*(sponge + wall*b)) - v)/timestep;
delta_u = (v + timestep*(c2*laplacian_u - pin*b*u + (emit + gsrc*(max(e, 0.0) + max(e2, 0.0)))*sin(omega*clock)))/(1.0 + timestep*(sponge + wall*b)) - sponge*u;
delta_clock = 1.0;`,
  initial: [],
};

// clear: the walls absorb where h is high (q = min(sw*h, 1): the pin let go, damped by absorb*q instead). h is a slow
// memory on the B track: the B pulse switches it on as it passes (hk*e2*(1 - h)) and it fades over ~1/hd steps. So the
// B pulse, sent back along the inside of the ellipse's wall, leaves the wall absorbing behind it for a while, and the
// ripples still bouncing round the cavity are soaked up (B's recovery r2 alone was too short-lived: ~10% of the way)
const q = 'min(sw*h, 1.0)';
export const U_LOOP_CLEAR_RULE: R.RuleDef = {
  ...U_LOOP_RULE,
  name: 'U loop, clearing (lab)',
  reagents: [...U_LOOP_RULE.reagents, 'h'],
  rest: [...U_LOOP_RULE.rest, 0],
  seed: [...U_LOOP_RULE.seed!, null],
  seedNoise: [...U_LOOP_RULE.seedNoise!, 0],
  params: [...U_LOOP_RULE.params, { name: 'absorb', value: 0.05, min: 0, max: 1 }, { name: 'sw', value: 2, min: 0, max: 20 },
    { name: 'hk', value: 0.05, min: 0, max: 0.5 }, { name: 'hd', value: 0.001, min: 0, max: 0.01 }, { name: 'hD', value: 0, min: 0, max: 1 }],
  formula: U_LOOP_RULE.formula.replaceAll('- pin*b*u +', `- pin*b*(1.0 - ${q})*u +`).replaceAll('(1.0 + timestep*(sponge + wall*b))', `(1.0 + timestep*(sponge + wall*b + absorb*${q}))`)
    + `\ndelta_h = hD*laplacian_h + ${tB}*hk*max(e2, 0.0)*(1.0 - h) - hd*h;`,
};

export default async function (cfg: { ignite?: boolean; builtin?: boolean | number; hd?: number; sw?: number; clear?: boolean | 'strip' | 'meander' | 'meander2'; absorb?: number; exDet?: number; steps?: number; every?: number; video?: number; exit?: [number, number]; noKick?: boolean; g?: Record<string, number> }) {
  const N = 512, hw = 3, jr = 18, th = jr + 1, tw = 9, cx = 256, cy = 256, A = 160, lat = 30, B = Math.sqrt(A * lat), C = Math.sqrt(A * A - B * B);
  const d2 = [Math.round(cx + C), Math.round(cy + lat)];
  const sdf = (x: number, y: number) => {
    const qx = (x - cx) / A, qy = (y - cy) / B, q = Math.hypot(qx, qy) || 1e-9;
    return (q - 1) / (Math.hypot((x - cx) / (A * A * q), (y - cy) / (B * B * q)) || 1e-9);
  };
  const sens = [102, 216], gIn = [120, 235];
  // the return track: from the exit sensor (just outside door 2, where the waves come out) down and left under the
  // cavity, up through it, then left along the top to the source by the gate
  const ex = cfg.exit ?? [430, 322], src = [85, 174];
  // (clear: along the inside of the ellipse's wall instead, round its bottom half from just past door 2 to its left end,
  // then up to the source)
  const wallPt = (deg: number, off: number) => { const t = (deg * Math.PI) / 180, nx = Math.cos(t) / A, ny = Math.sin(t) / B, n = Math.hypot(nx, ny); return [cx + A * Math.cos(t) + (off * nx) / n, cy + B * Math.sin(t) + (off * ny) / n]; };
  // (strip: the first route, the absorbing h then a strip across the cavity's middle, where the ripples bouncing
  // along its long axis all cross it)
  const ret = cfg.clear === true ? [[ex[0], ex[1]], ...Array.from({ length: 41 }, (_, k) => wallPt(50 + (130 * k) / 40, -4)), [85, 240], [85, 178]]
    // (meander: up into the cavity, left along y 290, up, right along y 222 and out through the top: longer in the
    // cavity, and its last stretch in it far from the gate, so the gate's burst isn't soaked up as it starts)
    // (meander2: into the cavity straight from the exit sensor, under door 2, so the clearing starts ~650 steps sooner)
    : cfg.clear === 'meander2' ? [[ex[0], ex[1]], [ex[0], 335], [352, 335], [352, 290], [160, 290], [160, 222], [300, 222], [300, 150], [85, 150], [85, 178]]
    : cfg.clear === 'meander' ? [[ex[0], ex[1]], [ex[0], 365], [300, 365], [300, 290], [160, 290], [160, 222], [352, 222], [352, 150], [85, 150], [85, 178]]
    : [[ex[0], ex[1]], [ex[0], 365], [300, 365], [300, 150], [85, 150], [85, 178]];
  const segD = (x: number, y: number) => {
    let best = 1e9;
    for (let k = 0; k + 1 < ret.length; k++) {
      const [ax, ay] = ret[k], [bx, by] = ret[k + 1], dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
      best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
    return best;
  };
  // (builtin: U cavity 4 from its own layout, the strip clearing's)
  const l = cfg.builtin ? await makeLab(R.BUILTIN_RULES[cfg.builtin === true ? 129 : cfg.builtin], N, { ...(cfg.absorb !== undefined ? { absorb: cfg.absorb } : {}), ...(cfg.hd !== undefined ? { hd: cfg.hd } : {}), ...(cfg.sw !== undefined ? { sw: cfg.sw } : {}), ...cfg.g }, 'initial') : await makeLab(cfg.clear ? U_LOOP_CLEAR_RULE : U_LOOP_RULE, N, { pin: 2, ...(cfg.absorb !== undefined ? { absorb: cfg.absorb } : {}), ...(cfg.hd !== undefined ? { hd: cfg.hd } : {}), ...(cfg.sw !== undefined ? { sw: cfg.sw } : {}), ...cfg.g }, 'rest');
  const { state, params } = await l.sim.readRegion(0, 0, N, N);
  const S4 = l.layout.S * 4, P4 = l.layout.P * 4, pn = l.layout.paramNames, rg = l.layout.reagents;
  const P = (n: string) => pn.indexOf(n), Rg = (n: string) => rg.indexOf(n);
  const ia = Rg('a'), ib = Rg('b'), iu = Rg('u'), iv = Rg('v'), ie = Rg('e'), ir = Rg('r'), ie2 = Rg('e2'), ir2 = Rg('r2');
  let crossings = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, px = x + 0.5, py = y + 0.5, edge = Math.min(x, N - 1 - x, y, N - 1 - y), d = sdf(px, py);
    const wall = Math.abs(d) <= hw || (Math.abs(py - cy) <= hw && d > 0 && px > 30 && px < N - 30);
    const door = Math.hypot(px - d2[0], py - d2[1]) <= jr;
    params[i * P4 + P('sponge')] = (d < -hw ? 0.0005 : 0.002) + (edge < 30 ? 0.3 * ((30 - edge) / 30) ** 2 : 0);
    params[i * P4 + P('k')] = door ? 0.05 : wall ? 0.057 : 0.075;
    params[i * P4 + P('doorm')] = door ? 1 : 0;
    const onA = Math.abs(d) <= th, onB = segD(px, py) <= tw;
    params[i * P4 + P('track')] = onA && onB ? 3 : onA ? 1 : onB ? 2 : 0;
    if (onA && onB) crossings++;
    if (Math.hypot(px - sens[0], py - sens[1]) <= 5) params[i * P4 + P('det')] = 0.02;
    if (Math.hypot(px - ex[0], py - ex[1] - 4) <= 5) params[i * P4 + P('det')] = cfg.exDet ?? 0.02;
    if (Math.hypot(px - gIn[0], py - gIn[1]) <= 4) params[i * P4 + P('gsrc')] = 0.3;
    if (Math.hypot(px - src[0], py - src[1]) <= 4) params[i * P4 + P('gsrc')] = 0.3;
    state[i * S4 + ia] = wall || door ? 0.4 : 1;
    state[i * S4 + ib] = wall || door ? 0.3 : 0;
    // the kick: a B pulse at the exit sensor's end of the return track
    // (ignite: the kick near the source instead, on the top of the return track heading left, recovering behind it so
    // it only goes one way: the first burst comes soon, and after that the exit sensor keeps it going)
    if (cfg.ignite) {
      if (onB && !onA && py < 162 && px >= 120 && px < 132) state[i * S4 + ie2] = 1;
      if (onB && !onA && py < 162 && px >= 132 && px < 152) state[i * S4 + ir2] = 0.25;
    } else if (!cfg.noKick && onB && !onA && Math.abs(px - ex[0]) <= tw && py >= ex[1] - tw && py < ex[1] + 10) state[i * S4 + ie2] = 1;
  }
  if (!cfg.builtin) l.sim.writeRegion(0, 0, N, N, params, state);
  log(`exit sensor (${ex}), return to the source (${src}); ${crossings} crossing cells`);
  const disc = (s: Float32Array, [ox, oy]: number[], r: number, ri: number) => {
    let n = 0, sum = 0;
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) { n++; sum += s[((oy + y) * N + ox + x) * S4 + ri]; }
    return sum / n;
  };
  const watch: [string, number[], number, number, boolean][] = [['source', src, 3, ie2, false], ['gate', gIn, 3, ie, false], ['door 2', d2, jr, ib, true], ['exit', [ex[0], ex[1] + 4], 3, ie2, false], ['B on its way back', cfg.clear === true ? wallPt(120, -4).map(Math.round) : cfg.clear === 'meander' ? [352, 190] : [300, 190], 3, ie2, false]];
  const on = watch.map(() => false), fires: number[][] = watch.map(() => []);
  const steps = cfg.steps ?? 14000, every = cfg.every ?? 50;
  let bad = 0, uMax = 0;
  const cav: string[] = [];
  const it = P('track'), idet = P('det'), igs = P('gsrc');
  const mix = [
    { ri: it, lo: 0, hi: 12, color: [255, 255, 255] as [number, number, number], param: true },
    { ri: ib, lo: 0, hi: 0.3, color: [170, 170, 160] as [number, number, number] },
    { ri: iu, lo: 0, hi: 0.4, abs: true, color: [50, 120, 255] as [number, number, number] },
    { ri: ir, lo: 0, hi: 0.35, color: [110, 35, 25] as [number, number, number] }, { ri: ir2, lo: 0, hi: 0.35, color: [25, 90, 35] as [number, number, number] },
    { ri: ie, lo: 0, hi: 1, color: [255, 80, 40] as [number, number, number] }, { ri: ie2, lo: 0, hi: 1, color: [80, 255, 90] as [number, number, number] },
    ...(cfg.clear || cfg.builtin ? [{ ri: rg.indexOf('h'), lo: 0, hi: 1, color: [0, 160, 150] as [number, number, number] }] : []),
    { ri: idet, lo: 0, hi: 0.02, color: [255, 0, 255] as [number, number, number], param: true }, { ri: igs, lo: 0, hi: 0.3, color: [255, 230, 0] as [number, number, number], param: true },
  ];
  for (let n = every; n <= steps; n += every) {
    await l.run(every);
    const { state: st } = await l.read();
    if (!Number.isFinite(st[(256 * N + 256) * S4 + iu])) bad++;
    if (cfg.clear === true && n % 500 === 0) { let m = 0, c = 0; for (let k = 0; k <= 40; k++) { const [x, y] = wallPt(50 + (130 * k) / 40, -4).map(Math.round); const v = st[(y * N + x) * S4 + rg.indexOf('h')]; m = Math.max(m, v); if (v > 0.25) c++; } log(`  ${n}: h along the wall max ${m.toFixed(2)}, ${c}/41 points over 0.25`); }
    if (n % 250 === 0) { let e = 0; for (let y = 190; y < 324; y += 2) for (let x = 100; x < 412; x += 2) if (sdf(x, y) < -hw - 2) e += st[(y * N + x) * S4 + iv] ** 2; cav.push(`${n}:${e.toExponential(0)}`); }
    uMax = Math.max(uMax, Math.abs(st[((ex[1] + 4) * N + ex[0]) * S4 + iu]));
    watch.forEach(([, p, r, ri, low], j) => { const v = low ? disc(st, p, r, ri) < 0.12 : disc(st, p, r, ri) > 0.3; if (v && !on[j]) fires[j].push(n); on[j] = v; });
    if (cfg.video && n % cfg.video === 0)
      await saveFrame(`video/f${String(n / cfg.video).padStart(5, '0')}.png`, l, { ri: ib, lo: 0, hi: 1, scale: 1, mix,
        caption: `step ${n}  red: pulse A  green: pulse B  blue: waves  magenta: sensors  yellow: sources${cfg.clear ? '  teal: absorbing' : ''}` });
  }
  watch.forEach(([name], j) => log(`${name}: ${fires[j].join(' ') || '-'}`));
  log(`cavity: ${cav.join(' ')}`);
  // (how long after each burst's peak until the cavity's below 1e-3 of it, and the peaks)
  const ce = cav.map((c) => c.split(':').map(Number));
  const clr: string[] = [];
  for (let k = 1; k + 1 < ce.length; k++) if (ce[k][1] > 100 && ce[k][1] >= ce[k - 1][1] && ce[k][1] >= ce[k + 1][1]) {
    const j = ce.findIndex(([, e], m) => m > k && e < ce[k][1] * 1e-3);
    clr.push(`peak ${ce[k][1].toExponential(0)} at ${ce[k][0]}, below 1e-3 of it ${j >= 0 ? ce[j][0] - ce[k][0] : '-'} later`);
  }
  log(`clearing: ${clr.join('; ')}`);
  log(`SUMMARY${bad ? ' NaN!' : ''} source fired ${fires[0].length}x; largest |u| at the exit sensor ${uMax.toExponential(2)}`);
  await saveFrame('u-loop.png', l, { ri: ib, lo: 0, hi: 1, scale: 1, mix, caption: `step ${steps}` });
}
