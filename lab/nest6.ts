// Nested bubbles 6 (messengers) checks: the rule as in the app; at shots.at, messengers fired (as the Messenger tool
// fires them: a disc of the rule's set values, velocity speed along ang (degrees, y down), payload pay); logs each
// window's centre, and the memory at given cells (centre, target, squareness)
//   node lab/run.mjs nest6 '{"at":[40000,60000],"shots":{"at":40000,"list":[[20,84,0,40]]},"mem":[[77,84]]}'
import { NESTED_BUBBLES_6 } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

export default async function (cfg: { N?: number; at?: number[]; tag?: string; set?: Record<string, number>; shots?: { at: number; list: [number, number, number, number][] }; mem?: [number, number][]; probe?: [number, number][] }) {
  const rule = NESTED_BUBBLES_6, N = cfg.N ?? rule.size!.width, tag = cfg.tag ?? 'n6', o = cfg.set ?? {}, M = rule.messenger!;
  const lab = await makeLab({ ...rule, params: rule.params.map((q) => (q.name in o ? { ...q, value: o[q.name] } : q)) }, N, {}, 'initial');
  const S4 = lab.layout.S * 4, R = lab.layout.reagents, ix = (n: string) => R.indexOf(n);
  const [b1, b2, b3, mv] = ['b1', 'b2', 'b3', 'mv'].map(ix);
  const blobs = (st: Float32Array, ri: number, lo: number, min: number) => {
    const seen = new Uint8Array(N * N), out: string[] = [];
    for (let s0 = 0; s0 < N * N; s0++) {
      if (seen[s0] || st[s0 * S4 + ri] < lo) continue;
      const q = [s0]; seen[s0] = 1; let n = 0, sx = 0, sy = 0; const x0 = s0 % N, y0 = (s0 / N) | 0;
      while (q.length) { const i = q.pop()!; n++; const x = i % N, y = (i / N) | 0;
        let dx = x - x0, dy = y - y0; dx -= N * Math.round(dx / N); dy -= N * Math.round(dy / N); sx += dx; sy += dy;
        for (const j of [y * N + (x + 1) % N, y * N + (x + N - 1) % N, ((y + 1) % N) * N + x, ((y + N - 1) % N) * N + x]) if (!seen[j] && st[j * S4 + ri] >= lo) { seen[j] = 1; q.push(j); } }
      if (n >= min) out.push(`(${((x0 + sx / n + N) % N).toFixed(0)},${((y0 + sy / n + N) % N).toFixed(0)}) ${n}`);
    }
    return out.join('  ');
  };
  let t = 0;
  for (const T of cfg.at ?? [40000, 60000]) {
    if (cfg.shots && t < cfg.shots.at && T >= cfg.shots.at) {
      await lab.run(cfg.shots.at - t); t = cfg.shots.at;
      const { state } = await lab.read();
      for (const [cx, cy, ang, pay] of cfg.shots.list) {
        const a = (ang * Math.PI) / 180;
        for (let v = -M.r; v <= M.r; v++) for (let u = -M.r; u <= M.r; u++) {
          if (u * u + v * v > M.r * M.r) continue;
          const i = (((cy + v) % N + N) % N) * N + (((cx + u) % N + N) % N);
          for (const [r, val] of M.set) state[i * S4 + ix(r)] = val;
          state[i * S4 + ix(M.vx)] = M.speed * Math.cos(a); state[i * S4 + ix(M.vy)] = M.speed * Math.sin(a); state[i * S4 + ix(M.pay)] = pay;
        }
      }
      lab.sim.writeRegion(0, 0, N, N, undefined, state);
      log(`${tag} fired ${cfg.shots.list.length} at ${t}`);
    }
    await lab.run(T - t); t = T;
    const st = (await lab.read()).state;
    log(`${tag} t=${T}: windows ${blobs(st, b1, 0.12, 200)}  | messengers ${blobs(st, mv, 0.1, 5)}`);
    let dye = 0; for (let i = 0; i < N * N; i++) if (st[i * S4 + mv] < -0.004) dye++;
    log(`  dye cells ${dye}`);
    if (cfg.mem) for (const [x, y] of cfg.mem) { const i = (y * N + x) * S4, w = Math.max(st[i + ix('one')], 1e-9); log(`  mem (${x},${y}): b1 ${st[i + b1].toFixed(2)} centre (${(st[i + ix('ox')] / w).toFixed(1)}, ${(st[i + ix('oy')] / w).toFixed(1)}) target (${(st[i + ix('tx')] / w).toFixed(1)}, ${(st[i + ix('ty')] / w).toFixed(1)}) square ${(st[i + ix('mn')] / w).toFixed(2)} die ${(st[i + ix('die')] / w).toFixed(3)}`); }
    if (cfg.probe) for (const [x, y] of cfg.probe) { const i = (y * N + x) * S4; log(`  probe (${x},${y}): ` + ['b1', 'b2', 'mu', 'mv', 'vx', 'vy', 'pay', 'one'].map((r) => `${r} ${st[i + ix(r)].toFixed(4)}`).join(' ')); }
    await saveFrame(`${tag}-${String(T).padStart(6, '0')}.png`, lab, {
      ri: b2, lo: 0, hi: 0.4, scale: 2, caption: `${tag} t=${T}`,
      mix: [{ ri: b1, lo: 0.1, hi: 0.4, color: [170, 110, 40] }, { ri: b2, lo: 0.1, hi: 0.4, color: [50, 90, 190] }, { ri: b3, lo: 0.1, hi: 0.4, color: [60, 200, 60] }, { ri: mv, lo: 0, hi: 0.3, color: [230, 50, 180] }],
    });
  }
  log(`${tag} done`);
}
