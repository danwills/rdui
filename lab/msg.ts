// Messenger solitons (Dan: shoot one into a window to change it): a Gray-Scott spot (mu, mv) in a layer of its own,
// carried along by its own velocity (vx, vy: cells a step, x east, y down; advected with it, spread through it, faded
// where there's no spot), so it keeps its size and goes straight. Checks a lone spot's shape and speed over a trip.
//   node lab/run.mjs msg '{"v":0.02,"at":[2000,10000,20000],"set":{"Fm":0.03,"km":0.062}}'
import type { RuleDef } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

export const messengerRule = (o: Record<string, number>, v: number, ang: number): RuleDef => {
  const extra = { Du: 0.2, Dv: 0.1, Fm: 0.035, km: 0.066, Dq: 0.5, ...o };
  const seed = { type: 'circle' as const, cx: 0.25, cy: 0.5, r: 0.02 };
  return {
    name: 'messenger test', description: '', family: 'lab',
    reagents: ['mu', 'mv', 'vx', 'vy', 'pay'],
    params: [{ name: 'timestep', value: 1, min: 0.1, max: 1 }, ...Object.entries(extra).map(([name, value]) => ({ name, value, min: 0, max: 1000 }))],
    paintable: [],
    formula: `// in the spot (its velocity only means anything there)
float sp = smoothstep(0.02, 0.08, mv);
float ux = vx*sp;
float uy = -vy*sp;
delta_mu = (advect_mu(ux, uy) - mu)/timestep + Du*laplacian_mu - mu*mv*mv + Fm*(1.0 - mu);
delta_mv = (advect_mv(ux, uy) - mv)/timestep + Dv*laplacian_mv + mu*mv*mv - (Fm + km)*mv;
// its velocity: each cell takes the spot-weighted mean of itself and its neighbours (empty cells weigh nothing, so
// none dilute it; cells the spot moves into take it up), faded slowly where there's no spot
float W = mv + east_mv + west_mv + north_mv + south_mv + 1e-6;
float mx = (mv*vx + east_mv*east_vx + west_mv*west_vx + north_mv*north_vx + south_mv*south_vx)/W;
float my = (mv*vy + east_mv*east_vy + west_mv*west_vy + north_mv*north_vy + south_mv*south_vy)/W;
float on = smoothstep(0.0005, 0.005, W);
delta_vx = Dq*on*(mx - vx) - 0.01*(1.0 - on)*vx;
delta_vy = Dq*on*(my - vy) - 0.01*(1.0 - on)*vy;
delta_pay = 0.0;`,
    rest: [1, 0, 0, 0, 0],
    seed: [null, null, null, null, null],
    seedNoise: [0, 0, 0, 0, 0],
    initial: [
      { chem: 'mu', op: 'overwrite', fill: { type: 'constant', value: 1 }, shape: { type: 'everywhere' } },
      { chem: 'mu', op: 'overwrite', fill: { type: 'constant', value: 0.5 }, shape: seed },
      { chem: 'mv', op: 'overwrite', fill: { type: 'constant', value: 0.25 }, shape: seed },
      { chem: 'vx', op: 'overwrite', fill: { type: 'constant', value: v * Math.cos(ang) }, shape: seed },
      { chem: 'vy', op: 'overwrite', fill: { type: 'constant', value: v * Math.sin(ang) }, shape: seed },
    ],
    size: { width: 256, height: 256 },
    view: { reagent: 'mv', low: 0, high: 0.4, palette: 0, stepsPerFrame: 100 },
  } as unknown as RuleDef;
};

export default async function (cfg: { N?: number; at?: number[]; tag?: string; set?: Record<string, number>; v?: number; ang?: number; frames?: boolean }) {
  const N = cfg.N ?? 256, tag = cfg.tag ?? 'msg';
  const lab = await makeLab(messengerRule(cfg.set ?? {}, cfg.v ?? 0.02, ((cfg.ang ?? 0) * Math.PI) / 180), N, {}, 'initial');
  const S4 = lab.layout.S * 4, R = lab.layout.reagents, ix = (n: string) => R.indexOf(n), mv = ix('mv');
  // spots: blobs of mv > 0.1, their centres (the short way round from the first cell) and sizes
  const spots = (st: Float32Array) => {
    const seen = new Uint8Array(N * N), out: string[] = [];
    for (let s0 = 0; s0 < N * N; s0++) {
      if (seen[s0] || st[s0 * S4 + mv] < 0.1) continue;
      const q = [s0]; seen[s0] = 1; let n = 0, sx = 0, sy = 0, m = 0; const x0 = s0 % N, y0 = (s0 / N) | 0;
      while (q.length) {
        const i = q.pop()!, x = i % N, y = (i / N) | 0; n++; m += st[i * S4 + mv];
        let dx = x - x0, dy = y - y0; dx -= N * Math.round(dx / N); dy -= N * Math.round(dy / N); sx += dx; sy += dy;
        for (const j of [y * N + (x + 1) % N, y * N + (x + N - 1) % N, ((y + 1) % N) * N + x, ((y + N - 1) % N) * N + x]) if (!seen[j] && st[j * S4 + mv] >= 0.1) { seen[j] = 1; q.push(j); }
      }
      out.push(`(${(((x0 + sx / n) % N) + N) % N | 0},${(((y0 + sy / n) % N) + N) % N | 0}) ${n}c m${m.toFixed(1)}`);
    }
    return out.length > 6 ? `${out.length} spots: ${out.slice(0, 6).join('  ')} …` : `${out.length} spots: ${out.join('  ')}`;
  };
  let t = 0;
  for (const T of cfg.at ?? [2000, 10000, 20000]) {
    await lab.run(T - t); t = T;
    const st = (await lab.read()).state;
    let vmax = 0, vsum = 0, n = 0; for (let i = 0; i < N * N; i++) { const q = st[i * S4 + ix('vx')]; vmax = Math.max(vmax, q); if (st[i * S4 + mv] > 0.1) { vsum += q; n++; } }
    log(`${tag} t=${T}: ${spots(st)}  vx max ${vmax.toFixed(4)} in-spot mean ${(vsum / Math.max(n, 1)).toFixed(4)}`);
    if (cfg.frames) await saveFrame(`${tag}-${String(T).padStart(6, '0')}.png`, lab, { ri: mv, lo: 0, hi: 0.4, scale: 2, caption: `${tag} t=${T}` });
  }
}
