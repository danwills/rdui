// node lab/run.mjs gj-through '{"pin":2,"doorR":14}'
// How much of the outside wave gets into Gap junction (builtin 122)'s ring. Variants: reflecting walls (pin: the wave
// pinned where there's b, as in u-cavity.ts, instead of soaked up), a wider door (doorR, the track widened to cover it),
// a stronger source (emit), v2 (Gap junction 2 as it is), and noRing (no wall at all: the reference). Reports the wave energy inside the ring
// (u² + v²/c2 within r 70 of its centre), averaged over each 500 steps, and when the door's open.
import * as R from '../src/rule';
import { makeLab, saveFrame, log } from './lab';

export default async function (cfg: { v2?: boolean; pin?: number; doorR?: number; emit?: number; noRing?: boolean; steps?: number; tag?: string; g?: Record<string, number> }) {
  const N = 512, dr = cfg.doorR ?? 10, pin = cfg.pin ?? 0;
  const base = cfg.v2 ? R.GAP_JUNCTION_2 : R.GAP_JUNCTION;
  const init = base.initial!.flatMap((o): R.Overlay[] => {
    const c = o.shape.type === 'circle' ? o.shape : null;
    const at = (x: number, y: number, r: number) => c && Math.abs(c.cx * 512 - x) < 0.5 && Math.abs(c.cy * 512 - y) < 0.5 && Math.abs(c.r * 512 - r) < 0.5;
    if (cfg.noRing && (at(300, 256, 83) || at(220, 256, 10)) && ['k', 'a', 'b', 'doorm'].includes(o.chem)) return [];
    if (at(220, 256, 10)) return [{ ...o, shape: { ...c!, r: dr / 512 } }];
    if (o.chem === 'track' && at(300, 256, 91)) return [{ ...o, shape: { ...c!, r: (81 + dr) / 512 } }];
    if (o.chem === 'track' && at(300, 256, 69)) return [{ ...o, shape: { ...c!, r: (79 - dr) / 512 } }];
    if (o.chem === 'emit' && cfg.emit) return [{ ...o, fill: { type: 'constant' as const, value: cfg.emit } }];
    return [o];
  });
  const rule: R.RuleDef = {
    ...base,
    params: [...base.params, { name: 'pin', value: pin, min: 0, max: 50 }],
    formula: base.formula.replaceAll('(c2*laplacian_u + emit*sin(omega*clock))', '(c2*laplacian_u - pin*b*u + emit*sin(omega*clock))'),
    initial: init,
  };
  const l = await makeLab(rule, N, { pin, ...(pin ? { wall: 0 } : {}), ...cfg.g }, 'initial');
  const S4 = l.layout.S * 4, rg = l.layout.reagents, ib = rg.indexOf('b'), iu = rg.indexOf('u'), iv = rg.indexOf('v'), ie = rg.indexOf('e');
  const c2 = 0.3;
  let acc = 0, accN = 0, openAcc = 0, openN = 0, shutAcc = 0, shutN = 0;
  const steps = cfg.steps ?? 8000;
  for (let n = 50; n <= steps; n += 50) {
    await l.run(50);
    const { state: s } = await l.read();
    let e = 0, db = 0, dn = 0;
    for (let y = 186; y < 326; y += 2) for (let x = 230; x < 370; x += 2) {
      const i = (y * N + x) * S4;
      if ((x - 300) ** 2 + (y - 256) ** 2 < 70 * 70) e += s[i + iu] ** 2 + s[i + iv] ** 2 / c2;
    }
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { db += s[((256 + y) * N + 220 + x) * S4 + ib]; dn++; }
    const open = db / dn < 0.12;
    acc += e; accN++;
    if (n > 1000) { if (open) { openAcc += e; openN++; } else { shutAcc += e; shutN++; } }
    if (n % 500 === 0) { log(`+${n}: inside ${(acc / accN).toExponential(2)} (door ${open ? 'open' : 'shut'})`); acc = 0; accN = 0; }
  }
  log(`SUMMARY ${cfg.tag ?? JSON.stringify(cfg)}: inside while open ${(openAcc / Math.max(openN, 1)).toExponential(2)}, while shut ${(shutAcc / Math.max(shutN, 1)).toExponential(2)}, open ${((100 * openN) / Math.max(openN + shutN, 1)).toFixed(0)}% of the time`);
  await saveFrame(`${cfg.tag ?? 'gj'}.png`, l, { ri: ib, lo: 0, hi: 1, scale: 1, caption: cfg.tag ?? '',
    mix: [{ ri: ib, lo: 0, hi: 0.3, color: [200, 200, 190] }, { ri: iu, lo: 0, hi: 0.4, abs: true, color: [60, 150, 255] }, { ri: ie, lo: 0, hi: 1, color: [255, 90, 40] }] });
}
