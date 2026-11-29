// node lab/run.mjs u-wavegate '{}'
// U cavity 2's ellipse with no door 1: a wave gate instead. Dan's design:
// - the source is a dot (gsrc) on a little loop track of its own nearby, with its own pulse going round: it makes
//   ripples only while the pulse covers it, so bursts once a lap, on the loop's own time.
// - a sensor dot (det): where ripples hit it, they push e up (det*min(sg*u², 1)): on a track, that starts a pulse.
// - the wave gate: a sensor just outside the ellipse's wall and a source dot (gsrc) just inside it, on the ellipse's
//   track, which crosses the wall. Ripples hitting the outside start a pulse; while it's over the inside dot that
//   sends ripples into the cavity. The wall reflects throughout, so the signal goes one way through solid wall.
// - the pulse then runs on both ways round the ellipse's track and opens door 2 (as in U cavity 2), letting the
//   cavity's ripples out round the corner.
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

const RULE: R.RuleDef = {
  ...R.U_CAVITY_2,
  name: 'U wave gate (lab)',
  params: [...R.U_CAVITY_2.params, { name: 'gsrc', value: 0, min: 0, max: 1 }, { name: 'det', value: 0, min: 0, max: 1 }, { name: 'sg', value: 50, min: 0, max: 1000 }],
  paintable: [...R.U_CAVITY_2.paintable, 'gsrc', 'det'],
  formula: R.U_CAVITY_2.formula
    .replaceAll('emit*sin(omega*clock)', '(emit + gsrc*max(e, 0.0))*sin(omega*clock)')
    .replace('delta_e = track*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r))', 'delta_e = track*(D_e*laplacian_e + ce*(e*(1.0 - e)*(e - ea) - r) + det*min(sg*u*u, 1.0))'),
  initial: [],
};

export default async function (cfg: { det?: number; sg?: number; gAmp?: number; srcAmp?: number; loopR?: number; noSource?: boolean; steps?: number; every?: number; video?: number; g?: Record<string, number> }) {
  const N = 512, hw = 3, jr = 18, th = jr + 1, cx = 256, cy = 256, A = 160, lat = 30, B = Math.sqrt(A * lat), C = Math.sqrt(A * A - B * B);
  const d2 = [Math.round(cx + C), Math.round(cy + lat)];
  const sdf = (x: number, y: number) => {
    const qx = (x - cx) / A, qy = (y - cy) / B, q = Math.hypot(qx, qy) || 1e-9;
    return (q - 1) / (Math.hypot((x - cx) / (A * A * q), (y - cy) / (B * B * q)) || 1e-9);
  };
  const onE = (deg: number, off: number) => {
    const t = (deg * Math.PI) / 180, x = cx + A * Math.cos(t), y = cy + B * Math.sin(t), nx = Math.cos(t) / A, ny = Math.sin(t) / B, n = Math.hypot(nx, ny);
    return [Math.round(x + (off * nx) / n), Math.round(y + (off * ny) / n)];
  };
  // the gate where door 1 was (the end of the latus rectum, by the left focus)
  const gAng = (Math.atan2(-lat / B, -C / A) * 180) / Math.PI + 360;
  const sens = onE(gAng, 14), gsrcIn = onE(gAng, -12);
  // the source's loop: a ring of track (centre, radius, half-width) up and left of the gate; its dot on the ring's side
  // nearest the gate; the loop's pulse starts on the far side, heading clockwise
  const LR = cfg.loopR ?? 45, L = [100, 105], Lw = 9;
  const ldot = [Math.round(L[0] + LR * Math.cos(Math.atan2(sens[1] - L[1], sens[0] - L[0]))), Math.round(L[1] + LR * Math.sin(Math.atan2(sens[1] - L[1], sens[0] - L[0])))];
  log(`gate: sensor (${sens}) outside, source dot (${gsrcIn}) inside; door 2 (${d2}); source loop at (${L}) r ${LR}, its dot (${ldot})`);
  const l = await makeLab(RULE, N, { pin: 2, sg: cfg.sg ?? 50, ...cfg.g }, 'rest');
  const { state, params } = await l.sim.readRegion(0, 0, N, N);
  const S4 = l.layout.S * 4, P4 = l.layout.P * 4, pn = l.layout.paramNames, rg = l.layout.reagents;
  const P = (n: string) => pn.indexOf(n), Rg = (n: string) => rg.indexOf(n);
  const ia = Rg('a'), ib = Rg('b'), iu = Rg('u'), iv = Rg('v'), ie = Rg('e'), ir = Rg('r');
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, px = x + 0.5, py = y + 0.5, edge = Math.min(x, N - 1 - x, y, N - 1 - y), d = sdf(px, py);
    const wall = Math.abs(d) <= hw || (Math.abs(py - cy) <= hw && d > 0 && px > 30 && px < N - 30);
    const door = Math.hypot(px - d2[0], py - d2[1]) <= jr;
    params[i * P4 + P('sponge')] = (d < -hw ? 0.0005 : 0.002) + (edge < 30 ? 0.3 * ((30 - edge) / 30) ** 2 : 0);
    params[i * P4 + P('k')] = door ? 0.05 : wall ? 0.057 : 0.075;
    params[i * P4 + P('doorm')] = door ? 1 : 0;
    const lr = Math.hypot(px - L[0], py - L[1]), onLoop = !cfg.noSource && Math.abs(lr - LR) <= Lw;
    const onTrack = Math.abs(d) <= th || onLoop;
    params[i * P4 + P('track')] = onTrack ? 1 : 0;
    if (Math.hypot(px - sens[0], py - sens[1]) <= 5) params[i * P4 + P('det')] = cfg.det ?? 0.02;
    if (Math.hypot(px - gsrcIn[0], py - gsrcIn[1]) <= 4) params[i * P4 + P('gsrc')] = cfg.gAmp ?? 0.3;
    if (onLoop && Math.hypot(px - ldot[0], py - ldot[1]) <= 4) params[i * P4 + P('gsrc')] = cfg.srcAmp ?? 0.3;
    state[i * S4 + ia] = wall || door ? 0.4 : 1;
    state[i * S4 + ib] = wall || door ? 0.3 : 0;
    if (onLoop) {
      // degrees clockwise from the loop's far side (away from the gate)
      const t = (((Math.atan2(py - L[1], px - L[0]) - Math.atan2(sens[1] - L[1], sens[0] - L[0])) * 180) / Math.PI + 720 + 180) % 360 - 180;
      const rel = (t + 360) % 360 - 180; // 0 at the far side
      if (rel > 0 && rel <= 8) state[i * S4 + ie] = 1;
      if (rel > -40 && rel <= 0) state[i * S4 + ir] = 0.25;
    }
  }
  l.sim.writeRegion(0, 0, N, N, params, state);
  const disc = (s: Float32Array, [ox, oy]: number[], r: number, ri: number) => {
    let n = 0, sum = 0;
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) { n++; sum += s[((oy + y) * N + ox + x) * S4 + ri]; }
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
  const flags = { loop: false, gate: false, door: false }, events: string[] = [], line: string[] = [];
  let lowSum = 0, bad = 0;
  const mix = [{ ri: ib, lo: 0, hi: 0.3, color: [200, 200, 190] as [number, number, number] }, { ri: iu, lo: 0, hi: 0.4, abs: true, color: [60, 150, 255] as [number, number, number] }, { ri: ie, lo: 0, hi: 1, color: [255, 90, 40] as [number, number, number] }];
  for (let n = every; n <= steps; n += every) {
    await l.run(every);
    const { state: s } = await l.read();
    const [eU, eC, eL] = energies(s);
    if (!Number.isFinite(eC + eU + eL)) bad++;
    lowSum += eL * every;
    const now = { loop: disc(s, ldot, 4, ie) > 0.3, gate: disc(s, gsrcIn, 4, ie) > 0.3, door: disc(s, d2, jr, ib) < 0.12 };
    for (const k of ['loop', 'gate', 'door'] as const) if (now[k] !== flags[k]) { if (now[k]) events.push(`${k}@${n}`); flags[k] = now[k]; }
    if (n % 300 === 0) line.push(`${n}:${eC.toExponential(0)}`);
    if (n % (every * 10) === 0) log(`step ${n}: source ${now.loop ? 'ON' : 'off'} gate ${now.gate ? 'ON' : 'off'} door 2 ${now.door ? 'OPEN' : 'shut'} | upper ${eU.toExponential(1)} cavity ${eC.toExponential(1)} lower ${eL.toExponential(1)}`);
    if (cfg.video && n % cfg.video === 0)
      await saveFrame(`video/f${String(n / cfg.video).padStart(4, '0')}.png`, l, { ri: ib, lo: 0, hi: 1, scale: 1, caption: `step ${n}  source ${now.loop ? 'on' : 'off'}, gate ${now.gate ? 'on' : 'off'}, door 2 ${now.door ? 'open' : 'shut'}`, mix });
  }
  log(`fires: ${events.join(' ')}`);
  log(`cavity: ${line.join(' ')}`);
  log(`SUMMARY lower energy x steps ${lowSum.toExponential(2)}${bad ? ' NaN!' : ''}`);
  await saveFrame('u-wavegate.png', l, { ri: ib, lo: 0, hi: 1, scale: 1, caption: `step ${steps}`, mix });
}
