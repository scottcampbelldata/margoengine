// Compiling an optional kernel's .wasm: read from disk under Node (a file: URL), fetched elsewhere, streamed when the
// server labels it application/wasm. One copy for every package (quality duplicates, KB-DUP-WASMCOMPILE1).

/**
 * Compile the module at `url`. An HTTP error throws `httpError(status)`; any other failure throws `loadError(cause)`;
 * an abort always throws the signal's reason. A file: URL loses its query (`?no-inline` and the like) before reading.
 */
export async function compileWasm(url, { signal, httpError, loadError }) {
  let failure;
  try {
    if (url.protocol === 'file:') {
      url.search = '';
      const fs = 'node:fs/promises';
      const { readFile } = await import(/* @vite-ignore */ /* webpackIgnore: true */ fs);
      const compiled = await WebAssembly.compile(await readFile(url, { signal }));
      signal?.throwIfAborted();
      return compiled;
    }
    const response = await fetch(url, { signal });
    if (!response.ok) throw (failure = httpError(response.status));
    const compiled =
      response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/wasm'
        ? await WebAssembly.compileStreaming(response)
        : await WebAssembly.compile(await response.arrayBuffer());
    signal?.throwIfAborted();
    return compiled;
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause === failure) throw cause;
    throw loadError(cause);
  }
}
