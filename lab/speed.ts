// node lab/run.mjs speed '{"ids":[0,122]}': wall-clock ms per step for builtins at their own size (sim.step in 250-step batches).
// For choosing a new rule's steps/frame: the phone (Adreno 730, the app's grid halved) takes ~0.2-0.4x these desktop
// lab times per step, ~0.7x for pressure-solve/FFT rules (measured 2026-11-28).
import * as R from '../src/rule';
import { makeLab, log } from './lab';
export default async function (cfg: { ids: number[]; steps?: number }) {
  for (const id of cfg.ids) {
    const r = R.BUILTIN_RULES[id], N = r.size?.width ?? 512;
    const l = await makeLab(r, N, {}, 'initial');
    await l.run(200);
    await l.read();
    const n = cfg.steps ?? 4000, t0 = performance.now();
    await l.run(n);
    await l.read();
    log(`${id}\t${N}\t${((performance.now() - t0) / n).toFixed(4)} ms/step\t${r.name}`);
  }
}
