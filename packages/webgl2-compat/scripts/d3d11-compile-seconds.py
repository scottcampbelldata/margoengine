# Seconds Direct3D's shader compiler takes for the fragment programs d3d11-compile-seconds.mjs saved (ANGLE's
# translated HLSL), compiled offline the way the browser's GPU process compiles them: d3dcompiler_47.dll's D3DCompile,
# target ps_5_0, flags 0 (Microsoft, "D3DCompile function",
# https://learn.microsoft.com/windows/win32/api/d3dcompiler/nf-d3dcompiler-d3dcompile). Windows only.
#
#   python d3d11-compile-seconds.py [--rounds=3] [--outputs=7] <folder or .hlsl>...
#
# Every file of every folder is compiled once a round, in one interleaved run (the order reversed every other round), and
# each file's minimum over the rounds is printed with its folder's sum: compare a before and an after only inside one
# run, since load on the machine moves a time 1.5 times. --outputs keeps the files of programs with that many fragment
# outputs (the path tracer's staged programs write 7; the default keeps every program with one or more).
import ctypes, glob, os, re, sys, time

def fill(src):
    """ANGLE leaves the output struct and main's parameters to the link; fill them as it does for one draw."""
    outs = re.findall(r'^static (u?int4|float4) (out__\w+) =', src, re.M)
    struct = 'struct PS_OUTPUT {\n' + ''.join(f' {t} {name} : SV_TARGET{i};\n' for i, (t, name) in enumerate(outs)) + '};\n'
    gen = 'PS_OUTPUT generateOutput(){PS_OUTPUT o;' + ''.join(f'o.{name}={name};' for _, name in outs) + 'return o;}\n'
    return (
        src.replace('@@ PIXEL OUTPUT @@', struct + gen)
        .replace('@@ PIXEL MAIN PARAMETERS @@', 'float4 fc : SV_Position')
        .replace('@@ MAIN PROLOGUE @@', 'gl_FragCoord = fc;')
    )

def compiler():
    d3d = ctypes.WinDLL('d3dcompiler_47.dll')
    f = d3d.D3DCompile
    f.argtypes = [ctypes.c_char_p, ctypes.c_size_t, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_char_p,
                  ctypes.c_char_p, ctypes.c_uint, ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_void_p)]
    def blob(p):
        if not p:
            return b''
        vt = ctypes.cast(ctypes.cast(p, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p))
        ptr = ctypes.WINFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p)(vt[3])
        size = ctypes.WINFUNCTYPE(ctypes.c_size_t, ctypes.c_void_p)(vt[4])
        return ctypes.string_at(ptr(p), size(p))
    def run(src):
        code, err = ctypes.c_void_p(), ctypes.c_void_p()
        b = src.encode()
        t = time.perf_counter()
        hr = f(b, len(b), b'x', None, None, b'main', b'ps_5_0', 0, 0, ctypes.byref(code), ctypes.byref(err))
        dt = time.perf_counter() - t
        if hr & 0x80000000:
            raise RuntimeError(blob(err.value)[:600].decode(errors='replace'))
        return dt
    return run

def main(argv):
    rounds, outputs, paths = 3, None, []
    for a in argv:
        if a.startswith('--rounds='):
            rounds = int(a[9:])
        elif a.startswith('--outputs='):
            outputs = int(a[10:])
        else:
            paths.append(a)
    if not paths:
        sys.exit('usage: d3d11-compile-seconds.py [--rounds=3] [--outputs=7] <folder or .hlsl>...')
    files = []
    for p in paths:
        found = sorted(glob.glob(os.path.join(p, '*.hlsl'))) if os.path.isdir(p) else [p]
        for f in found:
            n = re.search(r'-o(\d+)\.hlsl$', f)
            if (outputs is None and (not n or int(n.group(1)) > 0)) or (n and outputs is not None and int(n.group(1)) == outputs):
                files.append(f)
    run = compiler()
    sources = {f: fill(open(f).read()) for f in files}
    best = {f: float('inf') for f in files}
    for r in range(rounds):
        for f in files if r % 2 == 0 else files[::-1]:
            best[f] = min(best[f], run(sources[f]))
    sums = {}
    for f in files:
        print(f'{f} {best[f]:.2f} s', flush=True)
        d = os.path.dirname(f)
        sums[d] = sums.get(d, 0) + best[f]
    for d, s in sums.items():
        print(f'{d} sum {s:.2f} s, longest {max(best[f] for f in files if os.path.dirname(f) == d):.2f} s')

if __name__ == '__main__':
    main(sys.argv[1:])
