// A kept clip's interest, for the review page's sort and the worker's picks: sharp, varied structure (heterogeneity
// times sharpness, to a point), counting for less where the shapes hardly change (morph: lab/fuzz/morph.ts), as when
// the field only scrolls, or pulses without changing shape (Dan, 2026-12-01). Clips from before morph go without.
// And for less the more of the frame flickers (lab/fuzz/flicker.ts; Dan, 2026-12-02: a little's fine, especially in
// places, the whole frame changing heaps every frame a red flag): barely at a tenth, by half at a third; lab/fuzz.ts
// rejects them over FLICKER.
// And (lab/fuzz/motion.ts; Dan, 2026-12-02) for less when nearly still by its end (endMove under 0.1: he liked 12% of
// those under 0.02 he'd rated, 30-41% over 0.05), and when it only oscillates (recur over 0.7, to half by 0.95; he
// liked 43% at 0.3-0.7, 14% over 0.95), soft ones (low sharpness: his soft waves) to a fifth.
export const MORPH_FULL = 0.3, FLICKER = 0.5, END_FULL = 0.1;
type Measures = { het?: number; sharp?: number; morph?: number; flicker?: number; endMove?: number; recur?: number };
export function interest(r: Measures) {
  const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
  const soft = clamp((0.3 - (r.sharp ?? 0.3)) / 0.15, 0, 1);
  const base = (r.het ?? 0) * Math.min((r.sharp ?? 0) / 0.2, 1.5) * Math.max(0.1, 1 - ((r.flicker ?? 0) / FLICKER) ** 2)
    * (r.endMove === undefined ? 1 : clamp(r.endMove / END_FULL, 0.3, 1))
    * (r.recur === undefined ? 1 : 1 - (0.5 + 0.3 * soft) * clamp((r.recur - 0.7) / 0.25, 0, 1));
  return r.morph === undefined ? base : base * Math.max(0.15, Math.min(1, r.morph / MORPH_FULL));
}
/** A db entry's interest with the measures worked out since for older clips (extra.json's morph, flicker, motion). */
export function interestOf(e: Measures, x?: Measures) {
  return interest({ het: e.het ?? x?.het, sharp: e.sharp ?? x?.sharp, morph: e.morph ?? x?.morph, flicker: e.flicker ?? x?.flicker, endMove: e.endMove ?? x?.endMove, recur: e.recur ?? x?.recur });
}

// Aliased (Dan, 2026-12-02: aliasy fronts): its detail mostly at the grid's own scale, a numerical instability held
// in by a clamp or a tanh (f8632's family: conserve on nova 2's clamp). lab/fuzz.ts measures alias on the state
// (rejecting over ALIAS); older clips have it from their mp4s (lab/fuzz-alias.mjs, in extra.json), which read lower.
export const ALIAS = 0.15, ALIAS_CLIP = 0.2;
export function aliased(e: { alias?: number }, clip?: number) {
  return e.alias !== undefined ? e.alias > ALIAS : clip !== undefined && clip > ALIAS_CLIP;
}
