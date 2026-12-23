#!/usr/bin/env python3
"""Shrink yakhyo/face-parsing resnet18.onnx: drop the two training-only outputs and store weights as float16
(a Cast restores float32 at run time, so every backend computes in float32; only the stored weights are rounded).
usage: python scripts/convert-model.py resnet18.onnx public/models/face_parsing_resnet18_fp16.onnx   (pip install onnx numpy)"""
import sys
import numpy as np, onnx
from onnx import numpy_helper, helper, TensorProto

m = onnx.load(sys.argv[1])
g = m.graph
del g.output[1:]
# remove nodes that only fed the dropped outputs
need, keep = {o.name for o in g.output}, []
for n in reversed(g.node):
    if any(o in need for o in n.output):
        keep.append(n); need.update(n.input)
keep.reverse()
casts, inits = [], []
for t in g.initializer:
    if t.name not in need:
        continue
    a = numpy_helper.to_array(t)
    if a.dtype == np.float32 and a.size > 256:
        half = numpy_helper.from_array(a.astype(np.float16), t.name + "_f16")
        inits.append(half)
        casts.append(helper.make_node("Cast", [half.name], [t.name], to=TensorProto.FLOAT, name=t.name + "_cast"))
    else:
        inits.append(t)
del g.node[:]; g.node.extend(casts + keep)
del g.initializer[:]; g.initializer.extend(inits)
names = {t.name for t in inits}
vi = [v for v in g.input if v.name == "input" or v.name in names]
del g.input[:]; g.input.extend([v for v in vi if v.name == "input"])
del g.value_info[:]
onnx.checker.check_model(m)
onnx.save(m, sys.argv[2])
