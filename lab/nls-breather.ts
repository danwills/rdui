// Breathing Schrödinger solitons (Dan: a soliton that oscillates in shape, really two together): candidate recipes,
// each a starter soliton with a second one added on the same spot (a smaller or bigger starter, at some amplitude) or
// itself scaled up, run, and its peak intensity followed: how deep the breathing is early and late, its period, and the
// power kept (what a breather sheds as ripples). A good one breathes deep, slowly enough to watch, for long.
//   node lab/run.mjs nls-breather '{"steps":12000}'
import * as R from '../src/rule';
import { addStamps, solitonSizes } from '../src/stamps';
import { makeLab, log } from './lab';

export default async function (cfg: { steps?: number; every?: number; N?: number; only?: string[] }) {
  const N = cfg.N ?? 256, steps = cfg.steps ?? 12000, every = cfg.every ?? 20;
  const sizes = solitonSizes();
  const names = sizes.map((s) => s.label);
  log(`sizes, lightest first: ${names.join(', ')}`);
  const recipes: { name: string; parts: { i: number; scale: number }[] }[] = [];
  for (let i = 0; i < sizes.length; i++) {
    for (const f of [1.2, 1.4]) recipes.push({ name: `${names[i]} ×${f}`, parts: [{ i, scale: f }] });
    for (let j = 0; j < sizes.length; j++) if (j !== i) for (const a of [0.5, 1]) recipes.push({ name: `${names[i]} + ${names[j]}×${a}`, parts: [{ i, scale: 1 }, { i: j, scale: a }] });
  }
  for (const r of recipes.filter((r) => !cfg.only || cfg.only.includes(r.name))) {
    const lab = await makeLab(R.SATURABLE_NLS, N);
    const st0 = addStamps(r.parts.map((p) => ({ stamp: sizes[p.i].stamp, dx: 0, dy: 0, scale: p.scale })), 'b', r.name);
    await lab.place(st0, N / 2, N / 2);
    const S4 = lab.layout.S * 4;
    const look = async () => {
      const st = (await lab.read()).state;
      let m = 0, peak = 0, r2 = 0;
      for (let i = 0; i < N * N; i++) {
        const I = st[i * S4] ** 2 + st[i * S4 + 1] ** 2, x = (i % N) - N / 2, y = Math.floor(i / N) - N / 2;
        m += I; peak = Math.max(peak, I);
        if (x * x + y * y < 400) r2 += I;
      }
      return { m, peak, core: r2 };
    };
    const a = await look();
    const peaks: number[] = [];
    for (let t = 0; t < steps; t += every) { await lab.run(every); peaks.push((await look()).peak); }
    const b = await look();
    // depth: (max − min)/mean over a window; period from the peaks' local maxima
    const depth = (w: number[]) => { const mx = Math.max(...w), mn = Math.min(...w), mean = w.reduce((s, v) => s + v, 0) / w.length; return (mx - mn) / mean; };
    const third = Math.floor(peaks.length / 3);
    const maxima: number[] = [];
    for (let i = 1; i < peaks.length - 1; i++) if (peaks[i] > peaks[i - 1] && peaks[i] >= peaks[i + 1]) maxima.push(i);
    const gaps = maxima.slice(1).map((v, i) => (v - maxima[i]) * every);
    const period = gaps.length ? gaps.sort((x, y) => x - y)[Math.floor(gaps.length / 2)] : NaN;
    log(`${r.name}: depth early ${depth(peaks.slice(0, third)).toFixed(2)}, late ${depth(peaks.slice(-third)).toFixed(2)}, period ~${period} steps, power in core ${(b.core / a.core).toFixed(2)}, total ${(b.m / a.m).toFixed(3)}`);
    lab.sim.destroy();
  }
}
