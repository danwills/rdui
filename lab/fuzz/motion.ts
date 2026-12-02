// How a clip moves, past morph (lab/fuzz/morph.ts), from its frames shrunk by lab/fuzz/flicker.ts's small() (Dan,
// 2026-12-02: penalise clips gone nearly still by their end, and soft waves that only oscillate):
// - endMove: the mean change per pixel over the last 10 frames, over the frames' spatial spread (~0 when still)
// - recur: how nearly the field comes back to a frame it had drifted away from: per base frame, its correlation with
//   later ones; once that has fallen under 0.5 (decorrelated), the best it reaches again. ~1 for a plain oscillation,
//   low for turbulence (it doesn't come back) and 0 for slow drift (it never decorrelates)
import { F } from './flicker';

const spread = (fs: Float32Array[]) => {
  let v = 0;
  for (const f of fs) { let m = 0, q = 0; for (const x of f) { m += x; q += x * x; } m /= f.length; v += q / f.length - m * m; }
  return Math.sqrt(v / fs.length);
};

export function endMove(fs: Float32Array[]): number {
  const n = fs.length, s = spread(fs);
  if (n < 12 || s < 1e-6) return 0;
  let d = 0;
  for (let p = 0; p < F * F; p++) d += Math.abs(fs[n - 1][p] - fs[n - 11][p]);
  return d / (F * F) / s;
}

export function recur(fs: Float32Array[]): number {
  const n = fs.length;
  if (n < 20) return 0;
  // each frame mean 0, norm 1
  const z = fs.map((f) => { let m = 0; for (const x of f) m += x; m /= f.length; const g = f.map((x) => x - m); let q = 0; for (const x of g) q += x * x; q = Math.sqrt(q); return q > 1e-9 ? g.map((x) => x / q) : g; });
  const bases = [0, Math.floor(n / 4), Math.floor(n / 2)];
  let sum = 0;
  for (const k of bases) {
    let gone = false, best = 0;
    for (let l = 1; k + l < n; l++) {
      let c = 0;
      for (let p = 0; p < F * F; p++) c += z[k][p] * z[k + l][p];
      if (!gone) { if (c < 0.5) gone = true; } else best = Math.max(best, c);
    }
    sum += best;
  }
  return sum / bases.length;
}
