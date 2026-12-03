// How alike two kept clips are, to pre-classify the unrated by the rated (Dan, 2026-12-03: many very similar clips).
// Each clip: a texture print of its still (the radially binned power spectrum of a 64×64 grey version, normalised:
// the same at any rotation, place or colouring), the lab's measures of its motion, and its genes (family, operators).
import { spawnSync } from 'node:child_process';

export const S = 64;
const BINS = [1, 2, 3, 4, 6, 8, 11, 16, 22, 32];

/** A still's grey 64×64, by ffmpeg. */
export function grey(jpg: string): Float32Array | null {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', jpg, '-vf', `scale=${S}:${S}:flags=area,format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 20 });
  if (r.status !== 0 || r.stdout.length < S * S) return null;
  return Float32Array.from(r.stdout.subarray(0, S * S), (x) => x / 255);
}

// an in-place radix-2 FFT of n complex values
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
}

/** The texture print: log of each radial band's share of the power (mean removed), and the edge density. */
export function print(g: Float32Array): number[] {
  let m = 0;
  for (const x of g) m += x;
  m /= g.length;
  const re = new Float64Array(S * S), im = new Float64Array(S * S);
  for (let i = 0; i < S * S; i++) re[i] = g[i] - m;
  const row = (k: number) => [re.subarray(k * S, k * S + S), im.subarray(k * S, k * S + S)] as const;
  for (let y = 0; y < S; y++) { const [a, b] = row(y); fft(a, b); }
  const cr = new Float64Array(S), ci = new Float64Array(S);
  for (let x = 0; x < S; x++) {
    for (let y = 0; y < S; y++) { cr[y] = re[y * S + x]; ci[y] = im[y * S + x]; }
    fft(cr, ci);
    for (let y = 0; y < S; y++) { re[y * S + x] = cr[y]; im[y * S + x] = ci[y]; }
  }
  const band = new Float64Array(BINS.length);
  let tot = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const kx = x < S / 2 ? x : x - S, ky = y < S / 2 ? y : y - S, r = Math.hypot(kx, ky);
    if (r < 0.5 || r > 32) continue;
    let b = BINS.findIndex((e) => r <= e);
    if (b < 0) b = BINS.length - 1;
    const p = re[y * S + x] ** 2 + im[y * S + x] ** 2;
    band[b] += p; tot += p;
  }
  let e = 0, v = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const i = y * S + x; e += Math.abs(g[i] - g[y * S + ((x + 1) % S)]) + Math.abs(g[i] - g[((y + 1) % S) * S + x]); v += (g[i] - m) ** 2; }
  return [...Array.from(band, (p) => Math.log((p + 1e-9) / (tot + 1e-9))), Math.log(e / (S * S) / (Math.sqrt(v / (S * S)) + 1e-6) + 1e-3)];
}

type E = { genome: { kin: string; x?: { a?: string; b?: string }; tr: Record<string, { op: string }>; mods: { op: string }[]; fl?: unknown }; kind?: string; sharp?: number; het?: number; morph?: number; recur?: number; endMove?: number; flicker?: number; spf?: number };
/** A clip's numbers: its print, then its motion (each made comparable: logs where they span decades). */
export function vec(e: E, x: Record<string, number> | undefined, pr: number[]): number[] {
  const g = (k: keyof E & string) => ((e as Record<string, unknown>)[k] as number | undefined) ?? x?.[k];
  const lg = (v: number | undefined, d: number) => Math.log((v ?? d) + 0.01);
  return [...pr, lg(g('sharp'), 0.2), lg(g('het'), 0.1), lg(g('morph'), 0.2), g('recur') ?? 0.3, lg(g('endMove'), 0.3), g('flicker') ?? 0, lg(g('spf'), 20),
    e.kind === 'turbulent' ? 1 : 0, e.kind === 'static' ? 1 : 0];
}
/** Genes in common, 0-1 apart: the family counts most, then the operators and modifiers. */
export function geneGap(a: E['genome'], b: E['genome']) {
  const fam = (g: E['genome']) => (g.kin === 'hybrid' ? `${g.x?.a}+${g.x?.b}` : g.kin);
  const bag = (g: E['genome']) => new Set([...Object.values(g.tr).map((t) => t.op), ...g.mods.map((m) => m.op), ...(g.fl ? ['fluid'] : [])]);
  const A = bag(a), B = bag(b), u = new Set([...A, ...B]);
  let common = 0;
  for (const k of u) if (A.has(k) && B.has(k)) common++;
  return 0.6 * (fam(a) === fam(b) ? 0 : 1) + 0.4 * (1 - common / Math.max(1, u.size));
}
