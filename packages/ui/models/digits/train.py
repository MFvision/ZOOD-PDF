"""python3 train.py STEPS OUT.pt [FROM.pt]        (reads shards/s*.npz, made by lines.py: 40 of 5000 lines)

With FROM.pt it goes on from an earlier network; layers that one did not have start as nothing.
"""

import glob, time, random, sys, os, numpy as np, torch, torch.nn.functional as Fn
from net import Net

torch.manual_seed(1)
random.seed(1)
torch.set_num_threads(int(os.environ.get('T', '4')))
m = Net()
if len(sys.argv) > 3:
    m.load_state_dict(torch.load(sys.argv[3]), strict=False)
steps = int(sys.argv[1])
BS = 48
opt = torch.optim.AdamW(m.parameters(), lr=2e-3, weight_decay=1e-3)
sch = torch.optim.lr_scheduler.OneCycleLR(opt, float(os.environ.get('LR', '4e-3')), total_steps=steps, pct_start=0.1)
cache = {}


def load(p):
    z = np.load(p)
    w = z['w']
    o = np.concatenate([[0], np.cumsum(w * 40)])
    n = z['n']
    q = np.concatenate([[0], np.cumsum(n)])
    return z['img'], w, o, z['lab'], n, q


def batches():
    while True:
        fs = glob.glob('shards/s*.npz')
        random.shuffle(fs)
        for f in fs[:8]:
            img, w, o, lab, n, q = cache[f] if f in cache else cache.setdefault(f, load(f))
            idx = np.argsort(w + np.random.randint(0, 60, len(w)))
            B = [idx[i : i + BS] for i in range(0, len(idx), BS)]
            random.shuffle(B)
            for b in B[:60]:
                W = max(w[b]) + 4
                x = np.full((len(b), 40, W), 255, np.uint8)
                for i, k in enumerate(b):
                    x[i, :, : w[k]] = img[o[k] : o[k + 1]].reshape(w[k], 40).T
                yield torch.from_numpy((255 - x.astype(np.float32)) / 255)[:, None], torch.tensor(
                    np.concatenate([lab[q[k] : q[k + 1]] for k in b]).astype(np.int64)
                ), torch.tensor(n[b]), torch.tensor(np.maximum(1, w[b] // 2))


ema = None
t = time.time()
L = 0
for i, (x, y, yn, xn) in enumerate(batches()):
    if i >= steps:
        break
    p = m(x).log_softmax(2).permute(1, 0, 2)
    l = Fn.ctc_loss(p, y, xn.clamp(max=p.shape[0]), yn, zero_infinity=True)
    opt.zero_grad()
    l.backward()
    torch.nn.utils.clip_grad_norm_(m.parameters(), 5)
    opt.step()
    sch.step()
    L = 0.98 * L + 0.02 * l.item() if i else l.item()
    if i > steps * 0.5:
        with torch.no_grad():
            s = m.state_dict()
            if ema is None:
                ema = {k: v.clone() for k, v in s.items()}
            else:
                for k, v in s.items():
                    if v.dtype.is_floating_point:
                        ema[k].mul_(0.998).add_(v, alpha=0.002)
                    else:
                        ema[k].copy_(v)
    if i % 100 == 0:
        print(i, f'{L:.4f} {time.time()-t:.0f}s', flush=True)
    if i % 1000 == 999:
        torch.save(ema or m.state_dict(), sys.argv[2])
torch.save(ema or m.state_dict(), sys.argv[2])
