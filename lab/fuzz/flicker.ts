// How much of a clip flickers (Dan, 2026-12-02: a little is fine, especially in places, but the whole frame changing
// heaps every frame is a red flag). Frames shrunk to 64x64 greys (small flickering bits blur away); per pixel, its
// frame-to-frame second difference's energy over what independent frames would give (6x the frames' variance), ~0
// for smooth motion, ~1 for noise; flicker is the fraction of pixels over FLICKY. Used by lab/fuzz.ts on its clips and
// by lab/fuzz-flicker.mjs on the older ones' mp4s.
export const F = 64, FLICKY = 0.25;

/** An N x N image's brightness (`stride` bytes a pixel, the first 3 summed) shrunk to F x F, 0-1. */
export function small(px: ArrayLike<number>, N: number, stride = 4): Float32Array {
  const out = new Float32Array(F * F), b = N / F, k = 1 / (b * b * (stride >= 3 ? 765 : 255));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = (y * N + x) * stride;
    out[Math.floor(y / b) * F + Math.floor(x / b)] += (px[i] + (stride >= 3 ? px[i + 1] + px[i + 2] : 0)) * k;
  }
  return out;
}

/** The fraction of pixels flickering, over consecutive frames from small(). */
export function flicker(fs: Float32Array[]): number {
  if (fs.length < 3) return 0;
  let v = 0;
  for (const f of fs) { let m = 0, q = 0; for (const x of f) { m += x; q += x * x; } m /= f.length; v += q / f.length - m * m; }
  v /= fs.length;
  if (v < 1e-8) return 0;
  let n = 0;
  for (let p = 0; p < F * F; p++) {
    let e = 0;
    for (let i = 1; i < fs.length - 1; i++) e += (fs[i + 1][p] - 2 * fs[i][p] + fs[i - 1][p]) ** 2;
    if (e / (fs.length - 2) / (6 * v) > FLICKY) n++;
  }
  return n / (F * F);
}
