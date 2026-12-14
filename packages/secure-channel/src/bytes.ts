export type Bytes = Uint8Array<ArrayBuffer>;

export function concat(...parts: Uint8Array[]): Bytes {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function ascii(text: string): Bytes {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) {
    const byte = text.charCodeAt(index);
    if (byte > 127) throw new Error("Invalid ASCII text.");
    bytes[index] = byte;
  }
  return bytes;
}

export function readAscii(bytes: Uint8Array): string {
  if (bytes.length === 0 || bytes.some((byte) => byte < 0x21 || byte > 0x7e)) {
    throw new Error("Invalid protocol identifier.");
  }
  return String.fromCharCode(...bytes);
}

export function ascii8(text: string, maxLength: number): Bytes {
  if (text.length > maxLength) throw new Error("Protocol identifier is too long.");
  const bytes = ascii(text);
  readAscii(bytes);
  return concat(Uint8Array.of(bytes.length), bytes);
}

export function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>["resolve"];
  let reject!: Deferred<T>["reject"];
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}
