# Makes SCNet's segment length free: the four time-axis DFT matrices and the 22 shapes that hold
# the frame count T (or T/2 + 1, the rfft bins) are computed from mix_spec's shape instead of
# stored. Every learned weight is untouched.
#
#   python3 -I scnet_dynamic.py scnet-f120.int8.onnx 120 ../scnet.onnx
#
# SCNet's time-axis block is an orthonormal rfft / irfft written as MatMuls with fixed matrices;
# they are recognised by value (to 1e-6) before anything is changed. T/2 + 1 is replaced only in
# shapes that do not also hold T: elsewhere ([1, 61, 64, 120]) 61 is a sub-band width.
# Besides any segment length, ONNX Runtime Web then plans memory on the fly: 515 MB of
# WebAssembly memory for 476 frames (11 s) instead of 1246 MB with the shapes fixed.
import onnx, numpy as np, sys, math
from onnx import helper, numpy_helper, TensorProto
src, T, dst = sys.argv[1], int(sys.argv[2]), sys.argv[3]
K = T // 2 + 1
m = onnx.load(src); g = m.graph
inp = g.input[0].name
inits = {t.name: t for t in g.initializer}
new_nodes, new_inits = [], []
def const(name, arr):
    new_inits.append(numpy_helper.from_array(np.asarray(arr), name)); return name
def node(op, ins, out, **kw):
    new_nodes.append(helper.make_node(op, ins, [out], name='dyn_' + out, **kw)); return out
# T and K = T/2 + 1 from the input shape
node('Shape', [inp], 'dyn_shape')
node('Gather', ['dyn_shape', const('dyn_i3', np.array(3, np.int64))], 'dyn_T', axis=0)
node('Div', ['dyn_T', const('dyn_two', np.array(2, np.int64))], 'dyn_half')
node('Add', ['dyn_half', const('dyn_one', np.array(1, np.int64))], 'dyn_K')
node('Unsqueeze', ['dyn_T', const('dyn_ax0', np.array([0], np.int64))], 'dyn_T1')
node('Unsqueeze', ['dyn_K', 'dyn_ax0'], 'dyn_K1')
# DFT matrices of norm "ortho": angle 2*pi*((n*k) mod T)/T, reduced exactly in integers first
node('Range', [const('dyn_zero', np.array(0, np.int64)), 'dyn_T', 'dyn_one'], 'dyn_n')
node('Range', ['dyn_zero', 'dyn_K', 'dyn_one'], 'dyn_k')
node('Unsqueeze', ['dyn_n', const('dyn_ax1', np.array([1], np.int64))], 'dyn_n2')
node('Unsqueeze', ['dyn_k', 'dyn_ax0'], 'dyn_k2')
node('Mul', ['dyn_n2', 'dyn_k2'], 'dyn_nk')
node('Mod', ['dyn_nk', 'dyn_T'], 'dyn_nkm', fmod=0)
node('Cast', ['dyn_nkm'], 'dyn_nkf', to=TensorProto.FLOAT)
node('Cast', ['dyn_T'], 'dyn_Tf', to=TensorProto.FLOAT)
node('Div', [const('dyn_2pi', np.array(2 * math.pi, np.float32)), 'dyn_Tf'], 'dyn_w')
node('Mul', ['dyn_nkf', 'dyn_w'], 'dyn_ang')                         # [T, K]
node('Sqrt', ['dyn_Tf'], 'dyn_sqrtT')
node('Div', [const('dyn_onef', np.array(1, np.float32)), 'dyn_sqrtT'], 'dyn_s')
node('Neg', ['dyn_s'], 'dyn_ns')
node('Cos', ['dyn_ang'], 'dyn_cos'); node('Sin', ['dyn_ang'], 'dyn_sin')
fc = node('Mul', ['dyn_cos', 'dyn_s'], 'dyn_fwd_cos')                 # x @ C = Re rfft
fs = node('Mul', ['dyn_sin', 'dyn_ns'], 'dyn_fwd_sin')                # x @ S = Im rfft
node('Equal', ['dyn_k', 'dyn_zero'], 'dyn_k0'); node('Equal', ['dyn_k', 'dyn_half'], 'dyn_kh')
node('Or', ['dyn_k0', 'dyn_kh'], 'dyn_edge')
node('Where', ['dyn_edge', 'dyn_onef', const('dyn_twof', np.array(2, np.float32))], 'dyn_c')
node('Unsqueeze', ['dyn_c', 'dyn_ax1'], 'dyn_c2')                    # [K, 1]
node('Transpose', ['dyn_cos'], 'dyn_cosT', perm=[1, 0]); node('Transpose', ['dyn_sin'], 'dyn_sinT', perm=[1, 0])
node('Mul', ['dyn_cosT', 'dyn_c2'], 'dyn_ccos'); node('Mul', ['dyn_sinT', 'dyn_c2'], 'dyn_csin')
ic = node('Mul', ['dyn_ccos', 'dyn_s'], 'dyn_inv_cos')               # Re @ C + Im @ S = irfft
is_ = node('Mul', ['dyn_csin', 'dyn_ns'], 'dyn_inv_sin')
# identify the stored matrices and route their users to the computed ones
def fwd(N):
    n = np.arange(N)[:, None]; k = np.arange(N // 2 + 1)[None, :]
    return np.cos(2*np.pi*n*k/N)/np.sqrt(N), -np.sin(2*np.pi*n*k/N)/np.sqrt(N)
def inv(N):
    k = np.arange(N // 2 + 1)[:, None]; n = np.arange(N)[None, :]
    c = np.where((k == 0) | (k == N // 2), 1.0, 2.0)
    return c*np.cos(2*np.pi*k*n/N)/np.sqrt(N), -c*np.sin(2*np.pi*k*n/N)/np.sqrt(N)
refs = list(zip((*fwd(T), *inv(T)), (fc, fs, ic, is_)))
rename = {}
for t in list(g.initializer):
    if tuple(t.dims) in ((T, K), (K, T)):
        a = numpy_helper.to_array(t).astype(np.float64)
        hit = [out for ref, out in refs if ref.shape == a.shape and np.abs(a - ref).max() < 1e-6]
        assert len(hit) == 1, t.name
        rename[t.name] = hit[0]
assert len(rename) == 4, rename
# shapes holding T (and, where T is absent, the rfft bins K): Concat of constant runs and T or K
shapes = 0
for t in list(g.initializer):
    a = numpy_helper.to_array(t)
    if a.dtype != np.int64 or a.ndim != 1 or a.size > 16: continue
    v = a.tolist()
    if T not in v and K not in v: continue
    parts, run = [], []
    for x in v:
        dyn = 'dyn_T1' if x == T else ('dyn_K1' if (x == K and T not in v) else None)
        if dyn:
            if run: parts.append(const(f'{t.name}_c{len(parts)}', np.array(run, np.int64))); run = []
            parts.append(dyn)
        else: run.append(x)
    if run: parts.append(const(f'{t.name}_c{len(parts)}', np.array(run, np.int64)))
    rename[t.name] = node('Concat', parts, 'dyn_shape_' + t.name, axis=0)
    shapes += 1
for n in g.node:
    for i, x in enumerate(n.input):
        if x in rename: n.input[i] = rename[x]
keep = [t for t in g.initializer if t.name not in rename]
del g.initializer[:]; g.initializer.extend(keep + new_inits)
nodes = list(g.node); del g.node[:]; g.node.extend(new_nodes + nodes)
d = g.input[0].type.tensor_type.shape.dim[3]; d.Clear(); d.dim_param = 'frames'
del g.value_info[:]
m.metadata_props.append(onnx.StringStringEntryProto(key='frames', value='any even number; SCNet was trained on 476 (11 s)'))
onnx.checker.check_model(m); onnx.save(m, dst)
print(f'{len(rename) - shapes} DFT matrices and {shapes} shapes now computed from mix_spec -> {dst}')
