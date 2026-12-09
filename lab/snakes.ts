// Snakes, two layers (Dan, 2026-12-06, for a demo: a pile of writhing snakes): two Gray-Scott worm fields that
// don't see each other, and a composite reagent img made each step: the top layer wins where it has a worm, each
// worm shaded as a tube (its b as a height, lit from the top left), and the top layer's blurred mask darkening the
// layer below, so worms seem to slide under it.
//   node lab/run.mjs snakes '{"sweep":true}'               stills over F, k
//   node lab/run.mjs snakes '{"F":0.05,"k":0.065,"frames":240}'   a video's frames (comp/ and layers/)
import type { RuleDef } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

// each layer carried by its own swirl: a few waves of a stream function (whole wave numbers on X, Y, still ramps 0 to 1
// across the field, so it wraps), drifting at their own slow paces, so the flow is divergence-free and never repeats
// (eight per layer, wave numbers 1-2.3 in every direction (Dan: broader, gentler swirls), paces ±0.5-1.5, from a fixed deal per layer)
const deal = (seed: number) => {
  let x = seed;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out: [number, number, number, number][] = [];
  while (out.length < 8) {
    const m = Math.round(rnd() * 6 - 3), k = Math.round(rnd() * 6 - 3), h = Math.hypot(m, k);
    if (h >= 1 && h <= 2.3) out.push([m, k, (rnd() < 0.5 ? -1 : 1) * (0.5 + rnd()), rnd() * 6.2832]);
  }
  return out;
};
const MODES: Record<string, [number, number, number, number][]> = { '1': deal(7), '2': deal(19), lift: deal(31), A: deal(43), B: deal(55) };
// curl noise: a stream function (the waves, each over its wave number squared, so the broadest move the most) held in P1, P2 scaled
// down near the other layer's worms (its blurred mask for a distance, as Bridson's curl noise does around obstacles),
// the velocity its curl: divergence-free, running along those worms rather than across them
const PSI = (n: string) => `float psi${n} = swirl*0.35*cells*0.1592*(${MODES[n].map(([m, k, w, ph]) =>
  `cos(6.2832*(${m}.0*X + ${k}.0*Y) + swirl_pace*${w.toFixed(4)}*time + ${ph.toFixed(4)})*${(1.5 / (m * m + k * k)).toFixed(4)}`).join(' + ')});`;
// moving between layers: a slowly drifting field lift (more broad waves) sends worms up where it's over 0 and down where
// it's under, each only into room (the other layer's blurred mask), b alone carried across (each layer's a refills
// by itself); a worm crossing lift's 0 line lies in both, diving under or rising over what's there
const HOP = `float lift = ${MODES.lift.map(([m, k, w, ph]) => `cos(6.2832*(${m}.0*X + ${k}.0*Y) + swirl_pace*${w.toFixed(4)}*time + ${ph.toFixed(4)})`).join(' + ')};
float hopT = hop*(max(lift - lift_bias, 0.0)*b1*(1.0 - ao2) - max(lift_bias - lift, 0.0)*b2*(1.0 - ao1))
  - fall*b2*(1.0 - ao1);
float climbT = smoothstep(1000.0, 4000.0, time)*(climb*crowd1 + tip_climb*up)*b1*(1.0 - ao2);`;
// (what climbs arrives boosted (Dan): Gray-Scott only takes hold above a threshold (b ~0.12 with a full), which a
// gradual transfer never reaches, the layer below regrowing what it loses)
// (and as a pile does (Dan: growth from one layer): a worm crowded in the bottom layer climbs over rather than being
// cut (crowd1 its share still cut), and the top layer falls back wherever there's room below)
const FLOW = (n: string) => `float vx${n} = 0.5*(north_P${n} - south_P${n}); float vy${n} = -0.5*(east_P${n} - west_P${n});`;
// overcrowding (Dan): a ring of 16 samples a worm's width out: a body crosses it twice (at a corner too, if it's wider
// than the ring), an end once, a junction three or more times; two worms merged side by side cover most of it. Only
// junctions and merges are made to decay faster (k raised), so they break apart, and bends are left alone
const CROWD = (n: string) => {
  const s16 = Array.from({ length: 16 }, (_, i) => `float r${n}_${i} = smoothstep(ring_lo, ring_hi, sample_b${n}(ring_r*${Math.cos((i * Math.PI) / 8).toFixed(4)}, ring_r*${Math.sin((i * Math.PI) / 8).toFixed(4)}));`).join('\n');
  const arcs = Array.from({ length: 16 }, (_, i) => `abs(r${n}_${i} - r${n}_${(i + 1) % 16})`).join(' + ');
  const cov = Array.from({ length: 16 }, (_, i) => `r${n}_${i}`).join(' + ');
  return `${s16}\nfloat arcs${n} = 0.5*(${arcs}); float cov${n} = (${cov})/16.0;
float tip${n} = smoothstep(ring_lo, ring_hi, b${n})*(1.0 - smoothstep(0.8, 1.5, arcs${n}));
float crowd${n} = smoothstep(m_lo, m_hi, b${n})*clamp(smoothstep(2.5, 3.0, arcs${n}) + smoothstep(cov_lo, cov_lo + 0.2, cov${n}), 0.0, 1.0);`;
};
// a tip about to meet another worm (Dan: the one approaching goes over): a tip on the small ring (one crossing) that
// sees more than its own body on a wider ring ahead; its cap is lifted into the top layer, where it grows on over
const AHEAD = (() => {
  const s16 = Array.from({ length: 16 }, (_, i) => `float q_${i} = smoothstep(ring_lo, ring_hi, sample_b1(ring2_r*${Math.cos((i * Math.PI) / 8).toFixed(4)}, ring2_r*${Math.sin((i * Math.PI) / 8).toFixed(4)}));`).join('\n');
  const arcs = Array.from({ length: 16 }, (_, i) => `abs(q_${i} - q_${(i + 1) % 16})`).join(' + ');
  return `${s16}\nfloat arcsW = 0.5*(${arcs});\nfloat meet = tip1*smoothstep(1.4, 2.0, arcsW);`;
})();
// stacked (Dan and Claude both): where the top layer's worm crosses its ring, is the bottom layer's worm there too? A
// worm lying across another crosses over gaps; one lying along it lands on worm all round, and decays (the middle
// counted too, so a bead sitting on a worm is stacked)
const STACK = `float c12 = smoothstep(ring_lo, ring_hi, b1)*smoothstep(ring_lo, ring_hi, b2);
float stackf = (2.0*c12 + ${Array.from({ length: 16 }, (_, i) => `r2_${i}*r1_${i}`).join(' + ')})/(${Array.from({ length: 16 }, (_, i) => `r2_${i}`).join(' + ')} + 2.0*smoothstep(ring_lo, ring_hi, b2) + 0.001);
float stack2 = smoothstep(m_lo, m_hi, b2)*smoothstep(stack_lo, stack_lo + 0.3, stackf);`;
const CK: Record<string, string> = { '1': 'crowd_k*crowd1_cut', '2': 'crowd_k' };
const GS = (n: string) => `delta_a${n} = D_a*laplacian_a${n} - a${n}*b${n}*b${n} + F${n}*(1.0 - a${n}) + (advect_a${n}(vx${n}, vy${n}) - a${n})/timestep;
delta_b${n} = D_b*laplacian_b${n} + a${n}*b${n}*b${n} - (F${n} + k${n} + smoothstep(1000.0, 4000.0, time)*(${CK[n]}*crowd${n} - tip_k*tip${n}${n === '2' ? ' + stack_k*stack2' : ''}))*b${n} + (advect_b${n}(vx${n}, vy${n}) - b${n})/timestep;`;
// a layer's worms as tubes: m its mask, its b's slope a surface normal, lit (diffuse plus a highlight)
const TUBE = (n: string) => `float m${n} = smoothstep(m_lo, m_hi, b${n});
float gx${n} = (east_b${n} - west_b${n})*slope; float gy${n} = (south_b${n} - north_b${n})*slope;
float in${n} = 1.0/sqrt(gx${n}*gx${n} + gy${n}*gy${n} + 1.0);
float dif${n} = max(0.0, (gx${n}*0.5 + gy${n}*0.5 + 0.7071)*in${n});
float spe${n} = pow(max(0.0, (gx${n}*0.27 + gy${n}*0.27 + 0.924)*in${n}), 24.0);
float sh${n} = 0.08 + 0.8*dif${n} + 0.5*spe${n};`;
// a layer's mask blurred (two rings of samples, shifted away from the light): its shadow on what's below
const BLUR = (n: string) => {
  const ring = (r: number) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
    const a = (i * Math.PI) / 4;
    return `smoothstep(m_lo, m_hi, sample_b${n}(${(r * Math.cos(a)).toFixed(2)} - shift, ${(r * Math.sin(a)).toFixed(2)} + shift))`;
  }).join(' + ');
  return `float ao${n} = clamp(0.4*m${n} + (0.6/16.0)*(${ring(3)} + ${ring(6)}), 0.0, 1.0);`;
};

export const SNAKES_2: RuleDef = {
  name: 'Snakes (two layers)',
  description: 'Two Gray-Scott worm fields stacked, composited as shaded tubes, the top one shadowing the one below.',
  reagents: ['a1', 'b1', 'a2', 'b2', 'img', 'X', 'Y', 'P1', 'P2', 'arcs', 'cov', 'up'],
  params: [
    { name: 'timestep', value: 1, min: 0, max: 1.5 },
    { name: 'D_a', value: 0.3, min: 0, max: 0.37 },
    { name: 'D_b', value: 0.15, min: 0, max: 0.37 },
    { name: 'F1', value: 0.058, min: 0, max: 0.1 },
    { name: 'k1', value: 0.063, min: 0.03, max: 0.075 },
    { name: 'F2', value: 0.058, min: 0, max: 0.1 },
    { name: 'k2', value: 0.063, min: 0.03, max: 0.075 },
    { name: 'm_lo', value: 0.08, min: 0, max: 0.4 },
    { name: 'm_hi', value: 0.2, min: 0, max: 0.4 },
    { name: 'slope', value: 8, min: 0, max: 30 },
    { name: 'shift', value: 1.5, min: -4, max: 4 },
    { name: 'shadow', value: 0.85, min: 0, max: 1 },
    { name: 'swirl', value: 0.02, min: 0, max: 0.3 },
    { name: 'swirl_pace', value: 0.001, min: 0, max: 0.01 },
    { name: 'avoid', value: 0, min: 0, max: 1 },
    { name: 'crowd_k', value: 0.01, min: 0, max: 0.05 },
    { name: 'tip_k', value: 0, min: 0, max: 0.02 },
    { name: 'ring_r', value: 6, min: 1, max: 12 },
    { name: 'ring_lo', value: 0.2, min: 0, max: 0.5 },
    { name: 'ring_hi', value: 0.3, min: 0, max: 0.5 },
    { name: 'cov_lo', value: 0.55, min: 0, max: 1 },
    { name: 'hop', value: 0, min: 0, max: 0.05 },
    { name: 'climb', value: 0, min: 0, max: 1 },
    { name: 'tip_climb', value: 0, min: 0, max: 1 },
    { name: 'up_set', value: 0.5, min: 0, max: 1 },
    { name: 'up_decay', value: 0.01, min: 0, max: 0.1 },
    { name: 'D_up', value: 0.2, min: 0, max: 0.25 },
    { name: 'stack_k', value: 0, min: 0, max: 0.1 },
    { name: 'stack_lo', value: 0.4, min: 0, max: 1 },
    { name: 'sink', value: 0, min: 0, max: 0.2 },
    { name: 'boost', value: 1, min: 1, max: 10 },
    { name: 'ring2_r', value: 11, min: 2, max: 24 },
    { name: 'fall', value: 0, min: 0, max: 0.02 },
    { name: 'crowd1_cut', value: 1, min: 0, max: 1 },
    { name: 'lift_bias', value: 0, min: -3, max: 3 },
    { name: 'dbg', value: 0, min: 0, max: 1 },
    { name: 'cells', value: 192, min: 16, max: 2048 },
  ],
  paintable: [],
  formula: [FLOW('1'), FLOW('2'), CROWD('1'), CROWD('2'), STACK, GS('1'), GS('2'), TUBE('1'), TUBE('2'), BLUR('1'), BLUR('2'), AHEAD, HOP, 
    '// (stacked top-layer worm pushed back down into the bottom one rather than decaying, so nothing is left to bead (Dan),',
    '// though not a cap still climbing)',
    'float sinkT = sink*stack2*(1.0 - up)*b2;',
    'delta_b1 = delta_b1 - hopT - climbT + sinkT;', 'delta_b2 = delta_b2 + hopT + boost*climbT - sinkT;',
    '// (the climbing flag: set where a tip meets a worm, spread over its cap and lingering, so the whole cap goes up)',
    'delta_up = up_set*meet*(1.0 - up) - up_decay*up + D_up*laplacian_up;',
    'float ground = 0.05*(1.0 - shadow*ao1)*(1.0 - shadow*ao2);',
    'float lower = mix(ground, sh1*(1.0 - shadow*ao2), m1);',
    'delta_img = (mix(lower, sh2, m2) - img)/timestep;',
    PSI('1'), PSI('2'),
    'delta_P1 = (psi1*(1.0 - avoid*ao2) - P1)/timestep;',
    'delta_P2 = (psi2*(1.0 - avoid*ao1) - P2)/timestep;',
    '// (layer 1\'s ring counts, to look at)', 'delta_arcs = (mix(arcs1, arcsW, dbg) - arcs)/timestep;', 'delta_cov = (mix(cov1, tip1, dbg) - cov)/timestep;'].join('\n'),
  rest: [1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  seed: [0.5, 0.25, 0.5, 0.25, 0, 0, 0, 0, 0, 0, 0, 0],
  seedNoise: [0, 0.25, 0, 0.25, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: [
    { chem: 'X', op: 'overwrite', fill: { type: 'ramp', from: 0, to: 1, axis: 'x' }, shape: { type: 'everywhere' } },
    { chem: 'Y', op: 'overwrite', fill: { type: 'ramp', from: 0, to: 1, axis: 'y' }, shape: { type: 'everywhere' } },
    { chem: 'a1', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 24, minSize: 3, maxSize: 8, seed: 1 } },
    { chem: 'b1', op: 'overwrite', fill: { type: 'white_noise', low: 0.25, high: 0.35 }, shape: { type: 'spots', count: 24, minSize: 3, maxSize: 8, seed: 1 } },
    { chem: 'a2', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: { type: 'spots', count: 24, minSize: 3, maxSize: 8, seed: 2 } },
    { chem: 'b2', op: 'overwrite', fill: { type: 'white_noise', low: 0.25, high: 0.35 }, shape: { type: 'spots', count: 24, minSize: 3, maxSize: 8, seed: 2 } },
  ],
  view: { reagent: 'img', low: 0, high: 1, palette: 2, stepsPerFrame: 20 },
};

// top-down (Dan: sinking's easier than rising): everything grows in the top layer. A top tip about to meet another
// worm dives under it (a lingering flag dn over its cap, the cap moved down, boosted to take hold), and a bottom tip
// clear of the top layer's shadow comes back up (flag up); a top worm lying along a bottom one sinks into it. Worms
// joining across layers: a depth field lvl, held at 1 on the top layer and 0 below but left free where a cap is
// changing layer, so it ramps along the worm there; lower worms are dimmed by it (and their shadow eased there), so a
// worm seems to slope down into the one below rather than stop
const AHEAD_ON = (n: string) => {
  const s16 = Array.from({ length: 16 }, (_, i) => `float q${n}_${i} = smoothstep(ring_lo, ring_hi, sample_b${n}(ring2_r*${Math.cos((i * Math.PI) / 8).toFixed(4)}, ring2_r*${Math.sin((i * Math.PI) / 8).toFixed(4)}));`).join('\n');
  const arcs = Array.from({ length: 16 }, (_, i) => `abs(q${n}_${i} - q${n}_${(i + 1) % 16})`).join(' + ');
  return `${s16}\nfloat arcsW${n} = 0.5*(${arcs});\nfloat meet${n} = end${n}*smoothstep(1.4, 2.0, arcsW${n});`;
};
// (and the other way: a bottom worm lying along a top one, hidden and only a copy of it, decays fast; one crossing under
// meets the top worm only in the middle, its ring crossings out in the open)
const STACK1 = `float stackf1 = (2.0*c12 + ${Array.from({ length: 16 }, (_, i) => `r1_${i}*r2_${i}`).join(' + ')})/(${Array.from({ length: 16 }, (_, i) => `r1_${i}`).join(' + ')} + 2.0*smoothstep(ring_lo, ring_hi, b1) + 0.001);
float stack1 = smoothstep(m_lo, m_hi, b1)*smoothstep(stack_lo, stack_lo + 0.3, stackf1);`;
const P2 = SNAKES_2.params.filter((p) => !['hop', 'climb', 'tip_climb', 'fall', 'lift_bias', 'dbg', 'cells', 'boost', 'sink'].includes(p.name));
export const SNAKES_3: RuleDef = {
  ...SNAKES_2,
  name: 'Snakes (two layers, top-down)',
  description: 'Gray-Scott worms grown on top, diving under the worms they meet and resurfacing past them, composited as shaded tubes.',
  reagents: ['a1', 'b1', 'a2', 'b2', 'img', 'X', 'Y', 'P1', 'P2', 'dn', 'up', 'lvl'],
  params: [...P2,
    { name: 'dive', value: 0.2, min: 0, max: 1 },
    { name: 'crowd_dive', value: 0, min: 0, max: 1 },
    { name: 'rise', value: 0.2, min: 0, max: 1 },
    { name: 'clear', value: 0.1, min: 0, max: 1 },
    { name: 'dn_decay', value: 0.003, min: 0, max: 0.1 },
    { name: 'boost', value: 4, min: 1, max: 10 },
    { name: 'sink', value: 0.02, min: 0, max: 0.2 },
    { name: 'stack1_k', value: 0.05, min: 0, max: 0.2 },
    { name: 'D_lvl', value: 0.2, min: 0, max: 0.25 },
    { name: 'lvl_rate', value: 0.05, min: 0, max: 1 },
    { name: 'deep', value: 0.55, min: 0, max: 1 },
    { name: 'cells', value: 192, min: 16, max: 2048 },
  ],
  formula: [FLOW('1'), FLOW('2'), CROWD('1'), CROWD('2'), STACK, GS('1'), GS('2'), TUBE('1'), TUBE('2'), BLUR('1'), BLUR('2'), '// (a worm\'s end only, crossing its ring once: a spot, crossing it nowhere, neither dives nor comes up)',
    'float end1 = tip1*smoothstep(0.4, 0.8, arcs1); float end2 = tip2*smoothstep(0.4, 0.8, arcs2);',
    AHEAD_ON('2'), STACK1,
    'delta_b1 = delta_b1 - stack1_k*stack1*(1.0 - dn)*b1;',
    'float rmp = smoothstep(1000.0, 4000.0, time);',
    'float emerge = end1*(1.0 - smoothstep(0.5*clear, clear, ao2))*(1.0 - smoothstep(0.1, 0.3, dn));',
    'float diveT = rmp*(dive*dn + crowd_dive*crowd2)*b2*(1.0 - ao1);',
    'float riseT = rmp*rise*up*b1*(1.0 - ao2);',
    'float sinkT = sink*stack2*(1.0 - dn)*b2;',
    'delta_b2 = delta_b2 - diveT + boost*riseT - sinkT;',
    'delta_b1 = delta_b1 + boost*diveT - riseT + sinkT;',
    'delta_dn = up_set*meet2*(1.0 - dn) - dn_decay*dn + D_up*laplacian_dn;',
    'delta_up = up_set*emerge*(1.0 - up) - up_decay*up + D_up*laplacian_up;',
    '// (depth: pinned to which layer shows, except over a cap changing layer, where it ramps)',
    'float chg = clamp(2.0*(dn + up), 0.0, 1.0);',
    'delta_lvl = D_lvl*laplacian_lvl + lvl_rate*(1.0 - chg)*(m2 - lvl);',
    'float dim = mix(deep, 1.0, clamp(lvl, 0.0, 1.0));',
    'float ground = 0.05*(1.0 - shadow*ao1)*(1.0 - shadow*ao2);',
    'float lower = mix(ground, sh1*(1.0 - shadow*ao2*(1.0 - chg))*dim, m1);',
    'delta_img = (mix(lower, sh2*dim, m2) - img)/timestep;',
    PSI('1'), PSI('2'),
    'delta_P1 = (psi1*(1.0 - avoid*ao2) - P1)/timestep;',
    'delta_P2 = (psi2*(1.0 - avoid*ao1) - P2)/timestep;'].join('\n'),
  rest: [1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  initial: SNAKES_2.initial.filter((o) => !o.chem.endsWith('1')),
};

// passing under (Dan): T8's settings, and a dive that goes somewhere. The cap's boosted arrival lands ahead of the end
// (lead cells on, away from its own body, the body's side found from the ring's samples), so it carries on under the
// worm it met; and a bottom end only comes up once it's been under a top worm (a lingering flag under, set where the
// bottom worm lies beneath the top one away from a dive, spread along it), not merely in the open
const CEN2 = `float cx2 = ${Array.from({ length: 16 }, (_, i) => `r2_${i}*${Math.cos((i * Math.PI) / 8).toFixed(4)}`).join(' + ')};
float cy2 = ${Array.from({ length: 16 }, (_, i) => `r2_${i}*${Math.sin((i * Math.PI) / 8).toFixed(4)}`).join(' + ')};
float cl2 = sqrt(cx2*cx2 + cy2*cy2) + 0.001;`;
const T8: Record<string, number> = { sink: 0, stack1_k: 0.15, dn_decay: 0.01, boost: 2, D_up: 0.1 };
const swap = (f: string, a: string, b: string) => { if (!f.includes(a)) throw new Error(`SNAKES_4: no ${a}`); return f.replace(a, b); };
let f4 = SNAKES_3.formula;
f4 = swap(f4, "float diveT = ", `${CEN2}
float aheadB = sample_b2(lead*cx2/cl2, lead*cy2/cl2)*sample_dn(lead*cx2/cl2, lead*cy2/cl2);
float diveIn = rmp*dive*aheadB*(1.0 - ao1)*smoothstep(0.5, 2.0, cl2);
float diveT = `);
f4 = swap(f4, "delta_b1 = delta_b1 + boost*diveT - riseT + sinkT;", "delta_b1 = delta_b1 + boost*mix(diveT, diveIn, ahead) - riseT + sinkT;");
f4 = swap(f4, "float emerge = end1*", "float emerge = smoothstep(0.2, 0.4, under)*end1*");
f4 = swap(f4, "delta_up = ", "delta_under = under_set*m1*m2*(1.0 - clamp(2.0*(dn + up), 0.0, 1.0))*(1.0 - under) - under_decay*under + D_under*laplacian_under;\ndelta_up = ");
export const SNAKES_4: RuleDef = {
  ...SNAKES_3,
  name: 'Snakes (two layers, passing under)',
  description: 'Gray-Scott worms grown on top, diving on under the worms they meet and coming up past them, composited as shaded tubes.',
  reagents: [...SNAKES_3.reagents, 'under'],
  params: [...SNAKES_3.params.map((p) => (p.name in T8 ? { ...p, value: T8[p.name] } : p)),
    { name: 'lead', value: 4, min: 0, max: 12 },
    { name: 'ahead', value: 1, min: 0, max: 1 },
    { name: 'under_set', value: 0.2, min: 0, max: 1 },
    { name: 'under_decay', value: 0.002, min: 0, max: 0.05 },
    { name: 'D_under', value: 0.2, min: 0, max: 0.25 },
  ],
  formula: f4,
  rest: [...SNAKES_3.rest, 0],
};

// a slab (Dan: could the worms' neighbourhood cross layers?): one Gray-Scott field in a thin 3D slab, NZ slices each
// diffusing into the ones above and below too (as if dz cells apart: D/dz² between slices, closed top and bottom), so a
// worm is a tube in 3D and two can only cross by one going over the other. Each slice carried by its own mix of two
// curl flows (shearing with depth); the view composited top-down, each slice's worm lit as a tube, deeper ones dimmer
// and shadowed by those above
// (built for any number of slices: 6, and 10 for a slab deep enough to stack two worms with room between)
const slab = (NZ: number): RuleDef => {
  const ZS = Array.from({ length: NZ }, (_, i) => String(i + 1));
  const GSZ = (n: string) => {
    // (past the top and bottom: closed (the slice itself, a mirror), or open (bare substrate, a 1 and b 0) as ends goes to 1)
    const i = +n, t = ((i - 1) / (NZ - 1)).toFixed(4);
    const nb = (r: string, j: number, bare: string) => j >= 1 && j <= NZ ? `${r}${j}` : `mix(${r}${n}, ${bare}, ends)`;
    // (pushed off the other slices' worms (push): down the slope of how many others have a worm here, so worms slide
    // apart rather than dying back as raising k on them does)
    const ow = (dx: number, dy: number) => `smoothstep(m_lo, m_hi, sample_b${n}(${dx}.0, ${dy}.0))`;
    return `float pox${n} = 0.25*(sample_ms(2.0, 0.0) - sample_ms(-2.0, 0.0) - ${ow(2, 0)} + ${ow(-2, 0)}); float poy${n} = 0.25*(sample_ms(0.0, 2.0) - sample_ms(0.0, -2.0) - ${ow(0, 2)} + ${ow(0, -2)});
  float vx${n} = mix(vxA, vxB, ${t}) + shx*(${t} - 0.5) - push*pox${n}; float vy${n} = mix(vyA, vyB, ${t}) + shy*(${t} - 0.5) - push*poy${n};
  delta_a${n} = D_a*(laplacian_a${n} + zc*zca*(${nb('a', i + 1, '1.0')} + ${nb('a', i - 1, '1.0')} - 2.0*a${n})) - a${n}*b${n}*b${n} + F*(1.0 - a${n}) + (advect_a${n}(vx${n}, vy${n}) - a${n})/timestep;
  delta_b${n} = D_b*(laplacian_b${n} + zc*(${nb('b', i + 1, '0.0')} + ${nb('b', i - 1, '0.0')} - 2.0*b${n})) + a${n}*b${n}*b${n} - (F + k + (kgrad + tilt*tiltf)*(${t} - 0.5) + smoothstep(1000.0, 4000.0, time)*surf_k*(1.0 - max(exp(-(${i}.0 - hs1)*(${i}.0 - hs1)/(surf_w*surf_w)), exp(-(${i}.0 - hs2)*(${i}.0 - hs2)/(surf_w*surf_w)))) + smoothstep(1000.0, 4000.0, time)*(crowd_k*crowd${n} + align_k*smoothstep(0.25, 0.55, al${n})*smoothstep(m_lo, m_hi, b${n}) + zcrowd_k*${i - 2 >= 1 && i + 2 <= NZ ? `smoothstep(m_lo, m_hi, b${i - 2})*smoothstep(m_lo, m_hi, b${i + 2})` : '0.0'} + avoid_k*smoothstep(m_lo, m_hi, b${n})*(msum - smoothstep(m_lo, m_hi, b${n})) + dens_k*dens*mix(smoothstep(m_lo, m_hi, b${n}), tip${n}, dens_tip)))*b${n} + (advect_b${n}(vx${n}, vy${n}) - b${n})/timestep;`;
  };
  // meeting over or under (Dan): a worm's end that's about to run into another worm (seen on the wide ring, in its own
  // slice) sets a lingering flag zf over its cap, and the flagged column drifts in z (b and a carried a slice at a time,
  // upwind), away from the slab's middle (zaway 1: a cap sitting high goes higher; -1, towards it, only gathers worms
  // there and they part in-plane), a slow noise settling the middle, so the end goes over or under the worm it met
  const ZMOVE = (() => {
    const L: string[] = [];
    for (const n of ZS) L.push(`float end${n} = tip${n}*smoothstep(0.4, 0.8, arcs${n});`, AHEAD_ON(n));
    L.push(`float meetz = ${ZS.map((n) => `meet${n}`).reduce((a, b) => `max(${a}, ${b})`)};`);
    L.push(`float bsum = ${ZS.map((n) => `b${n}`).join(' + ')} + 0.0001;`, `float zmean = (${ZS.map((n) => `${n}.0*b${n}`).join(' + ')})/bsum;`);
    L.push(`float zlift = ${MODES.lift.map(([m, k, w, ph]) => `cos(6.2832*(${m}.0*X + ${k}.0*Y) + swirl_pace*${w.toFixed(4)}*time + ${ph.toFixed(4)})`).join(' + ')};`);
    L.push(`float zw = zpush*zf*clamp(2.0*zaway*(zmean - ${((NZ + 1) / 2).toFixed(1)}) + 0.3*zlift, -1.0, 1.0);`, 'float zu = max(zw, 0.0); float zd = max(-zw, 0.0);');
    for (const n of ZS) {
      const i = +n, lo = i > 1 ? String(i - 1) : n, hi = i < NZ ? String(i + 1) : n;
      for (const r of ['a', 'b']) L.push(`delta_${r}${n} = delta_${r}${n} + zu*(${r}${lo} - ${r}${n}) + zd*(${r}${hi} - ${r}${n});`);
    }
    L.push('delta_zf = zset*smoothstep(1000.0, 4000.0, time)*meetz*(1.0 - zf) - zdecay*zf + D_zf*laplacian_zf;');
    return L.join('\n');
  })();
  const COMPZ = (() => {
    // (cold the brightness each slice adds times its height, 0 at the bottom to 1 on top, so the colour can go from warm
    // deep down to cool on top)
    const lines = ['float col = 0.0; float cold = 0.0; float tr = 1.0; float above = 0.0;'];
    for (let i = NZ; i >= 1; i--) {
      const t = ((i - 1) / (NZ - 1)).toFixed(4);
      lines.push(`float c${i} = tr*m${i}*sh${i}*mix(deep, 1.0, ${t})*(1.0 - shadow*clamp(above, 0.0, 1.0)); col += c${i}; cold += c${i}*${t}; tr *= 1.0 - m${i}; above += ao${i}*zshade;`);
    }
    lines.push('col += tr*0.05*(1.0 - shadow*clamp(above, 0.0, 1.0));');
    // (or as a heightfield (hf 1): ht the topmost tube's height (its slice, plus a bulge from its b), lit from ht's
    // slope a step late, and shadowed where ht towards the light stands higher than the sun's line, so a tube lying over
    // another stands up off it and shades it)
    // (smooth depth (Dan): the topmost tube's height its b-weighted mean slice over the slices it fills (from the top
    // down until it ends), so a tube lying across two slices sits between them and one going down a slice slides)
    lines.push('float zs = 0.0; float ws = 0.0; float inrun = 0.0; float past = 0.0; float bmax = 0.0;');
    for (let i = NZ; i >= 1; i--) lines.push(`{ float w = m${i}*(1.0 - past); zs += w*b${i}*${i}.0; ws += w*b${i}; bmax = max(bmax, w*b${i}); inrun = max(inrun, m${i}); past = max(past, inrun*(1.0 - m${i})); }`);
    // (woven (Dan: the layers maxed, each its own worms): with weave over 0 each slice is drawn at its own height plus a
    // slow broad wave of its own, so its worms rise over some layers and sink under others as they go, the highest
    // tube at a pixel the one seen)
    const WV = ZS.map((n) => `float wv${n} = ${n}.0 + weave*clamp((${deal(100 + +n).map(([m, k, w, ph]) => `cos(6.2832*(${m}.0*X + ${k}.0*Y) + weave_pace*${w.toFixed(4)}*time + ${ph.toFixed(4)})`).join(' + ')})/2.8, -1.0, 1.0);`);
    let hw = `m1*(wv1 + bulge*smoothstep(0.1, 0.45, b1))`;
    for (let i = 2; i <= NZ; i++) hw = `max(${hw}, m${i}*(wv${i} + bulge*smoothstep(0.1, 0.45, b${i})))`;
    lines.push(...WV, `float hnew = mix(inrun*(zs/(ws + 0.0001) + bulge*smoothstep(0.1, 0.45, bmax)), ${hw}, step(0.0001, weave));`, 'delta_ht = (hnew - ht)/timestep;',
      'float hx = (east_ht - west_ht)*hslope; float hy = (south_ht - north_ht)*hslope; float hn = 1.0/sqrt(hx*hx + hy*hy + 1.0);',
      'float hdif = max(0.0, (hx*0.5 + hy*0.5 + 0.7071)*hn); float hspe = pow(max(0.0, (hx*0.27 + hy*0.27 + 0.924)*hn), 24.0);',
      `float occ = max(${[1, 2, 3, 4, 6].map((d) => `smoothstep(0.1, 0.6, sample_ht(-${d}.0, ${d}.0) - ht - ${d}.0*sun)`).reduce((a, b) => `max(${a}, ${b})`)}, 0.0);`,
      `float hcol = mix(0.05*(1.0 - shadow*occ), (0.08 + 0.8*hdif + 0.5*hspe)*(1.0 - shadow*occ)*mix(deep, 1.0, clamp((ht - 1.0)/${NZ - 1}.0, 0.0, 1.0)), clamp(ht, 0.0, 1.0));`,
      'delta_img = (mix(col, hcol, hf) - img)/timestep;',
      'delta_ms = (msum - ms)/timestep;',
      `delta_pm = (${ZS.map((n) => `m${n}`).reduce((a, b) => `max(${a}, ${b})`)} - pm)/timestep;`,
      `delta_imgd = (mix(cold, hcol*clamp((ht - 1.0)/${NZ - 1}.0, 0.0, 1.0), hf) - imgd)/timestep;`);
    return lines.join('\n');
  })();
  return {
    name: 'Snakes (slab)',
    description: 'Gray-Scott worms in a thin 3D slab of slices, tubes crossing over and under, composited top-down as shaded tubes.',
    reagents: [...ZS.map((n) => `a${n}`), ...ZS.map((n) => `b${n}`), 'img', 'X', 'Y', 'PA', 'PB', 'ht', 'zf', 'imgd', 'pm', 'ms'],
    params: [
      { name: 'timestep', value: 1, min: 0, max: 1.5 },
      { name: 'D_a', value: 0.3, min: 0, max: 0.37 },
      { name: 'D_b', value: 0.15, min: 0, max: 0.37 },
      { name: 'F', value: 0.058, min: 0, max: 0.1 },
      { name: 'k', value: 0.063, min: 0.03, max: 0.075 },
      { name: 'zc', value: 0.11, min: 0, max: 1 },
      { name: 'ends', value: 0, min: 0, max: 1 },
      // (a's share of the coupling between slices: under 1, worms stacked in z compete less for it)
      { name: 'zca', value: 1, min: 0, max: 1 },
      // (k rising up through the slab: sparse worms on top, so those below show between them)
      { name: 'kgrad', value: 0, min: -0.01, max: 0.01 },
      { name: 'hf', value: 0, min: 0, max: 1 },
      { name: 'zpush', value: 0, min: 0, max: 0.5 },
    { name: 'zaway', value: 1, min: -1, max: 1 },
      { name: 'zset', value: 1, min: 0, max: 1 },
      { name: 'zdecay', value: 0.01, min: 0, max: 0.1 },
      { name: 'D_zf', value: 0.1, min: 0, max: 0.25 },
      { name: 'ring2_r', value: 11, min: 2, max: 24 },
      { name: 'bulge', value: 1.5, min: 0, max: 4 },
      { name: 'hslope', value: 1.5, min: 0, max: 8 },
      { name: 'sun', value: 0.3, min: 0, max: 2 },
      { name: 'crowd_k', value: 0.01, min: 0, max: 0.05 },
      { name: 'ring_r', value: 6, min: 1, max: 12 },
      { name: 'ring_lo', value: 0.2, min: 0, max: 0.5 },
      { name: 'ring_hi', value: 0.3, min: 0, max: 0.5 },
      { name: 'cov_lo', value: 0.55, min: 0, max: 1 },
      { name: 'm_lo', value: 0.08, min: 0, max: 0.4 },
      { name: 'm_hi', value: 0.2, min: 0, max: 0.4 },
      { name: 'slope', value: 8, min: 0, max: 30 },
      { name: 'shift', value: 1.5, min: -4, max: 4 },
      { name: 'shadow', value: 0.85, min: 0, max: 1 },
      { name: 'zshade', value: 0.5, min: 0, max: 1 },
      { name: 'deep', value: 0.35, min: 0, max: 1 },
      { name: 'swirl', value: 0.02, min: 0, max: 0.3 },
      { name: 'swirl_pace', value: 0.001, min: 0, max: 0.01 },
      // (the slab's top and bottom sliding opposite ways, shear in cells a step, its direction turning at shear_turn)
      { name: 'dens_k', value: 0, min: 0, max: 0.05 },
      { name: 'dens_r', value: 8, min: 2, max: 24 },
      { name: 'dens_lo', value: 0.5, min: 0, max: 1 },
      // (dens_tip 1: only ends and lone spots feel it, so crowded worms draw back from their ends rather than breaking up)
      { name: 'dens_tip', value: 0, min: 0, max: 1 },
      // (overcrowding in z: worm two slices above and below too, a wall standing through the slab rather than a tube)
      { name: 'align_k', value: 0, min: 0, max: 0.05 },
      { name: 'al_near', value: 1, min: 0, max: 1 },
      { name: 'al_far', value: 0, min: 0, max: 1 },
      { name: 'zcrowd_k', value: 0, min: 0, max: 0.05 },
      { name: 'tilt', value: 0, min: 0, max: 0.02 },
      { name: 'tilt_pace', value: 0.0005, min: 0, max: 0.01 },
      { name: 'push', value: 0, min: 0, max: 1 },
      { name: 'avoid_k', value: 0, min: 0, max: 0.05 },
      { name: 'weave', value: 0, min: 0, max: 6 },
      { name: 'weave_pace', value: 0.001, min: 0, max: 0.01 },
      { name: 'surf_k', value: 0, min: 0, max: 0.05 },
      { name: 'surf_amp', value: 0.7, min: 0, max: 1.5 },
      { name: 'surf_w', value: 1.5, min: 0.3, max: 5 },
      { name: 'surf_pace', value: 0.001, min: 0, max: 0.01 },
      { name: 'shear', value: 0, min: 0, max: 0.2 },
      { name: 'shear_turn', value: 0.0005, min: 0, max: 0.01 },
      { name: 'cells', value: 192, min: 16, max: 2048 },
    ],
    paintable: [],
    // (overcrowding in each slice (Dan): a sheet lying in the slab covers a slice's ring all round, a tube cut by it
    // crosses it twice, so sheets (and merges, and junctions) decay and break up into tubes)
    // (thinning out across slices: pm what's covered seen from above, a step late, and dens how much of a disc round
    // here it covers beyond dens_lo, raising k on every tube in it, so the slab as a whole leaves gaps to see down
    // through, while a crossing (two thin strips over the disc) stays under it)
    formula: [FLOW('A'), FLOW('B'), 'float shx = shear*cos(shear_turn*time); float shy = shear*sin(shear_turn*time);',
      `float dens = smoothstep(dens_lo, dens_lo + 0.15, (${[...Array.from({ length: 12 }, (_, i) => [1, i, 12]), ...Array.from({ length: 6 }, (_, i) => [0.5, i, 6])].map(([f, i, c]) => `sample_pm(dens_r*${(f * Math.cos((2 * Math.PI * i) / c)).toFixed(4)}, dens_r*${(f * Math.sin((2 * Math.PI * i) / c)).toFixed(4)})`).join(' + ')} + pm)/19.0);`,
      // (two surfaces for worms to live on (k raised away from both): broad slow waves, heights hs1, hs2 in slices,
      // crossing each other, so a worm following one dives under the other's worms where its surface dips below)
      // (tilting (Dan: worms going smoothly between layers): k's rise up through the slab flipped by a slow broad
      // field tiltf, so worms sink where it's over 0 and rise where it's under, one lying across its 0 line bending)
      `float tiltf = clamp((${MODES.lift.map(([m, k, w, ph]) => `cos(6.2832*(${m}.0*X + ${k}.0*Y) + tilt_pace*${w.toFixed(4)}*time + ${ph.toFixed(4)})`).join(' + ')})/2.8, -1.0, 1.0);`,
      ...['1', '2'].map((j) => `float hs${j} = ${((NZ + 1) / 2).toFixed(1)} + surf_amp*${((NZ - 1) / 2).toFixed(1)}*clamp((${MODES[j].map(([m, k, w, ph]) => `cos(6.2832*(${m}.0*X + ${k}.0*Y) + surf_pace*${w.toFixed(4)}*time + ${ph.toFixed(4)})`).join(' + ')})/2.8, -1.0, 1.0);`),
      // (avoiding each other (Dan): msum how many slices have a worm here, each worm's k raised by the others it lies
      // over or under, so a crossing (a worm's width of overlap) costs little and lying along another a lot)
      `float msum = ${ZS.map((n) => `smoothstep(m_lo, m_hi, b${n})`).join(' + ')};`,
      ...ZS.map(CROWD),
      // (lying along another worm two or three slices away (its ring arcs where this one's are) rather than crossing it
      // (meeting it at the middle only): al the share of this ring the other covers too)
      ...ZS.map((n) => {
        // (al_near weighting the slices two away: 0 for tubes thick enough to fill them themselves, looking 3-4 away)
        const i = +n, J = [i - 4, i - 3, i - 2, i + 2, i + 3, i + 4].filter((j) => j >= 1 && j <= NZ);
        const R16 = Array.from({ length: 16 }, (_, x) => x);
        return J.length ? `float al${n} = (${R16.map((x) => `r${n}_${x}*${J.map((j) => Math.abs(j - i) === 2 ? `al_near*r${j}_${x}` : Math.abs(j - i) === 4 ? `al_far*r${j}_${x}` : `r${j}_${x}`).reduce((a, b) => `max(${a}, ${b})`)}`).join(' + ')})/(${R16.map((x) => `r${n}_${x}`).join(' + ')} + 0.5);` : `float al${n} = 0.0;`;
      }),
      ...ZS.map(GSZ), ZMOVE, ...ZS.map(TUBE), ...ZS.map(BLUR), COMPZ, PSI('A'), PSI('B'),
      'delta_PA = (psiA - PA)/timestep;', 'delta_PB = (psiB - PB)/timestep;'].join('\n'),
    rest: [...ZS.map(() => 1), ...ZS.map(() => 0), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    seed: [...ZS.map(() => 0.5), ...ZS.map(() => 0.25), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    seedNoise: [...ZS.map(() => 0), ...ZS.map(() => 0.25), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    initial: [
      { chem: 'X', op: 'overwrite', fill: { type: 'ramp', from: 0, to: 1, axis: 'x' }, shape: { type: 'everywhere' } },
      { chem: 'Y', op: 'overwrite', fill: { type: 'ramp', from: 0, to: 1, axis: 'y' }, shape: { type: 'everywhere' } },
      // (spots through the slab: each spot three slices deep, from a slice of its own, so they start at different heights)
      ...ZS.flatMap((n, j) => [Math.max(1, j), j + 1, Math.min(NZ - 2, j + 2)].filter((v, x, a) => a.indexOf(v) === x).map((sd) => [
        { chem: `a${n}`, op: 'overwrite' as const, fill: { type: 'constant' as const, value: 0.5 }, shape: { type: 'spots' as const, count: 10, minSize: 4, maxSize: 8, seed: sd } },
        { chem: `b${n}`, op: 'overwrite' as const, fill: { type: 'white_noise' as const, low: 0.25, high: 0.35 }, shape: { type: 'spots' as const, count: 10, minSize: 4, maxSize: 8, seed: sd } },
      ]).flat()),
    ],
    view: { reagent: 'img', low: 0, high: 1, palette: 2 },
  } as RuleDef;
};
export const SNAKES_5 = slab(6);
export const SNAKES_6 = { ...slab(10), name: 'Snakes (deep slab)' };
// (Dan: balance the coupling between slices with diffusion within them: zc 1 puts the slices a cell apart, as the
// stencil has its neighbours, so the slab is isotropic 3D and a worm can bend down as easily as sideways; eleven
// slices, the most the reagents allow, with thin worms to fit)
export const SNAKES_7 = { ...slab(11), name: 'Snakes (fine slab)' };
// (Dan: the layers maxed, a bit smoother and slightly avoiding each other: eleven slices not coupled at all (zc 0),
// each its own Gray-Scott worms, thinned together by the density from above, woven in the render)
const WOVEN: Record<string, number> = { zc: 0, weave: 3, hf: 1, bulge: 1.2, hslope: 1.2, deep: 0.75, shadow: 0.7, sun: 0.6, crowd_k: 0.015, dens_k: 0.03, dens_r: 12, dens_tip: 0.5 };
export const SNAKES_8 = { ...slab(11), name: 'Snakes (woven layers)' };
SNAKES_8.params = SNAKES_8.params.map((p) => (p.name in WOVEN ? { ...p, value: WOVEN[p.name] } : p));

// a depth map of the slab (Dan: can a worm be followed between layers?): each pixel's topmost tube at its b-weighted
// mean slice (as the heightfield has it), on a ramp from red deep down through yellow, green and cyan to blue on top,
// times the lit render's brightness, so a worm diving shows as a gradient along it
const RAMP: [number, number, number][] = [[200, 40, 30], [240, 200, 40], [60, 200, 80], [40, 200, 220], [60, 90, 255]];
async function depthFrame(name: string, lab: Awaited<ReturnType<typeof makeLab>>, ZS: string[], g: Record<string, number>, sc: number, caption: string) {
  const { state } = await lab.read(), N = lab.N, S4 = lab.layout.S * 4, R = lab.layout.reagents, NZ = ZS.length;
  const ib = ZS.map((n) => R.indexOf(`b${n}`)), ii = R.indexOf('img');
  const ss = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const img = new ImageData(N, N);
  for (let p = 0; p < N * N; p++) {
    let zs = 0, ws = 0, inrun = 0, past = 0;
    for (let i = NZ; i >= 1; i--) {
      const b = state[p * S4 + ib[i - 1]], m = ss(g.m_lo, g.m_hi, b), w = m * (1 - past);
      zs += w * b * i; ws += w * b; inrun = Math.max(inrun, m); past = Math.max(past, inrun * (1 - m));
    }
    const zd = g.weave > 0 ? state[p * S4 + R.indexOf('ht')] - 0.6 * g.bulge : zs / (ws + 1e-4);
    const d = Math.max(0, Math.min(1, (zd - 1) / (NZ - 1))) * (RAMP.length - 1), j = Math.min(RAMP.length - 2, Math.floor(d)), f = d - j;
    const lit = Math.max(0, Math.min(1.2, state[p * S4 + ii] * 1.3)) * inrun;
    img.data.set([0, 1, 2].map((c) => 10 + (RAMP[j][c] * (1 - f) + RAMP[j + 1][c] * f) * lit).concat(255), p * 4);
  }
  const c = document.createElement('canvas'), bar = 22;
  c.width = N * sc; c.height = N * sc + bar;
  const x = c.getContext('2d')!, tmp = document.createElement('canvas');
  tmp.width = tmp.height = N;
  tmp.getContext('2d')!.putImageData(img, 0, 0);
  x.fillStyle = '#0d0f14'; x.fillRect(0, 0, c.width, c.height);
  x.imageSmoothingEnabled = true; x.drawImage(tmp, 0, bar, N * sc, N * sc);
  x.font = '13px monospace'; x.fillStyle = '#ffcc66'; x.fillText(caption, 6, 15);
  await window.__save(name, c.toDataURL('image/png'));
}

export default async function (cfg: { v?: number; tint?: number; slice?: number; zstats?: number; same?: boolean; sweep?: boolean; one?: boolean; ringSweep?: boolean; ringStats?: number; stats?: number; out?: string; scale?: number; F?: number; k?: number; F2?: number; k2?: number; N?: number; frames?: number; every?: number; warm?: number; g?: Record<string, number> }) {
  const N = cfg.N ?? 256;
  const L = (lab: Awaited<ReturnType<typeof makeLab>>) => ({ ib1: lab.layout.reagents.indexOf('b1'), ib2: lab.layout.reagents.indexOf('b2'), ii: lab.layout.reagents.indexOf('img') });
  // (tint: the slab coloured by depth, warm deep down to cool on top, as img warm plus imgd the difference)
  const WARM = [255, 165, 80], COOL = [120, 200, 255];
  const comp = (lab: Awaited<ReturnType<typeof makeLab>>) => ({ ri: L(lab).ii, lo: 0, hi: 1, mix: cfg.tint && lab.layout.reagents.includes('imgd')
    ? [{ ri: L(lab).ii, lo: 0, hi: 1, color: WARM.map((w) => 255 + (w - 255) * cfg.tint!) as [number, number, number] },
      { ri: lab.layout.reagents.indexOf('imgd'), lo: 0, hi: 1, color: WARM.map((w, j) => (COOL[j] - w) * cfg.tint!) as [number, number, number] }]
    : [{ ri: L(lab).ii, lo: 0, hi: 1, color: [255, 250, 240] as [number, number, number] }] });
  if (cfg.ringSweep) {
    // one field grown without crowding, then the ring's view of it for each radius and core threshold
    const lab = await makeLab(SNAKES_2, N, { cells: N, F1: cfg.F ?? 0.058, k1: cfg.k ?? 0.063, F2: cfg.F ?? 0.058, k2: cfg.k ?? 0.063, swirl: 0.04, ...cfg.g }, 'initial');
    await lab.run(8000);
    await saveFrame('ring/field.png', lab, { ri: L(lab).ib1, lo: 0, hi: 0.4, scale: 3, mix: [{ ri: L(lab).ib1, lo: 0, hi: 0.35, color: [240, 130, 40] }] });
    const { state } = await lab.read(), S4 = lab.layout.S * 4, ib = L(lab).ib1;
    const b = (x: number, y: number) => state[(((y % N) + N) % N * N + (((x % N) + N) % N)) * S4 + ib];
    for (const rr of [5, 7, 9, 11]) for (const [lo, hi] of [[0.2, 0.3], [0.28, 0.36]]) {
      const ha = new Array(7).fill(0), hc = new Array(10).fill(0);
      let n = 0;
      const ss = (v: number) => { const t = Math.max(0, Math.min(1, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t); };
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        if (b(x, y) < 0.3) continue;
        const v = Array.from({ length: 16 }, (_, i) => ss(b(Math.round(x + rr * Math.cos((i * Math.PI) / 8)), Math.round(y + rr * Math.sin((i * Math.PI) / 8)))));
        const arcs = 0.5 * v.reduce((a, x, i) => a + Math.abs(x - v[(i + 1) % 16]), 0), cov = v.reduce((a, x) => a + x, 0) / 16;
        n++; ha[Math.min(6, Math.round(arcs))]++; hc[Math.min(9, Math.floor(cov * 10))]++;
      }
      log(`r ${rr} core ${lo}-${hi}: cells ${n}  arcs 0-6: ${ha.map((x) => ((100 * x) / n).toFixed(0)).join(' ')}  cov by tenths: ${hc.map((x) => ((100 * x) / n).toFixed(0)).join(' ')}`);
    }
    return;
  }
  if (cfg.sweep) {
    for (const F of [0.038, 0.042, 0.046, 0.05, 0.054, 0.058]) for (const k of [0.061, 0.063, 0.065]) {
      const lab = await makeLab(SNAKES_2, N, { F1: F, k1: k, F2: F, k2: k, ...cfg.g }, 'initial');
      await lab.run(cfg.warm ?? 10000);
      const { state } = await lab.read(), S4 = lab.layout.S * 4;
      let cov = 0;
      for (let i = 0; i < N * N; i++) cov += state[i * S4 + L(lab).ib1] > 0.14 ? 1 : 0;
      log(`F ${F} k ${k}: layer 1 covers ${((100 * cov) / N / N).toFixed(0)}%`);
      await saveFrame(`sweep/F${F}_k${k}.png`, lab, { ...comp(lab), scale: 2, caption: `F ${F} k ${k}` });
    }
    return;
  }
  const R0 = cfg.v === 8 ? SNAKES_8 : cfg.v === 7 ? SNAKES_7 : cfg.v === 6 ? SNAKES_6 : cfg.v === 5 ? SNAKES_5 : cfg.v === 4 ? SNAKES_4 : cfg.v === 3 ? SNAKES_3 : SNAKES_2;
  const isSlab = R0 === SNAKES_5 || R0 === SNAKES_6 || R0 === SNAKES_7 || R0 === SNAKES_8;
  const ZS = R0.reagents.filter((r) => /^b\d+$/.test(r)).map((r) => r.slice(1)), NZ = ZS.length;
  const def = (n: string) => R0.params.find((p) => p.name === n)!.value;
  const g: Record<string, number> = isSlab
    ? { ...Object.fromEntries(R0.params.map((p) => [p.name, p.value])), cells: N, F: cfg.F ?? def('F'), k: cfg.k ?? def('k'), F1: cfg.F ?? def('F'), k1: cfg.k ?? def('k'), ...cfg.g }
    : { ...Object.fromEntries(R0.params.map((p) => [p.name, p.value])), cells: N, F1: cfg.F ?? def('F1'), k1: cfg.k ?? def('k1'), F2: cfg.F2 ?? cfg.F ?? def('F2'), k2: cfg.k2 ?? cfg.k ?? def('k2'), ...cfg.g };
  // (same: every slice of the slab seeded alike, a check that the slices' coupling leaves a uniform column as plain 2D)
  const same = cfg.same && isSlab ? { ...R0, initial: [...R0.initial.slice(0, 2), ...ZS.flatMap((n) => [
    { chem: `a${n}`, op: 'overwrite' as const, fill: { type: 'constant' as const, value: 0.5 }, shape: { type: 'spots' as const, count: 24, minSize: 3, maxSize: 8, seed: 1 } },
    { chem: `b${n}`, op: 'overwrite' as const, fill: { type: 'constant' as const, value: 0.3 }, shape: { type: 'spots' as const, count: 24, minSize: 3, maxSize: 8, seed: 1 } }])] } : undefined;
  const rule = same ? same : cfg.one ? { ...R0, initial: R0.initial.filter((o) => !o.chem.endsWith('2')) } : R0;
  const lab = await makeLab(rule, N, g, 'initial');
  const frames = cfg.frames ?? 240, every = cfg.every ?? 40, out = cfg.out ?? '', sc = cfg.scale ?? 3;
  for (let f = 0; f < frames; f++) {
    if (cfg.ringStats && f && f % cfg.ringStats === 0) {
      // on layer 1's worm cells: how many arcs the ring sees and how much of it is covered, as histograms
      const { state } = await lab.read(), S4 = lab.layout.S * 4, R = lab.layout.reagents;
      const ib = R.indexOf('b1'), ia = R.indexOf('arcs'), ic = R.indexOf('cov');
      const ha = new Array(7).fill(0), hc = new Array(10).fill(0);
      let n = 0;
      for (let i = 0; i < N * N; i++) if (state[i * S4 + ib] > 0.2) { n++; ha[Math.min(6, Math.round(state[i * S4 + ia]))]++; hc[Math.min(9, Math.floor(state[i * S4 + ic] * 10))]++; }
      log(`f${f} worm cells ${n}  arcs 0-6: ${ha.map((x) => ((100 * x) / n).toFixed(0)).join(' ')}  cov by tenths: ${hc.map((x) => ((100 * x) / n).toFixed(0)).join(' ')}`);
    }
    if (f) await lab.run(every);
    if (cfg.zstats && isSlab && f % cfg.zstats === 0) {
      // the slab's columns: how many separate tubes each covered pixel has stacked in it (2+ is one over another), and
      // which slice is topmost
      const { state } = await lab.read(), S4 = lab.layout.S * 4, ib = ZS.map((n) => lab.layout.reagents.indexOf(`b${n}`));
      const runs = [0, 0, 0, 0], top = new Array(NZ).fill(0);
      let cov = 0, thick = 0, nrun = 0;
      for (let p = 0; p < N * N; p++) {
        let r = 0, prev = false, t = -1;
        for (let z = 0; z < NZ; z++) { const on = state[p * S4 + ib[z]] > 0.2; if (on && !prev) r++; if (on) { t = z; thick++; } prev = on; }
        if (r) { cov++; runs[Math.min(3, r)]++; top[t]++; nrun += r; }
      }
      log(`f${f} covered ${((100 * cov) / N / N).toFixed(0)}%  stacked tubes 1/2/3+: ${runs.slice(1).map((x) => ((100 * x) / cov).toFixed(1)).join(' / ')}%  topmost slice 1-${NZ}: ${top.map((x) => ((100 * x) / cov).toFixed(0)).join(' ')}%  tubes ${(thick / nrun).toFixed(1)} slices thick`);
    }
    const t = f * every, cap = `t ${t}  F ${isSlab ? g.F : g.F1} k ${isSlab ? g.k : g.k1}  swirl ${g.swirl ?? def('swirl')}${g.hop ? `  hop ${g.hop}` : ''}`;
    await saveFrame(`${out}comp/f${String(f).padStart(4, '0')}.png`, lab, { ...comp(lab), scale: sc, caption: cap });
    if (cfg.stats && f % cfg.stats === 0) {
      const { state } = await lab.read(), S4 = lab.layout.S * 4;
      log(`f${f} ` + lab.layout.reagents.map((name, r) => {
        let lo = Infinity, hi = -Infinity, bad = 0;
        for (let i = 0; i < N * N; i++) { const x = state[i * S4 + r]; if (!Number.isFinite(x)) bad++; else { lo = Math.min(lo, x); hi = Math.max(hi, x); } }
        return `${name} ${lo.toPrecision(3)}..${hi.toPrecision(3)}${bad ? ` (${bad} bad)` : ''}`;
      }).join('  '));
      // the wildest a2 cell, if any: where, and every reagent there
      const ia = lab.layout.reagents.indexOf('a2');
      let wi = -1, wv = 1.5;
      for (let i = 0; i < N * N; i++) { const x = Math.abs(state[i * S4 + ia]); if (!(x <= wv)) { wv = x; wi = i; } }
      if (wi >= 0) log(`  wild a2 at ${wi % N},${(wi / N) | 0}: ` + lab.layout.reagents.map((nm, r) => `${nm} ${state[wi * S4 + r].toPrecision(3)}`).join(' '));
    }
    if (isSlab) await depthFrame(`${out}depth/f${String(f).padStart(4, '0')}.png`, lab, ZS, g, sc, `${cap}  (top tube's depth: red deep, yellow, green, cyan, blue on top)`);
    await saveFrame(`${out}layers/f${String(f).padStart(4, '0')}.png`, lab, {
      ri: L(lab).ib1, lo: 0, hi: 0.4, scale: sc, caption: `${cap}  (layer 1 orange, layer 2 blue)`,
      mix: cfg.slice ? [{ ri: lab.layout.reagents.indexOf(`b${cfg.slice}`), lo: 0, hi: 0.45, color: [255, 255, 255] as [number, number, number] }]
        : isSlab
        // (the slab's slices, bottom orange through to top blue, each faint so the stack shows)
        ? Array.from({ length: NZ }, (_, i) => ({ ri: lab.layout.reagents.indexOf(`b${i + 1}`), lo: 0, hi: 1.2, color: [Math.round(240 - 200 * i / (NZ - 1)), Math.round(130 + 10 * i / (NZ - 1)), Math.round(40 + 200 * i / (NZ - 1))] as [number, number, number] }))
        : [{ ri: L(lab).ib1, lo: 0, hi: 0.35, color: [240, 130, 40] }, { ri: L(lab).ib2, lo: 0, hi: 0.35, color: [40, 140, 240] }],
    });
  }
}
