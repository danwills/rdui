// A kept clip's interest, for the review page's sort and the worker's picks: sharp, varied structure (heterogeneity
// times sharpness, to a point), counting for less where the shapes hardly change (morph: lab/fuzz/morph.ts), as when
// the field only scrolls, or pulses without changing shape (Dan, 2026-12-01). Clips from before morph go without.
export const MORPH_FULL = 0.3;
export function interest(r: { het?: number; sharp?: number; morph?: number }) {
  const base = (r.het ?? 0) * Math.min((r.sharp ?? 0) / 0.2, 1.5);
  return r.morph === undefined ? base : base * Math.max(0.15, Math.min(1, r.morph / MORPH_FULL));
}
