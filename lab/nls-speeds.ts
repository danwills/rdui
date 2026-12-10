// How fast the Saturable Schrödinger soliton stamps can go (Dan: faster solitons in the stamp set): each starter
// soliton (phase 0, still) boosted to heading east at kick k (radians of phase per cell), run, and how far it went,
// how much power it kept and how its peak held up: a clean soliton keeps both.
//   node lab/run.mjs nls-speeds '{"ks":[0.15,0.3,0.5,0.7,1],"steps":1000}'
import * as R from '../src/rule';
import { STARTER_STAMPS, boostStamp } from '../src/stamps';
import { makeLab, log } from './lab';

export default async function (cfg: { ks?: number[]; steps?: number; N?: number }) {
  const N = cfg.N ?? 512, steps = cfg.steps ?? 1000;
  const bases = STARTER_STAMPS.filter((s) => /^nls-soliton(-\w+)?-0-still$/.test(s.id));
  for (const base of bases) {
    for (const k of cfg.ks ?? [0.15, 0.3, 0.5, 0.7, 1]) {
      const lab = await makeLab(R.SATURABLE_NLS, N);
      await lab.place(boostStamp(base, 0, k, 0, 'x', 'x'), N / 4, N / 2);
      const S4 = lab.layout.S * 4;
      const look = async () => {
        const st = (await lab.read()).state;
        let m = 0, mx = 0, peak = 0;
        for (let i = 0; i < N * N; i++) { const I = st[i * S4] ** 2 + st[i * S4 + 1] ** 2; m += I; peak = Math.max(peak, I); mx += I * (i % N); }
        return { m, x: mx / m, peak };
      };
      const a = await look();
      await lab.run(steps);
      const b = await look();
      log(`${base.id.replace('-0-still', '')} k ${k}: ${((b.x - a.x) / steps).toFixed(4)} cells/step, power ${(b.m / a.m).toFixed(3)}, peak ${(b.peak / a.peak).toFixed(3)}`);
    }
  }
}
