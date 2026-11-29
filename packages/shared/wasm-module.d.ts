export interface CompileWasmOptions {
  signal?: AbortSignal;
  /** Error to throw for an HTTP response that is not ok. */
  httpError(status: number): Error;
  /** Error to throw for any other failure (read, fetch or compile), given its cause. */
  loadError(cause: unknown): Error;
}
export function compileWasm(url: URL, options: CompileWasmOptions): Promise<WebAssembly.Module>;
