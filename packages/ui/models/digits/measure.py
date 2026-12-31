"""python3 measure.py IN.pt [LINES]        exact, wrong and invented numbers on the held-out typefaces"""

import sys, random, numpy as np, torch, json, os
from lines import *
from net import Net

torch.set_num_threads(int(os.environ.get('T', '2')))


def model(p):
    m = Net()
    m.load_state_dict(torch.load(p), strict=False)
    m.eval()
    return m


def runs(m, c):
    with torch.no_grad():
        p = m(torch.from_numpy((255 - c.astype(np.float32)) / 255)[None, None]).softmax(2)[0].numpy()
    b = p.argmax(1)
    v = p.max(1)
    out = []
    last = 0
    for t, k in enumerate(b):
        if k and k == last:
            out[-1][1] = max(out[-1][1], v[t])
        elif k:
            out.append([k, v[t]])
        last = k
    R = []
    cur = []
    adj = False
    sp, xx = ID[' '], ID['x']
    for k, q in out + [[sp, 1]]:
        if k in (sp, xx):
            if any(z[0] <= 13 for z in cur) and not adj and k != xx:
                R.append((''.join(CH[z[0] - 1] for z in cur), min(z[1] for z in cur)))
            cur = []
            adj = k == xx
        else:
            cur.append((k, q))
    return R


def digits(s):
    return sum(ch in CH[:13] for ch in s)


def best(a, b, mode):
    """two views"""
    if mode == 'a':
        return a
    if mode == 'b':
        return b
    if mode == 'agree':
        B = dict()
        [B.setdefault(t, []).append(q) for t, q in b]
        return [(t, max(q, max(B[t]))) for t, q in a if t in B]


def build(seed=7, per=40):
    r = random.Random(seed)
    rng = np.random.default_rng(seed)
    S = []
    for kind in ('clean', 'copy', 'photo'):
        for dpi in (300, 200, 150, 100):
            for i in range(per):
                f = TEST[i % len(TEST)]
                while 1:
                    t = number(r)
                    n = r.random()
                    it = [('n', t)]
                    if n < 0.6:
                        it = [('a', r.choice(AW))] * (r.random() < 0.8) + it + [('a', r.choice(AW))] * (r.random() < 0.5)
                    o = line(r, [f], only=it)
                    if o and len(o[2]) == 1:
                        break
                a, lab, nums, s, base = o
                d = degrade(r, rng, a, kind, dpi, ink=r.randint(0, 60))
                st = r.getstate()
                c1 = cut(r, d, a, s, False)
                r.setstate(st)
                c2 = cut(r, d, a, s, True)
                want = ''.join(CH[k - 1] for k in lab if k not in (ID[' '], ID['x']))
                S.append((kind, dpi, F[f]['fam'], want, c1, c2))
    N = []
    for i in range(per * 12):
        while 1:
            it = [r.choice([('a', r.choice(AW)), ('l', number(r)), ('l', number(r)), ('e', r.choice(EW))]) for _ in range(r.randint(1, 5))]
            o = line(r, [TEST[i % len(TEST)]], only=it)
            if o:
                break
        a, lab, _, s, _ = o
        d = degrade(r, rng, a)
        st = r.getstate()
        c1 = cut(r, d, a, s, False)
        r.setstate(st)
        c2 = cut(r, d, a, s, True)
        N.append((it, c1, c2))
    return S, N


if __name__ == '__main__':
    m = model(sys.argv[1])
    S, N = build(per=int(sys.argv[2]) if len(sys.argv) > 2 else 40)
    P = [(k, d, f, w, runs(m, a), runs(m, b)) for k, d, f, w, a, b in S]
    Q = [(it, runs(m, a), runs(m, b)) for it, a, b in N]
    for mode in ('a', 'b', 'agree'):
        print('==', mode)
        for kind in ('clean', 'copy', 'photo'):
            print(
                kind,
                ' '.join(
                    f"{d}:{np.mean([[t for t,q in best(a,b,mode)]==[w] for k,dd,f,w,a,b in P if k==kind and dd==d]):.3f}"
                    for d in (300, 200, 150, 100)
                ),
            )
        for tau in (0, 0.5, 0.7, 0.8, 0.9, 0.95, 0.98, 0.99):
            got = ok = bad = 0
            for *_, w, a, b in P:
                R = [t for t, q in best(a, b, mode) if q >= (tau if digits(t) > 1 else max(tau, 0.98 if tau else 0))]
                got += len(R) > 0
                ok += R == [w]
                bad += len(R) > 0 and R != [w]
            fp = sum(any(q >= (tau if digits(t) > 1 else max(tau, 0.98 if tau else 0)) for t, q in best(a, b, mode)) for it, a, b in Q)
            print(
                f'tau {tau}: taken {got/len(P):.3f} right {ok/len(P):.3f} wrong of taken {bad/max(got,1):.4f}; on lines without: {fp}/{len(Q)}'
            )
    fam = {}
    for k, d, f, w, a, b in P:
        fam.setdefault(f, []).append([t for t, q in a] == [w])
    print({f: round(np.mean(v), 3) for f, v in fam.items()})
    json.dump(
        [(k, d, f, w, [(t, float(q)) for t, q in a], [(t, float(q)) for t, q in b]) for k, d, f, w, a, b in P],
        open('ev.json', 'w'),
        ensure_ascii=False,
    )
    print('neg', [(it, a, b) for it, a, b in Q if best(a, b, 'agree')][:8])
    n = 0
    for k, d, f, w, a, b in P:
        if [t for t, q in a] != [w] and k == 'clean' and d >= 200 and n < 25:
            n += 1
            print(k, d, f, w, a)
