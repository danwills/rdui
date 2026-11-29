// node lab/run.mjs sensor-loop '{"len":300}'
// A sensor with a tail, closed into a loop by the wave: a straight track, a sensor dot (det) at one end and a source
// dot (gsrc) at the other. A pulse starting at the sensor runs down the tail; at the far end the source dot makes
// ripples while the pulse is over it; they cross open water back to the sensor, which, if it's recovered by then,
// starts the next pulse. Does it keep itself going, and at what period? (u-wavegate.ts's rule, no walls; sponge
// edges.) shape "u": the tail bent into a U, so its two ends are near each other (a short way back for the ripples).
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const RULE: R.RuleDef = {
  ...R.U_CAVITY_2,
  name: 'sensor loop (lab)',
  params: [...R.U_CAVITY_2.params, { name: 'gsrc', value: 0, min: 0, max: 1 }, { name: 'det', value: 0, min: 0, max: 1 }, { name: 'sg', value: 50, min: 0, max: 1000 }],
  paintable: [...R.U_CAVITY_2.paintable, 'gsrc', 'det'],
  formula: R.U_CAVITY_2.formula
    .replaceAll('emit*sin(omega*clock)', '(emit + gsrc*max(e, 0.0))*sin(omega*clock)')
    .replace('delta_e = track*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r))', 'delta_e = track*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + det*min(sg*u*u, 1.0))'),
  initial: [],
};

export default async function (cfg: { len?: number; shape?: 'line' | 'u'; gap?: number; det?: number; sg?: number; amp?: number; steps?: number; every?: number; video?: number; g?: Record<string, number> }) {
  const N = 512, tw = 9, len = cfg.len ?? 300, gap = cfg.gap ?? 80;
  // the tail as a polyline from the sensor end to the source end
  const pts: number[][] = cfg.shape === 'u'
    ? [[256 - gap / 2, 150], [256 - gap / 2, 150 + len / 3], [256 + gap / 2, 150 + len / 3], [256 + gap / 2, 150]]
    : [[256 - len / 2, 256], [256 + len / 2, 256]];
  const segD = (x: number, y: number) => {
    let best = 1e9;
    for (let k = 0; k + 1 < pts.length; k++) {
      const [ax, ay] = pts[k], [bx, by] = pts[k + 1], dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
      best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
    return best;
  };
  const S = pts[0], E = pts[pts.length - 1];
  // (the dots a little in from the ends, on the track)
  const inward = (p: number[], q: number[], by: number) => { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); return [Math.round(p[0] + ((q[0] - p[0]) * by) / d), Math.round(p[1] + ((q[1] - p[1]) * by) / d)]; };
  const sd = inward(S, pts[1], 4), ed = inward(E, pts[pts.length - 2], 4);
  log(`tail ${cfg.shape ?? 'line'} ${len}; sensor (${sd}) source (${ed}), ${Math.hypot(sd[0] - ed[0], sd[1] - ed[1]).toFixed(0)} apart`);
  const l = await makeLab(RULE, N, { pin: 2, sg: cfg.sg ?? 50, ...cfg.g }, 'rest');
  const { state, params } = await l.sim.readRegion(0, 0, N, N);
  const S4 = l.layout.S * 4, P4 = l.layout.P * 4, pn = l.layout.paramNames, rg = l.layout.reagents;
  const P = (n: string) => pn.indexOf(n), Rg = (n: string) => rg.indexOf(n);
  const iu = Rg('u'), ie = Rg('e');
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, px = x + 0.5, py = y + 0.5, edge = Math.min(x, N - 1 - x, y, N - 1 - y);
    params[i * P4 + P('sponge')] = 0.002 + (edge < 30 ? 0.3 * ((30 - edge) / 30) ** 2 : 0);
    const on = segD(px, py) <= tw;
    params[i * P4 + P('track')] = on ? 1 : 0;
    if (on && Math.hypot(px - sd[0], py - sd[1]) <= 5) params[i * P4 + P('det')] = cfg.det ?? 0.02;
    if (on && Math.hypot(px - ed[0], py - ed[1]) <= 4) params[i * P4 + P('gsrc')] = cfg.amp ?? 0.3;
    // the kick: a pulse at the sensor's end
    if (on && Math.hypot(px - S[0], py - S[1]) <= 12) state[i * S4 + ie] = 1;
  }
  l.sim.writeRegion(0, 0, N, N, params, state);
  const disc = (s: Float32Array, [ox, oy]: number[], r: number, ri: number) => {
    let n = 0, sum = 0;
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) { n++; sum += s[((oy + y) * N + ox + x) * S4 + ri]; }
    return sum / n;
  };
  const steps = cfg.steps ?? 12000, every = cfg.every ?? 50;
  const on = { s: false, e: false }, fires: Record<'s' | 'e', number[]> = { s: [], e: [] };
  const mix = [{ ri: iu, lo: 0, hi: 0.4, abs: true, color: [60, 150, 255] as [number, number, number] }, { ri: ie, lo: 0, hi: 1, color: [255, 90, 40] as [number, number, number] }];
  for (let n = every; n <= steps; n += every) {
    await l.run(every);
    const { state: s } = await l.read();
    const now = { s: disc(s, sd, 4, ie) > 0.3, e: disc(s, ed, 3, ie) > 0.3 };
    for (const k of ['s', 'e'] as const) { if (now[k] && !on[k]) fires[k].push(n); on[k] = now[k]; }
    if (cfg.video && n % cfg.video === 0) await saveFrame(`video/f${String(n / cfg.video).padStart(4, '0')}.png`, l, { ri: iu, lo: 0, hi: 1, scale: 1, caption: `step ${n}  sensor fired ${fires.s.length}x`, mix });
  }
  const gaps = (a: number[]) => a.slice(1).map((v, i) => v - a[i]);
  log(`sensor fires @ ${fires.s.join(' ')}`);
  log(`source end @ ${fires.e.join(' ')}`);
  log(`SUMMARY sensor fired ${fires.s.length}x, periods ${gaps(fires.s).join(' ')}; down the tail ${fires.e[0] !== undefined && fires.s[0] !== undefined ? fires.e[0] - fires.s[0] : '-'} steps`);
  await saveFrame('sensor-loop.png', l, { ri: iu, lo: 0, hi: 1, scale: 1, caption: `step ${steps}`, mix });
}
