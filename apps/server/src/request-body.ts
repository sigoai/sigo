export async function readBoundedBytes(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const declared = Number(request.headers.get("Content-Length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) return;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        // The limit is conclusive even if the peer has already disconnected.
        void reader.cancel().catch(() => undefined);
        return;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function readBoundedText(
  request: Request,
  maxBytes: number,
): Promise<string | undefined> {
  const bytes = await readBoundedBytes(request, maxBytes);
  return bytes ? new TextDecoder().decode(bytes) : undefined;
}

/** Collaborative edits reject invalid UTF-8 rather than replacing bytes in document text. */
export async function readBoundedJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  try {
    const bytes = await readBoundedBytes(request, maxBytes);
    if (!bytes?.length) return;
    return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return undefined;
  }
}
