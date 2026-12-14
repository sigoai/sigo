import type { Bytes } from "./bytes.ts";
import type { CarrierInbox } from "./carrier.ts";
import { type CipherState, TAG_SIZE } from "./noise.ts";

export const AUTH_ACK = 0;
const REKEY = 1;
const MAX_RECORDS_PER_KEY = 4096;
const REKEY_INTERVAL_MS = 60 * 60 * 1000;

export interface RekeyOptions {
  /** Request earlier outbound rotation. The peer accepts authenticated rotation markers at any point. */
  rekeyAfterFrames?: number;
}

export interface Transport {
  readonly frameSize: number;
  rotateIfDue?(): Promise<boolean>;
  send(bytes: Bytes): Promise<void>;
  next(): Promise<Bytes>;
}

export function validateRekey(options: RekeyOptions): number {
  const threshold = options.rekeyAfterFrames ?? MAX_RECORDS_PER_KEY;
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > MAX_RECORDS_PER_KEY) {
    throw new Error("Invalid rekey threshold.");
  }
  return threshold;
}

export function noiseTransport(
  inbox: CarrierInbox,
  outbound: CipherState,
  inbound: CipherState,
  threshold: number,
): Transport {
  let sent = 0;
  let lastRotation = performance.now();
  let received = 0;

  return {
    frameSize: inbox.limit - TAG_SIZE,
    async rotateIfDue() {
      if (sent < threshold && (sent === 0 || performance.now() - lastRotation < REKEY_INTERVAL_MS))
        return false;
      await inbox.send(await outbound.seal(Uint8Array.of(REKEY)));
      await outbound.rekey();
      sent = 0;
      lastRotation = performance.now();
      return true;
    },
    async send(bytes) {
      await inbox.send(await outbound.seal(bytes));
      sent += 1;
    },
    async next() {
      for (;;) {
        const bytes = await inbound.open(await inbox.next());
        if (bytes[0] === REKEY) {
          if (bytes.length !== 1 || received === 0) throw new Error("Invalid Noise rekey record.");
          await inbound.rekey();
          received = 0;
        } else {
          if (received >= MAX_RECORDS_PER_KEY)
            throw new Error("Noise peer exceeded its rekey limit.");
          received += 1;
          return bytes;
        }
      }
    },
  };
}
