// A still's grey 64×64 (lab/fuzz/similar.ts's print takes it), by ffmpeg
import { spawnSync } from 'node:child_process';

export const S = 64;
/** The still at jpg as S×S greys in 0-1, or null if ffmpeg couldn't read it. */
export function grey(jpg) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', jpg, '-vf', `scale=${S}:${S}:flags=area,format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 20 });
  if (r.status !== 0 || r.stdout.length < S * S) return null;
  return Float32Array.from(r.stdout.subarray(0, S * S), (x) => x / 255);
}
