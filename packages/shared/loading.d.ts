export function readResponse(
  response: Response,
  options: {
    maxBytes: number;
    signal?: AbortSignal;
    label?: string;
    onProgress?: (loaded: number, total?: number) => void;
  },
): Promise<Uint8Array<ArrayBuffer>>;
