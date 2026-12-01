// How much a clip's shapes change, apart from sliding along (Dan, 2026-12-01: fields that just scroll, or keep
// their shape while they fluctuate, count for less). Two frames, shrunk to 64x64 greys, are compared at every
// wrap-around shift: morph is 1 minus the best correlation (brightness and contrast normalised away), so ~0 for
// a still, scrolling or pulsing field, toward 1 for one whose shapes come and go. Used by lab/fuzz.ts on its clips,
// and from the clips' mp4s by lab/fuzz-morph.mjs for the older ones.
export const M = 64;

/** An N x N image's pixels (`stride` bytes each, all of the first 3 summed) shrunk to M x M, mean 0 and norm 1. */
export function grey(px: ArrayLike<number>, N: number, stride = 4): Float32Array {
  const out = new Float32Array(M * M), b = N / M;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = (y * N + x) * stride;
    out[Math.floor(y / b) * M + Math.floor(x / b)] += px[i] + (stride >= 3 ? px[i + 1] + px[i + 2] : 0);
  }
  // blurred a little, so a slide by part of a cell still lines up
  for (let pass = 0; pass < 2; pass++) {
    const t = out.slice();
    for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
      const at = (dx: number, dy: number) => t[((y + dy + M) % M) * M + ((x + dx + M) % M)];
      out[y * M + x] = (4 * at(0, 0) + 2 * (at(1, 0) + at(-1, 0) + at(0, 1) + at(0, -1)) + at(1, 1) + at(-1, 1) + at(1, -1) + at(-1, -1)) / 16;
    }
  }
  let m = 0;
  for (const v of out) m += v;
  m /= M * M;
  let n = 0;
  for (let i = 0; i < M * M; i++) { out[i] -= m; n += out[i] * out[i]; }
  n = Math.sqrt(n);
  if (n > 1e-9) for (let i = 0; i < M * M; i++) out[i] /= n;
  return out;
}

/** 1 - the best correlation of a and b over every wrap-around shift (both from grey()); 0 when either is flat. */
export function morph(a: Float32Array, b: Float32Array): number {
  if (!a.some((v) => v) || !b.some((v) => v)) return 0;
  let best = -1, bx = 0, by = 0;
  for (let dy = 0; dy < M; dy++) for (let dx = 0; dx < M; dx++) {
    let s = 0;
    for (let y = 0; y < M; y++) {
      const ra = y * M, rb = ((y + dy) % M) * M;
      for (let x = 0; x < M; x++) s += a[ra + x] * b[rb + ((x + dx) % M)];
    }
    if (s > best) { best = s; bx = dx; by = dy; }
  }
  // then to a quarter of a cell round the best (b sampled bilinearly, and its norm put back)
  const B = (x: number, y: number) => b[(((y % M) + M) % M) * M + (((x % M) + M) % M)];
  for (let fy = -0.75; fy <= 0.75; fy += 0.25) for (let fx = -0.75; fx <= 0.75; fx += 0.25) {
    if (!fx && !fy) continue;
    const ox = bx + fx, oy = by + fy, ix = Math.floor(ox), iy = Math.floor(oy), tx = ox - ix, ty = oy - iy;
    let s = 0, n = 0;
    for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
      const v = (1 - ty) * ((1 - tx) * B(x + ix, y + iy) + tx * B(x + ix + 1, y + iy)) + ty * ((1 - tx) * B(x + ix, y + iy + 1) + tx * B(x + ix + 1, y + iy + 1));
      s += a[y * M + x] * v; n += v * v;
    }
    if (n > 1e-12 && s / Math.sqrt(n) > best) best = s / Math.sqrt(n);
  }
  return Math.max(0, Math.min(1, 1 - best));
}
