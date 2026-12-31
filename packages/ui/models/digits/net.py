"""The network: a line 40 pixels high in, one score per sign for every 2 pixels out."""

import torch, torch.nn as nn, torch.nn.functional as Fn
from lines import CH

N = len(CH) + 1


def cb(i, o, k=3, s=1, p=None):
    return nn.Sequential(nn.Conv2d(i, o, k, stride=s, padding=1 if p is None else p, bias=False), nn.BatchNorm2d(o), nn.ReLU())


class Res(nn.Module):
    def __init__(s, c, d, k=5, g=4):
        super().__init__()
        s.a = nn.Conv2d(c, c, (1, k), padding=(0, (k - 1) // 2 * d), dilation=(1, d), groups=g, bias=False)
        s.b = nn.BatchNorm2d(c)
        s.c = nn.Conv2d(c, c, 1, bias=False)
        s.e = nn.BatchNorm2d(c)

    def forward(s, x):
        return Fn.relu(x + s.e(s.c(Fn.relu(s.b(s.a(x))))))


class More(nn.Module):
    """A square layer that starts as nothing: added once the smaller network had learned."""

    def __init__(s, c):
        super().__init__()
        s.a = nn.Conv2d(c, c, 3, padding=1, bias=False)
        s.b = nn.BatchNorm2d(c)
        nn.init.zeros_(s.b.weight)

    def forward(s, x):
        return Fn.relu(x + s.b(s.a(x)))


class Net(nn.Module):
    """1x40xW -> frames of 2 px"""

    def __init__(s, w=(24, 32, 56), c=112):
        super().__init__()
        a, b, d = w
        s.f = nn.Sequential(
            cb(1, a, 5, 2, 2),
            cb(a, b, 3, (2, 1)),
            cb(b, b),
            cb(b, d, 3, (2, 1)),
            cb(d, d),
            nn.Conv2d(d, c, (5, 1), bias=False),
            nn.BatchNorm2d(c),
            nn.ReLU(),
        )
        s.m = nn.ModuleList([More(b), More(d)])
        s.r = nn.Sequential(*[Res(c, d) for d in (1, 2, 4, 8, 2, 1)])
        s.q = nn.Sequential(*[Res(c, d) for d in (1, 2, 4)])
        for l in s.q:
            nn.init.zeros_(l.e.weight)
        s.o = nn.Conv2d(c, N, 1)

    def forward(s, x):
        x = s.m[0](s.f[:3](x))
        x = s.m[1](s.f[3:5](x))
        return s.o(s.q(s.r(s.f[5:](x))))[:, :, 0].permute(0, 2, 1)


if __name__ == '__main__':
    print(sum(p.numel() for p in Net().parameters()))
