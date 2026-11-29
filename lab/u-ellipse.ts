// node lab/run.mjs u-ellipse '{"steps":9000}'
// The U cavity with a curved wall: an ellipse, so a wave that comes in at one focus gathers, after bouncing off the
// wall, at the other. The doors sit on the wall just off the foci (at the ends of the latus rectum, b²/a from them):
// (a circle: lat = a, with d1, d2 and src given) door 1 on the upper left, from the upper section, door 2 on the lower right, out into the lower section. The wall
// across the field (between upper and lower) runs out from the ellipse's two ends, so the U wraps the ellipse's lower
// half. Walls reflect (pin), as in u-cavity.ts; one pulse runs clockwise round the ellipse's wall opening door 1 then
// door 2 (half a lap apart). Compare the lower section's energy with u-cavity.ts's rectangle ({"jr":18}).
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const RULE: R.RuleDef = {
  ...R.GAP_JUNCTION,
  name: 'U ellipse (lab)',
  params: [...R.GAP_JUNCTION.params.map((p) => (p.name === 'wall' ? { ...p, value: 0 } : p)), { name: 'pin', value: 2, min: 0, max: 50 }],
  formula: R.GAP_JUNCTION.formula.replaceAll('(c2*laplacian_u + emit*sin(omega*clock))', '(c2*laplacian_u - pin*b*u + emit*sin(omega*clock))'),
  initial: [],
};

export default async function (cfg: { d1?: [number, number]; d2?: [number, number]; src?: [number, number]; holdOpen?: boolean; d1at?: number; a?: number; lat?: number; jr?: number; steps?: number; every?: number; video?: number; inDamp?: number; g?: Record<string, number> }) {
  const N = 512, hw = 3, jr = cfg.jr ?? 18, th = jr + 1, cx = 256, cy = 256;
  const A = cfg.a ?? 160, lat = cfg.lat ?? 30, B = Math.sqrt(A * lat), C = Math.sqrt(A * A - B * B);
  const d1 = cfg.d1 ?? [Math.round(cx - C), Math.round(cy - lat)], d2 = cfg.d2 ?? [Math.round(cx + C), Math.round(cy + lat)], src = cfg.src ?? [256, 80];
  log(`ellipse a ${A} b ${B.toFixed(1)}, foci ±${C.toFixed(1)}; door 1 (${d1}), door 2 (${d2})`);
  // a signed distance to the ellipse (negative inside), good near its wall: (|q| - 1) / |grad |q||, q = (x/a, y/b)
  const sdf = (x: number, y: number) => {
    const qx = (x - cx) / A, qy = (y - cy) / B, q = Math.hypot(qx, qy) || 1e-9;
    const gx = (x - cx) / (A * A * q), gy = (y - cy) / (B * B * q);
    return (q - 1) / (Math.hypot(gx, gy) || 1e-9);
  };
  const ang = (x: number, y: number) => ((Math.atan2((y - cy) / B, (x - cx) / A) * 180) / Math.PI + 360) % 360;
  const l = await makeLab(RULE, N, { pin: 2, ...cfg.g }, 'rest');
  const { state, params } = await l.sim.readRegion(0, 0, N, N);
  const S4 = l.layout.S * 4, P4 = l.layout.P * 4, pn = l.layout.paramNames, rg = l.layout.reagents;
  const P = (n: string) => pn.indexOf(n), Rg = (n: string) => rg.indexOf(n);
  const ia = Rg('a'), ib = Rg('b'), iu = Rg('u'), iv = Rg('v'), ie = Rg('e'), ir = Rg('r');
  // door 1's angle round the ellipse; the pulse starts a little before it, heading clockwise (angle increasing, y down)
  const a1 = ang(d1[0], d1[1]);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, px = x + 0.5, py = y + 0.5, edge = Math.min(x, N - 1 - x, y, N - 1 - y), d = sdf(px, py);
    const wall = Math.abs(d) <= hw || (Math.abs(py - cy) <= hw && d > 0 && px > 30 && px < N - 30);
    const door = Math.hypot(px - d1[0], py - d1[1]) <= jr || Math.hypot(px - d2[0], py - d2[1]) <= jr;
    // (holdOpen: door 1 cut out of the wall for good, to see what the shape lets in)
    if (cfg.holdOpen && Math.hypot(px - d1[0], py - d1[1]) <= jr) {
      params[i * P4 + P('k')] = 0.075; params[i * P4 + P('sponge')] = 0.002; state[i * S4 + ia] = 1; state[i * S4 + ib] = 0;
      continue;
    }
    params[i * P4 + P('sponge')] = (d < -hw ? cfg.inDamp ?? 0.0005 : 0.002) + (edge < 30 ? 0.3 * ((30 - edge) / 30) ** 2 : 0);
    params[i * P4 + P('k')] = door ? 0.05 : wall ? 0.057 : 0.075;
    params[i * P4 + P('doorm')] = door ? 1 : 0;
    const onTrack = Math.abs(d) <= th;
    params[i * P4 + P('track')] = onTrack ? 1 : 0;
    if (Math.hypot(px - src[0], py - src[1]) <= 4) params[i * P4 + P('emit')] = 0.3;
    state[i * S4 + ia] = wall || door ? 0.4 : 1;
    state[i * S4 + ib] = wall || door ? 0.3 : 0;
    if (onTrack) {
      const t = ang(px, py), rel = (t - a1 + 540) % 360 - 180; // degrees round from door 1
      if (rel > -16 && rel <= -11) state[i * S4 + ie] = 1;
      if (rel > -40 && rel <= -16) state[i * S4 + ir] = 0.25;
    }
  }
  l.sim.writeRegion(0, 0, N, N, params, state);
  const disc = (s: Float32Array, [ox, oy]: number[], r: number) => {
    let n = 0, sum = 0;
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) { n++; sum += s[((oy + y) * N + ox + x) * S4 + ib]; }
    return sum / n;
  };
  const energies = (s: Float32Array) => {
    const e = [0, 0, 0];
    for (let y = 30; y < N - 30; y += 2) for (let x = 30; x < N - 30; x += 2) {
      const w = s[(y * N + x) * S4 + iv] ** 2, d = sdf(x, y);
      if (d < -hw - 2) e[1] += w;
      else if (d > hw + 2 && y < cy - hw - 2) e[0] += w;
      else if (d > hw + 2 && y > cy + hw + 2) e[2] += w;
    }
    return e;
  };
  const steps = cfg.steps ?? 9000, every = cfg.every ?? 100;
  const was = [false, false], events: string[] = [];
  let lowSum = 0, cavPeak = 0;
  const mix = [{ ri: ib, lo: 0, hi: 0.3, color: [200, 200, 190] as [number, number, number] }, { ri: iu, lo: 0, hi: 0.4, abs: true, color: [60, 150, 255] as [number, number, number] }, { ri: ie, lo: 0, hi: 1, color: [255, 90, 40] as [number, number, number] }];
  for (let n = every; n <= steps; n += every) {
    await l.run(every);
    const { state: s } = await l.read();
    const db = [disc(s, d1, jr), disc(s, d2, jr)], [eU, eC, eL] = energies(s);
    lowSum += eL * every; cavPeak = Math.max(cavPeak, eC);
    db.forEach((b, k) => { const open = b < 0.12; if (open !== was[k]) { events.push(`door ${k + 1} ${open ? 'opens' : 'shuts'} @${n}`); was[k] = open; } });
    if (n % (every * 5) === 0) log(`step ${n}: doors ${db.map((b) => (b < 0.12 ? 'OPEN' : 'shut')).join('/')} | energy upper ${eU.toExponential(1)} cavity ${eC.toExponential(1)} lower ${eL.toExponential(1)}`);
    if (cfg.video && n % cfg.video === 0)
      await saveFrame(`video/f${String(n / cfg.video).padStart(4, '0')}.png`, l, { ri: ib, lo: 0, hi: 1, scale: 1, caption: `step ${n}  door 1 ${db[0] < 0.12 ? 'open' : 'shut'}, door 2 ${db[1] < 0.12 ? 'open' : 'shut'}`, mix });
  }
  log(events.join(', '));
  log(`SUMMARY cavity peak ${cavPeak.toExponential(2)}, lower section energy x steps ${lowSum.toExponential(2)}`);
  await saveFrame('u-ellipse.png', l, { ri: ib, lo: 0, hi: 1, scale: 1, caption: `step ${steps}`, mix });
}
