"""python3 export.py IN.pt OUT.onnx        weights at half precision; checks both give the same answers"""

import sys, torch, numpy as np, onnx, onnxruntime as ort, hashlib, random
from onnx import numpy_helper as nh, helper, TensorProto
from measure import model
from lines import *

m = model(sys.argv[1])
out = sys.argv[2]
torch.onnx.export(
    m,
    torch.rand(1, 1, 40, 320),
    out,
    input_names=['line'],
    output_names=['scores'],
    dynamic_axes={'line': {3: 'width'}, 'scores': {1: 'steps'}},
    opset_version=14,
    do_constant_folding=True,
    dynamo=False,
)
g = onnx.load(out)
# weights kept at half precision, turned back when the session starts
casts = []
for t in list(g.graph.initializer):
    a = nh.to_array(t)
    if a.dtype == np.float32 and a.size > 64:
        g.graph.initializer.remove(t)
        g.graph.initializer.append(nh.from_array(a.astype(np.float16), t.name + '_h'))
        casts.append(helper.make_node('Cast', [t.name + '_h'], [t.name], to=TensorProto.FLOAT))
for c in reversed(casts):
    g.graph.node.insert(0, c)
g.producer_name = ''
g.producer_version = ''
g.doc_string = ''
for n in g.graph.node:
    n.doc_string = ''
onnx.checker.check_model(g)
onnx.save(g, out)
s = ort.InferenceSession(out)
r = random.Random(3)
rng = np.random.default_rng(3)
worst = 0
same = 0
for i in range(100):
    c, _ = sample(r, rng, TEST)
    x = ((255 - c.astype(np.float32)) / 255)[None, None]
    a = s.run(None, {'line': x})[0]
    with torch.no_grad():
        b = m(torch.from_numpy(x)).numpy()
    worst = max(worst, abs(a - b).max())
    same += (a.argmax(2) == b.argmax(2)).all()
b = open(out, 'rb').read()
print(len(b), hashlib.sha256(b).hexdigest(), 'worst', worst, 'same', same, s.get_outputs()[0].shape)
