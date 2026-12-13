// What Gray-Scott's "bubbles" preset (F 0.098, k 0.0555) grows from its usual start, for lab/nest.ts
//   node lab/run.mjs nest-gs '{"N":512,"at":[1000,4000,10000]}'
import { GRAY_SCOTT } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

export default async function (cfg: { N?: number; at?: number[]; F?: number; k?: number; tag?: string }) {
  const N = cfg.N ?? 512, tag = cfg.tag ?? 'gs';
  const lab = await makeLab(GRAY_SCOTT, N, { F: cfg.F ?? 0.098, k: cfg.k ?? 0.0555 }, 'initial');
  let t = 0;
  for (const T of cfg.at ?? [1000, 4000, 10000]) {
    await lab.run(T - t); t = T;
    const st = (await lab.read()).state, S4 = lab.layout.S * 4;
    const hist = [0, 0, 0, 0, 0];
    for (let i = 0; i < N * N; i++) hist[Math.min(4, Math.floor(st[i * S4 + 1] / 0.1))]++;
    log(`${tag} t=${T}: b histogram (0.1 bins) ${hist.map((h) => (100 * h / N / N).toFixed(0) + '%').join(' ')}`);
    await saveFrame(`${tag}-${String(T).padStart(6, '0')}.png`, lab, { ri: 1, lo: 0, hi: 0.45, scale: 1, caption: `${tag} t=${T}` });
  }
}
