# ~/.cache/rdui-ml/bin/python lab/fuzz-ml.py [--loop]
# The review page's "likely liked" from a picture model (Dan, 2026-12-03: a mini net to speed classifying): each kept
# clip's frames (early, middle and late in its clip proper, grey: the colours are random per run) embedded by
# torchvision's ConvNeXt-Tiny (pretrained on ImageNet; only its weights downloaded), with the clip's texture print and
# genes, then a logistic regression fitted
# on Dan's own ratings (likes and 🌗 yes, 👎 and 🙈 no; not the ratings a group's top clip passed on). Writes
# lab/out/fuzz-db/ml.json: each unrated clip's chance of a like, and the cross-validated check (AUC; what a cut would
# catch and lose). Embeddings cached in ml-emb.npz. --loop: again every 10 minutes, for new clips and new ratings.
import json, os, subprocess, sys, time
import numpy as np
import torch
from torchvision.models import convnext_tiny, ConvNeXt_Tiny_Weights
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold
from sklearn.metrics import roc_auc_score

DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out', 'fuzz-db')
torch.set_num_threads(12)
net = convnext_tiny(weights=ConvNeXt_Tiny_Weights.IMAGENET1K_V1).eval()
body = torch.nn.Sequential(net.features, net.avgpool, torch.nn.Flatten())
MEAN, STD = torch.tensor([0.485, 0.456, 0.406])[:, None, None], torch.tensor([0.229, 0.224, 0.225])[:, None, None]

def frames(e):
    mp4 = os.path.join(DB, 'clips', e['id'] + '.mp4')
    if not os.path.exists(mp4): return None
    intro = e.get('intro') or 0
    n = int(subprocess.run(['ffprobe', '-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', mp4], capture_output=True, text=True).stdout.strip().split(',')[0] or 0)
    if n <= intro + 3: return None
    want = [intro + int((n - intro - 1) * f) for f in (0.15, 0.55, 1.0)]
    sel = '+'.join(f'eq(n\\,{k})' for k in want)
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', mp4, '-vf', f"select='{sel}',scale=224:224:flags=area,format=gray", '-vsync', '0', '-f', 'rawvideo', '-'], capture_output=True)
    a = np.frombuffer(r.stdout, np.uint8)
    if a.size < 3 * 224 * 224: return None
    return a[:3 * 224 * 224].reshape(3, 224, 224).astype(np.float32) / 255

@torch.no_grad()
def embed(fs):
    x = torch.from_numpy(fs)[:, None].repeat(1, 3, 1, 1)
    # (each frame stretched to its own range first: the clips' brightness is the colouring's, not the pattern's)
    lo, hi = x.amin((1, 2, 3), keepdim=True), x.amax((1, 2, 3), keepdim=True)
    x = ((x - lo) / (hi - lo + 1e-6) - MEAN) / STD
    return body(x).numpy().reshape(-1)

def once():
    db = json.load(open(os.path.join(DB, 'db.json')))['entries']
    rt = json.load(open(os.path.join(DB, 'ratings.json')))['ratings']
    p = os.path.join(DB, 'ml-emb.npz')
    have = dict(np.load(p, allow_pickle=True)['d'].item()) if os.path.exists(p) else {}
    kept = [e for e in db.values() if e.get('status') == 'kept']
    t0, n = time.time(), 0
    for e in kept:
        if e['id'] in have: continue
        fs = frames(e)
        if fs is None: continue
        have[e['id']] = embed(fs).astype(np.float16)
        n += 1
        if n % 250 == 0:
            np.savez(p, d=np.array(have, dtype=object)); print(f'embedded {n} ({(time.time() - t0) / n:.2f} s each)', flush=True)
    if n: np.savez(p, d=np.array(have, dtype=object))
    # with the pictures, each clip's texture print (prints.json, lab/fuzz/similar.ts) and genes: its family (a
    # hybrid's two), its operators and modifiers, in a fluid or not, as a bag of words
    prints = json.load(open(os.path.join(DB, 'prints.json'))) if os.path.exists(os.path.join(DB, 'prints.json')) else {}
    def words(g):
        fam = [g['x']['a'], g['x']['b'], 'hybrid'] if g['kin'] == 'hybrid' else [g['kin']]
        return set(['k:' + f for f in fam] + ['t:' + t['op'] for t in g['tr'].values()] + ['m:' + m['op'] for m in g['mods']] + (['fluid'] if g.get('fl') else []))
    vocab = sorted(set().union(*(words(e['genome']) for e in kept)))
    vi = {w: k for k, w in enumerate(vocab)}
    pv = np.array([prints[e['id']] for e in kept if e['id'] in prints], np.float32)
    pm, ps = (pv.mean(0), pv.std(0) + 1e-6) if len(pv) else (0, 1)
    def feat(i):
        a = have[i].astype(np.float32); a = a / (np.linalg.norm(a) + 1e-6)
        pr = (np.array(prints[i], np.float32) - pm) / ps * 0.1 if i in prints else np.zeros(len(pm) if len(pv) else 0, np.float32)
        gw = np.zeros(len(vocab), np.float32)
        for w in words(db[i]['genome']): gw[vi[w]] = 0.15
        return np.concatenate([a, pr, gw])
    own = {i: r['score'] for i, r in rt.items() if r.get('score') and r['score'] != -0.5 and not r.get('auto') and i in have}  # (-0.5: 🔁 seen it, not a no)
    ids = list(own); X = np.array([feat(i) for i in ids], np.float32); y = np.array([own[i] > 0 for i in ids])
    # cross-validated: each rated clip predicted by a model that didn't see it
    cv = np.zeros(len(ids))
    for tr, te in StratifiedKFold(5, shuffle=True, random_state=0).split(X, y):
        cv[te] = LogisticRegression(C=1.0, max_iter=3000, class_weight='balanced').fit(X[tr], y[tr]).predict_proba(X[te])[:, 1]
    auc = roc_auc_score(y, cv)
    # the cut under which at most 3% of the likes fall, and how many no's it catches
    likes = np.sort(cv[y]); cut = float(likes[int(0.03 * len(likes))]) if len(likes) > 30 else 0.0
    caught = float((cv[~y] < cut).mean()) if (~y).any() else 0.0
    q = np.argsort(-cv); quarters = [float(y[q[k * len(q) // 4:(k + 1) * len(q) // 4]].mean()) for k in range(4)]
    clf = LogisticRegression(C=1.0, max_iter=3000, class_weight='balanced').fit(X, y)
    un = [e['id'] for e in kept if e['id'] in have and not rt.get(e['id'], {}).get('score')]
    U = np.array([feat(i) for i in un], np.float32)
    pr = clf.predict_proba(U)[:, 1] if len(un) else []
    out = {'at': time.time(), 'n': len(ids), 'liked': int(y.sum()), 'auc': round(auc, 3), 'cut': round(cut, 4), 'caught': round(caught, 3), 'quarters': [round(x, 2) for x in quarters],
           'like': {i: round(float(v), 4) for i, v in zip(un, pr)}}
    json.dump(out, open(os.path.join(DB, 'ml.json.tmp'), 'w')); os.replace(os.path.join(DB, 'ml.json.tmp'), os.path.join(DB, 'ml.json'))
    print(f'{time.strftime("%H:%M")} {len(ids)} rated ({int(y.sum())} liked): AUC {auc:.3f}; by quarter {out["quarters"]} liked; a cut losing 3% of likes catches {100 * caught:.0f}% of no’s; {len(un)} unrated scored', flush=True)

once()
while '--loop' in sys.argv:
    time.sleep(600)
    try: once()
    except Exception as err: print('error:', err, flush=True)
