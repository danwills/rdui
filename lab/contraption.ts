// node lab/run.mjs contraption '{"id":132,"watch":[["source 1",85,58,"e2",3]]}'
// Runs a contraption scene from its own layout, logging when each watched spot fires: [name, x, y, reagent, r, low?]
// (a disc's mean over 0.3, or with low under 0.12, as a door opening), each cavity's wave energy every 250 steps
// (cav: [name, cx, cy]), and optionally a video (a frame every `video` steps: walls, waves, both pulses, their
// recoveries, the absorbing trail, tracks, sensors and sources).
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

type W = [string, number, number, string, number, boolean?];
export default async function (cfg: { id: number; watch?: W[]; cav?: [string, number, number][]; steps?: number; every?: number; video?: number; g?: Record<string, number> }) {
  const rule = R.BUILTIN_RULES[cfg.id], N = rule.size?.width ?? 512;
  const l = await makeLab(rule, N, cfg.g ?? {}, 'initial');
  const S4 = l.layout.S * 4, rg = l.layout.reagents, pn = l.layout.paramNames, Rg = (n: string) => rg.indexOf(n);
  log(`${rule.name}, ${N}²`);
  const disc = (s: Float32Array, ox: number, oy: number, r: number, ri: number) => {
    let n = 0, sum = 0;
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) { n++; sum += s[((oy + y) * N + ox + x) * S4 + ri]; }
    return sum / n;
  };
  const watch = cfg.watch ?? [], on = watch.map(() => false), fires: number[][] = watch.map(() => []);
  const cav = cfg.cav ?? [], energy: string[][] = cav.map(() => []);
  const steps = cfg.steps ?? 20000, every = cfg.every ?? 50;
  const c = (r: number, g: number, b: number) => [r, g, b] as [number, number, number];
  const mix = [
    { ri: pn.indexOf('track'), lo: 0, hi: 12, color: c(255, 255, 255), param: true },
    { ri: Rg('b'), lo: 0, hi: 0.3, color: c(170, 170, 160) }, { ri: Rg('u'), lo: 0, hi: 0.4, abs: true, color: c(50, 120, 255) },
    { ri: Rg('r'), lo: 0, hi: 0.35, color: c(110, 35, 25) }, { ri: Rg('r2'), lo: 0, hi: 0.35, color: c(25, 90, 35) },
    { ri: Rg('e'), lo: 0, hi: 1, color: c(255, 80, 40) }, { ri: Rg('e2'), lo: 0, hi: 1, color: c(80, 255, 90) },
    { ri: Rg('h'), lo: 0, hi: 1, color: c(0, 160, 150) },
    { ri: pn.indexOf('det'), lo: 0, hi: 0.02, color: c(255, 0, 255), param: true }, { ri: pn.indexOf('gsrc'), lo: 0, hi: 0.3, color: c(255, 230, 0), param: true },
  ];
  let bad = false;
  for (let n = every; n <= steps; n += every) {
    await l.run(every);
    const { state: st } = await l.read();
    if (!Number.isFinite(st[((N >> 1) * N + (N >> 1)) * S4 + Rg('u')])) bad = true;
    watch.forEach(([, x, y, ri, r, low], j) => { const m = disc(st, x, y, r, Rg(ri)), v = low ? m < 0.12 : m > 0.3; if (v && !on[j]) fires[j].push(n); on[j] = v; });
    if (n % 250 === 0) cav.forEach(([, cx, cy], j) => {
      let e = 0;
      for (let y = cy - 60; y < cy + 60; y += 2) for (let x = cx - 140; x < cx + 140; x += 2) if (((x - cx) / 155) ** 2 + ((y - cy) / 64) ** 2 < 1) e += st[(y * N + x) * S4 + Rg('v')] ** 2;
      energy[j].push(`${n}:${e.toExponential(0)}`);
    });
    if (cfg.video && n % cfg.video === 0)
      await saveFrame(`video/f${String(n / cfg.video).padStart(5, '0')}.png`, l, { ri: Rg('b'), lo: 0, hi: 1, scale: 1, mix,
        caption: `step ${n}  red: pulse A  green: pulse B  blue: waves  teal: absorbing  magenta: sensors  yellow: sources` });
    if (bad) break;
  }
  watch.forEach(([name], j) => log(`${name}: ${fires[j].join(' ') || '-'}`));
  cav.forEach(([name], j) => log(`${name} energy: ${energy[j].filter((_, k) => k % 2 === 1).join(' ')}`));
  log(`SUMMARY${bad ? ' NaN!' : ''} ${watch.map(([name], j) => `${name} ${fires[j].length}x`).join(', ')}`);
  await saveFrame('last.png', l, { ri: Rg('b'), lo: 0, hi: 1, scale: 1, mix, caption: `step ${steps}` });
}
