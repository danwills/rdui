"""Films from lab/uskate-cluster.ts's film mode (film-s*.json) as animated WebP, bright on dark in the splash's
colours (holes glowing: navy → teal → amber → white), each turned so the way it travels is up.

    python3 lab/uskate-film.py IN_DIR OUT_DIR [size]
    python3 lab/uskate-film.py --splash FILM.json OUT_DIR [size] [crop] [every]   (the app's splash: frames on the
        page's navy, `crop` of the box across, every `every`th frame, as OUT_DIR/f0000.png… for ffmpeg)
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


def holes(j):
    box, n = j['box'], j['frames']
    b = np.frombuffer(base64.b64decode(j['b']), np.uint8).reshape(n, box, box).astype(float) / 255 * 0.45
    bg = float(np.median(b))
    return np.clip((bg - b) / (bg - b.min()), 0, 1) ** 0.8


def turned(j):
    tr = np.array(j['track'])
    dx, dy = tr[-1] - tr[0]
    return 90.0 - (math.degrees(math.atan2(dy, dx)) if math.hypot(dx, dy) > 3 else 90.0)


def still_camera(j, v, frames):
    """The films are cut round the cluster's middle, to the nearest cell, frame by frame: put each back where it was,
    under one still camera (following it jerked a cell at a time), aimed at where it ends up (Dan: centred on the
    three dots; the start may come in from the side)."""
    box, tr = j['box'], np.array(j['track'])[frames]
    origin = np.round(tr - box / 2).astype(int)
    ref = np.round(tr[-max(1, len(tr) // 10):].mean(0) - box / 2).astype(int)
    out = np.zeros((len(frames), box, box))
    for n, (k, (ox, oy)) in enumerate(zip(frames, origin)):
        # (outside the cut, the frame's own background: the background drifts a shade, and 0 there showed its edge)
        out[n] = np.median(v[k])
        dx, dy = ox - ref[0], oy - ref[1]
        src = v[k][max(0, -dy):box - max(0, dy), max(0, -dx):box - max(0, dx)]
        out[n, max(0, dy):max(0, dy) + src.shape[0], max(0, dx):max(0, dx) + src.shape[1]] = src
    return out


def splash(film, out, size=320, crop=0.62, every=2, count=100):
    j = json.loads(Path(film).read_text())
    frames = list(range(0, j['frames'], every))[:count]
    v, box, turn = still_camera(j, holes(j), frames), j['box'], turned(j)
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    for i in range(len(frames)):
        # (in floats, straight to the final scale: 8-bit steps before scaling up left the glow's edge jagged)
        big = round(size / crop)
        g = Image.fromarray(np.flipud(v[i]).astype(np.float32), 'F').resize((big, big), Image.BICUBIC)
        g = g.rotate(turn, resample=Image.BICUBIC)
        x0 = (big - size) // 2
        a = np.clip(np.asarray(g.crop((x0, x0, x0 + size, x0 + size)), float), 0, 1)
        Image.fromarray(ramp(a), 'RGB').save(out / f'f{i:04d}.png')
    print(out, i + 1, 'frames')


def main(src, dst, size=240):
    dst = Path(dst)
    dst.mkdir(parents=True, exist_ok=True)
    out = []
    for f in sorted(Path(src).glob('film-s*.json')):
        j = json.loads(f.read_text())
        box, n = j['box'], j['frames']
        # holes: b below the background, 0 at it, 1 at the deepest
        v = holes(j)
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
    if sys.argv[1] == '--splash':
        splash(sys.argv[2], sys.argv[3], *(float(a) if '.' in a else int(a) for a in sys.argv[4:]))
        sys.exit()
    main(sys.argv[1], sys.argv[2], *(int(a) for a in sys.argv[3:]))
