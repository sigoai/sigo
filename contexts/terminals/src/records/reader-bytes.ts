import { controlHolderSchema, type ControlHolder } from "../control-holder.ts";
import { checkBytes, checkGrid, MAX_STRING_BYTES, NULL_NAME, outOfRange } from "./fields.ts";
import { TerminalRecordError } from "./format.ts";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

export class Reader {
  readonly #view: DataView;
  readonly #bytes: Uint8Array;
  #offset = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  u8(): number {
    this.#need(1);
    return this.#view.getUint8(this.#offset++);
  }
  hex(length: number): string {
    let hex = "";
    for (let at = 0; at < length; at++) hex += this.u8().toString(16).padStart(2, "0");
    return hex;
  }
  u16(): number {
    this.#need(2);
    const value = this.#view.getUint16(this.#offset, true);
    this.#offset += 2;
    return value;
  }
  u32(): number {
    this.#need(4);
    const value = this.#view.getUint32(this.#offset, true);
    this.#offset += 4;
    return value;
  }
  #f64(): number {
    this.#need(8);
    const value = this.#view.getFloat64(this.#offset, true);
    this.#offset += 8;
    return value;
  }
  time(): number {
    const value = this.#f64();
    if (!Number.isFinite(value) || value <= 0) outOfRange("write time");
    return value;
  }
  cursor(): { id: string; offset: number } {
    const id = this.str();
    const offset = this.#f64();
    if (!id || !Number.isSafeInteger(offset) || offset < 0) outOfRange("resume cursor");
    return { id, offset };
  }
  id(name: string, min = 1): number {
    const value = this.u32();
    if (value < min) outOfRange(name);
    return value;
  }
  grid(): { cols: number; rows: number } {
    const cols = this.u16();
    const rows = this.u16();
    checkGrid(cols, rows);
    return { cols, rows };
  }
  flag(name: string): boolean {
    const value = this.u8();
    if (value > 1) outOfRange(name);
    return value === 1;
  }
  code<T>(values: readonly T[], name: string, offset = 1): T {
    const value = values[this.u8() - offset];
    if (value === undefined) outOfRange(name);
    return value;
  }
  str(length: number = this.u16(), maxBytes: number = MAX_STRING_BYTES): string {
    if (length > maxBytes) outOfRange("string");
    const raw = this.#take(length);
    try {
      return utf8.decode(raw);
    } catch {
      return outOfRange("string encoding");
    }
  }
  holder(): ControlHolder {
    const kind = this.u8();
    if (kind === 1) return { kind: "computer" };
    if (kind !== 2) outOfRange("holder");
    const length = this.u16();
    const holder = controlHolderSchema.safeParse({
      kind: "device",
      name: length === NULL_NAME ? null : this.str(length),
    });
    if (!holder.success) outOfRange("holder name");
    return holder.data;
  }
  /** Remaining bytes, checked against the payload cap (copied out without referencing the caller's buffer). */
  rest(max: number, name: string): Uint8Array {
    const data = this.#take(this.#bytes.length - this.#offset).slice();
    checkBytes(data, max, name);
    return data;
  }
  end(): void {
    if (this.#offset !== this.#bytes.length) outOfRange("trailing bytes");
  }
  #take(length: number): Uint8Array {
    this.#need(length);
    const part = this.#bytes.subarray(this.#offset, this.#offset + length);
    this.#offset += length;
    return part;
  }
  #need(length: number) {
    if (this.#offset + length > this.#bytes.length)
      throw new TerminalRecordError("truncated", "field");
  }
}
