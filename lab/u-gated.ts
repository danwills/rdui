// node lab/run.mjs u-gated '{"sink":true}'
// Dots switched on by the pulse going by, in U cavity 2's ellipse (lab/u-ellipse.ts's layout, no always-on source):
// - a gated source (gsrc, painted with its amplitude): the wave is driven there by gsrc*max(e, 0)*sin(omega*clock),
//   so only while the pulse covers it. Put just outside door 1, it fires a burst of ripples as door 1 opens.
// - a gated sink (gsink, painted with its strength): the wave damped there by gsink*max(e, 0) (implicitly, with the
//   walls and sponge), so it soaks the wave up only while the pulse goes by. Put inside the cavity on the track's
//   inner side, after door 2, it empties what's left before the next burst comes in.
// Reports the cavity's energy through the laps, and how fast it falls after door 2 shuts.
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const RULE: R.RuleDef = {
  ...R.U_CAVITY_2,
  name: 'U gated (lab)',
  params: [...R.U_CAVITY_2.params, { name: 'gsrc', value: 0, min: 0, max: 1 }, { name: 'gsink', value: 0, min: 0, max: 5 }],
  paintable: [...R.U_CAVITY_2.paintable, 'gsrc', 'gsink'],
  formula: R.U_CAVITY_2.formula
    .replaceAll('emit*sin(omega*clock)', '(emit + gsrc*max(e, 0.0))*sin(omega*clock)')
    .replaceAll('(1.0 + timestep*(sponge + wall*b))', '(1.0 + timestep*(sponge + wall*b + gsink*max(e, 0.0)))'),
  initial: [],
};

export default async function (cfg: { sinkArc?: [number, number]; src?: boolean; sink?: boolean; srcAmp?: number; sinkK?: number; sinkAt?: number; sinkR?: number; steps?: number; every?: number; video?: number; g?: Record<string, number> }) {
  const N = 512, hw = 3, jr = 18, th = jr + 1, cx = 256, cy = 256, A = 160, lat = 30, B = Math.sqrt(A * lat), C = Math.sqrt(A * A - B * B);
  const d1 = [Math.round(cx - C), Math.round(cy - lat)], d2 = [Math.round(cx + C), Math.round(cy + lat)];
  const sdf = (x: number, y: number) => {
    const qx = (x - cx) / A, qy = (y - cy) / B, q = Math.hypot(qx, qy) || 1e-9;
    return (q - 1) / (Math.hypot((x - cx) / (A * A * q), (y - cy) / (B * B * q)) || 1e-9);
  };
  const ang = (x: number, y: number) => ((Math.atan2((y - cy) / B, (x - cx) / A) * 180) / Math.PI + 360) % 360;
  const onE = (deg: number, off: number) => { // a point on the ellipse at angle deg, moved off (cells) along its outward normal
    const t = (deg * Math.PI) / 180, x = cx + A * Math.cos(t), y = cy + B * Math.sin(t), nx = Math.cos(t) / A, ny = Math.sin(t) / B, n = Math.hypot(nx, ny);
    return [Math.round(x + (off * nx) / n), Math.round(y + (off * ny) / n)];
  };
  const a1 = ang(d1[0], d1[1]);
  // the gated source: just outside door 1, a little before it (so it starts as the door opens); the sink inside
  const sp = onE(a1 - 4, 12), kp = onE(cfg.sinkAt ?? 110, -12);
  log(`door 1 (${d1}) door 2 (${d2}); gated source at (${sp})${cfg.src === false ? ' (off: always-on source instead)' : ''}; sink at (${kp})${cfg.sink ? '' : ' (off)'}`);
  const l = await makeLab(RULE, N, { pin: 2, ...cfg.g }, 'rest');
  const { state, params } = await l.sim.readRegion(0, 0, N, N);
  const S4 = l.layout.S * 4, P4 = l.layout.P * 4, pn = l.layout.paramNames, rg = l.layout.reagents;
  const P = (n: string) => pn.indexOf(n), Rg = (n: string) => rg.indexOf(n);
  const ia = Rg('a'), ib = Rg('b'), iu = Rg('u'), iv = Rg('v'), ie = Rg('e'), ir = Rg('r');
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, px = x + 0.5, py = y + 0.5, edge = Math.min(x, N - 1 - x, y, N - 1 - y), d = sdf(px, py);
    const wall = Math.abs(d) <= hw || (Math.abs(py - cy) <= hw && d > 0 && px > 30 && px < N - 30);
    const door = Math.hypot(px - d1[0], py - d1[1]) <= jr || Math.hypot(px - d2[0], py - d2[1]) <= jr;
    params[i * P4 + P('sponge')] = (d < -hw ? 0.0005 : 0.002) + (edge < 30 ? 0.3 * ((30 - edge) / 30) ** 2 : 0);
    params[i * P4 + P('k')] = door ? 0.05 : wall ? 0.057 : 0.075;
    params[i * P4 + P('doorm')] = door ? 1 : 0;
    const onTrack = Math.abs(d) <= th;
    params[i * P4 + P('track')] = onTrack ? 1 : 0;
    if (cfg.src === false) { if (Math.hypot(px - 60, py - 170) <= 4) params[i * P4 + P('emit')] = 0.3; }
    else if (Math.hypot(px - sp[0], py - sp[1]) <= 4 && onTrack) params[i * P4 + P('gsrc')] = cfg.srcAmp ?? 0.3;
    if (cfg.sink && Math.hypot(px - kp[0], py - kp[1]) <= (cfg.sinkR ?? 6) && d < -hw) params[i * P4 + P('gsink')] = cfg.sinkK ?? 1;
    // (sinkArc: the sink all along the track's inner side between those angles, clockwise from the first)
    if (cfg.sinkArc && d < -hw && d >= -th && (ang(px, py) - cfg.sinkArc[0] + 360) % 360 <= (cfg.sinkArc[1] - cfg.sinkArc[0] + 360) % 360) params[i * P4 + P('gsink')] = cfg.sinkK ?? 1;
    state[i * S4 + ia] = wall || door ? 0.4 : 1;
    state[i * S4 + ib] = wall || door ? 0.3 : 0;
    if (onTrack) {
      const rel = (ang(px, py) - a1 + 540) % 360 - 180;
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
  const was = [false, false], events: string[] = [], line: string[] = [];
  let lowSum = 0, bad = 0;
  const mix = [{ ri: ib, lo: 0, hi: 0.3, color: [200, 200, 190] as [number, number, number] }, { ri: iu, lo: 0, hi: 0.4, abs: true, color: [60, 150, 255] as [number, number, number] }, { ri: ie, lo: 0, hi: 1, color: [255, 90, 40] as [number, number, number] }];
  for (let n = every; n <= steps; n += every) {
    await l.run(every);
    const { state: s } = await l.read();
    const db = [disc(s, d1, jr), disc(s, d2, jr)], [eU, eC, eL] = energies(s);
    if (!Number.isFinite(eC + eU + eL)) bad++;
    lowSum += eL * every;
    db.forEach((b, k) => { const open = b < 0.12; if (open !== was[k]) { events.push(`door ${k + 1} ${open ? 'opens' : 'shuts'} @${n}`); was[k] = open; } });
    if (n % 300 === 0) line.push(`${n}:${eC.toExponential(0)}`);
    if (n % (every * 10) === 0) log(`step ${n}: doors ${db.map((b) => (b < 0.12 ? 'OPEN' : 'shut')).join('/')} | upper ${eU.toExponential(1)} cavity ${eC.toExponential(1)} lower ${eL.toExponential(1)}`);
    if (cfg.video && n % cfg.video === 0)
      await saveFrame(`video/f${String(n / cfg.video).padStart(4, '0')}.png`, l, { ri: ib, lo: 0, hi: 1, scale: 1, caption: `step ${n}  door 1 ${db[0] < 0.12 ? 'open' : 'shut'}, door 2 ${db[1] < 0.12 ? 'open' : 'shut'}`, mix });
  }
  log(events.join(', '));
  log(`cavity: ${line.join(' ')}`);
  log(`SUMMARY lower energy x steps ${lowSum.toExponential(2)}${bad ? ' NaN!' : ''}`);
  await saveFrame('u-gated.png', l, { ri: ib, lo: 0, hi: 1, scale: 1, caption: `step ${steps}`, mix });
}
