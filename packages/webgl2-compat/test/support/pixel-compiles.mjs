// The pixel shader compiles in a Chrome trace (categories gpu.angle and disabled-by-default-gpu.angle): ANGLE's
// D3DCompile events, whose `source` argument is the HLSL. For each, in the order they ran: the thread, the time, the
// render targets (SV_TARGETn) its output struct declares, and whether it writes nothing but the layer's constant
// output (device/link-output.ts, `_lo0`), with the source to tell one program's compiles from another's.
export function pixelCompiles(trace) {
  const events = JSON.parse(trace).traceEvents ?? [],
    threads = new Map();
  for (const e of events)
    if (e.ph === 'M' && e.name === 'thread_name') threads.set(`${e.pid}:${e.tid}`, e.args?.name ?? '?');
  return events
    .filter((e) => e.ph === 'X' && e.name === 'D3DCompile' && /SV_TARGET/i.test(e.args?.source ?? ''))
    .sort((a, b) => a.ts - b.ts)
    .map((e) => {
      const targets = new Set(e.args.source.match(/SV_TARGET\d*/gi).map((t) => t.toUpperCase())).size,
        // What the output struct's members are assigned from: "output.<member> = <variable>;".
        written = [...e.args.source.matchAll(/\boutput\.\w+\s*=\s*([^;]+);/g)].map((m) => m[1]);
      return {
        thread: threads.get(`${e.pid}:${e.tid}`) ?? `${e.tid}`,
        ms: Math.round(e.dur / 1000),
        targets,
        constant: written.length > 0 && written.every((w) => w.includes('_lo0')),
        source: e.args.source,
      };
    });
}
