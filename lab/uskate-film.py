"""Films from lab/uskate-cluster.ts's film mode (film-s*.json) as animated WebP, bright on dark in the splash's
colours (holes glowing: navy → teal → amber → white), each turned so the way it travels is up.

    python3 lab/uskate-film.py IN_DIR OUT_DIR [size]
"""
import base64, json, math, sys
from pathlib import Path

import numpy as np
from PIL import Image

STOPS = [(0.0, '#0b1020'), (0.18, '#0e3a52'), (0.42, '#19b3c4'), (0.72, '#ffd27a'), (1.0, '#fffaf0')]


def ramp(v):
    xs = [s for s, _ in STOPS]
    cols = np.array([[int(c[i:i + 2], 16) for i in (1, 3, 5)] for _, c in STOPS], float)
    return np.stack([np.interp(v, xs, cols[:, ch]) for ch in range(3)], -1).astype(np.uint8)


def main(src, dst, size=240):
    dst = Path(dst)
    dst.mkdir(parents=True, exist_ok=True)
    out = []
    for f in sorted(Path(src).glob('film-s*.json')):
        j = json.loads(f.read_text())
        box, n = j['box'], j['frames']
        b = np.frombuffer(base64.b64decode(j['b']), np.uint8).reshape(n, box, box).astype(float) / 255 * 0.45
        bg = float(np.median(b))
        # holes: b below the background, 0 at it, 1 at the deepest
        v = np.clip((bg - b) / (bg - b.min()), 0, 1) ** 0.8
        tr = np.array(j['track'])
        dx, dy = tr[-1] - tr[0]
        dist = math.hypot(dx, dy)
        # rows run up the screen: flip them, so y is up; then turn the travel to point up (rotors left as they are)
        heading = math.degrees(math.atan2(dy, dx)) if dist > 3 else 90.0
        turn = 90.0 - heading
        frames = []
        for k in range(n):
            img = Image.fromarray(ramp(np.flipud(v[k])), 'RGB').resize((box * 3, box * 3), Image.BICUBIC)
            img = img.rotate(turn, resample=Image.BICUBIC, fillcolor=(11, 16, 32))
            # the middle, cropped (the corners a turn leaves are outside it)
            c = box * 3 / 2
            h = box * 3 * 0.5
            frames.append(img.crop((int(c - h), int(c - h), int(c + h), int(c + h))).resize((size, size), Image.LANCZOS))
        name = f's{j["seed"]}.webp'
        frames[0].save(dst / name, save_all=True, append_images=frames[1:], duration=50, loop=0, quality=82)
        speed = dist / (n * j['gap']) * 1000
        out.append({'seed': j['seed'], 'k': j['k'], 'drops': len(j['drops']), 'file': name, 'speed': round(speed, 2)})
        print(name, f'{speed:.2f} cells/1000 steps', f'turned {turn:.0f}°')
    (dst / 'films.json').write_text(json.dumps(out))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2], *(int(a) for a in sys.argv[3:]))
