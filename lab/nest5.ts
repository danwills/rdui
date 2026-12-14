// Nested bubbles 5 (draggable windows) checks: the rule as in the app; at push.at, the window under (x, y) is given a
// velocity (its momentum set to one × v, as Push sets it); logs each window's centre (blobs found by flood fill)
//   node lab/run.mjs nest5 '{"push":{"at":45000,"x":261,"y":253,"vx":0.003,"vy":0},"at":[45000,55000,70000]}'
import { NESTED_BUBBLES_5 } from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

export default async function (cfg: { N?: number; at?: number[]; tag?: string; set?: Record<string, number>; push?: { at: number; x: number; y: number; vx: number; vy: number; to?: [number, number]; empty?: boolean; size?: number; die?: boolean }; probe?: [number, number, number]; mem?: [number, number][] }) {
  const N = cfg.N ?? NESTED_BUBBLES_5.size!.width, tag = cfg.tag ?? 'n5', o = cfg.set ?? {};
  const lab = await makeLab({ ...NESTED_BUBBLES_5, params: NESTED_BUBBLES_5.params.map((q) => (q.name in o ? { ...q, value: o[q.name] } : q)) }, N, {}, 'initial');
  const S4 = lab.layout.S * 4, R = lab.layout.reagents, ix = (n: string) => R.indexOf(n);
  const [b1, b2, b3, one, px, py] = ['b1', 'b2', 'b3', 'one', 'px', 'py'].map(ix);
  const blobs = (st: Float32Array) => {
    const seen = new Uint8Array(N * N), out: string[] = [];
    for (let s0 = 0; s0 < N * N; s0++) {
      if (seen[s0] || st[s0 * S4 + b1] < 0.12) continue;
      const q = [s0]; seen[s0] = 1; let n = 0, sx = 0, sy = 0;
      while (q.length) { const i = q.pop()!; n++; sx += i % N; sy += (i / N) | 0; const x = i % N, y = (i / N) | 0;
        for (const j of [y * N + (x + 1) % N, y * N + (x + N - 1) % N, ((y + 1) % N) * N + x, ((y + N - 1) % N) * N + x]) if (!seen[j] && st[j * S4 + b1] >= 0.12) { seen[j] = 1; q.push(j); } }
      if (n > 200) {
        // its sub-bubbles: b2 blobs (over 15 cells) inside it
        const mine = new Uint8Array(N * N), q2 = [s0]; mine[s0] = 1;
        while (q2.length) { const i = q2.pop()!; const x = i % N, y = (i / N) | 0;
          for (const j of [y * N + (x + 1) % N, y * N + (x + N - 1) % N, ((y + 1) % N) * N + x, ((y + N - 1) % N) * N + x]) if (!mine[j] && st[j * S4 + b1] >= 0.12) { mine[j] = 1; q2.push(j); } }
        const seen2 = new Uint8Array(N * N); let subs = 0, small = 0, mb2 = 0; for (let k = 0; k < N * N; k++) if (mine[k]) mb2 = Math.max(mb2, st[k * S4 + b2]);
        for (let k = 0; k < N * N; k++) {
          if (!mine[k] || seen2[k] || st[k * S4 + b2] < 0.12) continue;
          const q3 = [k]; seen2[k] = 1; let m = 0;
          while (q3.length) { const i = q3.pop()!; m++; const x = i % N, y = (i / N) | 0;
            for (const j of [y * N + (x + 1) % N, y * N + (x + N - 1) % N, ((y + 1) % N) * N + x, ((y + N - 1) % N) * N + x]) if (mine[j] && !seen2[j] && st[j * S4 + b2] >= 0.12) { seen2[j] = 1; q3.push(j); } }
          if (m > 15) subs++; else if (m > 0) small++;
        }
        out.push(`(${(sx / n).toFixed(0)},${(sy / n).toFixed(0)}) ${n} sub ${subs} (small ${small}, max b2 ${mb2.toFixed(2)})`);
      }
    }
    return out.join('  ');
  };
  let t = 0;
  for (const T of cfg.at ?? [45000, 60000]) {
    if (cfg.push && t < cfg.push.at && T >= cfg.push.at) {
      await lab.run(cfg.push.at - t); t = cfg.push.at;
      const { state } = await lab.read(), seen = new Uint8Array(N * N), q = [cfg.push.y * N + cfg.push.x];
      // the whole window under the point (as a long drag over it would)
      let n = 0;
      while (q.length) { const i = q.pop()!; if (seen[i] || state[i * S4 + b1] < 0.05) continue; seen[i] = 1; n++;
        if (cfg.push.die) state[i * S4 + ix('die')] = state[i * S4 + one] * 0.001;
        else if (cfg.push.size) state[i * S4 + ix('ms')] = state[i * S4 + one] * cfg.push.size;
        else if (cfg.push.empty) { state[i * S4 + ix('a2')] = 1; state[i * S4 + ix('b2')] = 0; if (Math.hypot(i % N - cfg.push.x, ((i / N) | 0) - cfg.push.y) < 5) { state[i * S4 + ix('a3')] = 0.5; state[i * S4 + ix('b3')] = 0.5 * Math.random(); } }
        else if (cfg.push.to) { state[i * S4 + ix('tx')] = state[i * S4 + one] * cfg.push.to[0]; state[i * S4 + ix('ty')] = state[i * S4 + one] * cfg.push.to[1]; }
        else { state[i * S4 + px] = state[i * S4 + one] * cfg.push.vx; state[i * S4 + py] = state[i * S4 + one] * cfg.push.vy; }
        const x = i % N, y = (i / N) | 0; q.push(y * N + (x + 1) % N, y * N + (x + N - 1) % N, ((y + 1) % N) * N + x, ((y + N - 1) % N) * N + x); }
      lab.sim.writeRegion(0, 0, N, N, undefined, state);
      log(`${tag} pushed ${n} cells at ${t}`);
    }
    await lab.run(T - t); t = T;
    const st = (await lab.read()).state;
    log(`${tag} t=${T}: ${blobs(st)}`);
    { let mb3 = 0, ms = 0, mn = 0; for (let y = Math.round(N * 0.21); y < Math.round(N * 0.29); y++) for (let x = Math.round(N * 0.68); x < Math.round(N * 0.76); x++) { const i = (y * N + x) * S4; mb3 = Math.max(mb3, st[i + ix('b3')]); ms = Math.max(ms, st[i + ix('s')]); mn = Math.max(mn, st[i + ix('n')]); } log(`  square: max b3 ${mb3.toFixed(3)} s ${ms.toFixed(3)} n ${mn.toFixed(2)}`); }
    if (cfg.mem) for (const [x, y] of cfg.mem) { const i = (y * N + x) * S4, o = Math.max(st[i + ix('one')], 1e-9); log(`  mem (${x},${y}): b1 ${st[i + b1].toFixed(2)} centre (${(st[i + ix('ox')] / o).toFixed(1)}, ${(st[i + ix('oy')] / o).toFixed(1)}) target (${(st[i + ix('tx')] / o).toFixed(1)}, ${(st[i + ix('ty')] / o).toFixed(1)}) one ${o.toExponential(2)}`); }
    if (cfg.probe) { const [x, y0, y1] = cfg.probe; log('b1 ' + Array.from({ length: y1 - y0 + 1 }, (_, k) => st[((y0 + k) * N + x) * S4 + b1].toFixed(2)).join(' ')); log('ea/one ' + Array.from({ length: y1 - y0 + 1 }, (_, k) => { const i = ((y0 + k) * N + x) * S4; return (st[i + ix('ea')] / Math.max(st[i + one], 1e-6)).toFixed(2); }).join(' ')); }
    await saveFrame(`${tag}-${String(T).padStart(6, '0')}.png`, lab, {
      ri: b2, lo: 0, hi: 0.4, scale: 1, caption: `${tag} t=${T}`,
      mix: [{ ri: b1, lo: 0.1, hi: 0.4, color: [170, 110, 40] }, { ri: b2, lo: 0.1, hi: 0.4, color: [50, 90, 190] }, { ri: b3, lo: 0.1, hi: 0.4, color: [60, 200, 60] }, { ri: ix('pop'), lo: 0, hi: 0.3, color: [150, 200, 255] }],
    });
  }
  log(`${tag} done`);
}
