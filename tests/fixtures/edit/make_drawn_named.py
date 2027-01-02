#!/usr/bin/env python3
"""drawn-named.pdf (tests/fixtures/edit): five lines as matplotlib writes them.

It draws the letters of every font itself (Type 3) and gives each font the name of its own face where other
fonts do, bold or plain. The bold and the plain lines must be read as what they are (row L165).
    python3 make_drawn_named.py        needs matplotlib, whose DejaVu Sans it uses
"""
import os
import matplotlib
matplotlib.use('pdf')
matplotlib.rcParams['pdf.fonttype'] = 3
import matplotlib.pyplot as plt

LINES = [
    ('Quarterly sales by branch in thousands', 'bold'),
    ('Riyadh branch sold more than planned', 'normal'),
    ('Jeddah branch stayed near its target', 'normal'),
    ('Figures are checked by the finance office', 'bold'),
    ('Printed for the board meeting in March', 'normal'),
]
page = plt.figure(figsize=(8.27, 11.69))
for at, (text, weight) in enumerate(LINES):
    page.text(0.1, 0.9 - at * 0.07, text, family='DejaVu Sans', weight=weight, size=13)
page.savefig(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'drawn-named.pdf'))
