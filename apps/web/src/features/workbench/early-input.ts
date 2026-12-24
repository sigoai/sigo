/**
 * What is typed before the first mount of a terminal, which the control machine would drop. It goes
 * on in one piece, because the machine keeps only so many while it waits for control.
 */
export class EarlyInput {
  #typed: Uint8Array[] = [];

  add(bytes: Uint8Array): void {
    this.#typed.push(bytes);
  }

  clear(): void {
    this.#typed = [];
  }

  take(): Uint8Array {
    const all = new Uint8Array(this.#typed.reduce((size, bytes) => size + bytes.byteLength, 0));
    let end = 0;
    for (const bytes of this.#typed.splice(0)) {
      all.set(bytes, end);
      end += bytes.byteLength;
    }
    return all;
  }
}
