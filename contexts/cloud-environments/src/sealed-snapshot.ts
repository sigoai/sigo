import { decryptE2eJson } from "./contract.ts";

/** Result of opening a sealed snapshot: the envelope plus its decrypted payload, or `null` plaintext when it cannot be read. */
export interface OpenedSealedSnapshot<E, T> {
  readonly envelope: E;
  readonly plaintext: T | null;
}

export interface OpenSealedSnapshotInput<E extends { readonly ciphertext: string }, T> {
  /** Access fence. Checked first, after the key load, after the fetch, and after the decrypt. */
  readonly live: () => boolean;
  /** Loads the environment snapshot key from the shell's key store. A rejection counts as a missing key. */
  readonly loadKey: () => string | undefined | Promise<string | undefined>;
  /** Fetches the envelope as a holder of the key, which the Service requires for the ciphertext. */
  readonly fetchEnvelope: (keyBase64Url: string | undefined) => Promise<E | null>;
  readonly aad: (envelope: E) => string;
  readonly schema: { parse(value: unknown): T };
}

/**
 * Fetch, decrypt, and parse an E2E-encrypted snapshot behind an access fence.
 *
 * - Returns `null` whenever `live()` is false at any checkpoint, or when there is no envelope.
 * - Returns `{ envelope, plaintext: null }` when the key is missing or decrypt/parse fails.
 */
export async function openSealedSnapshot<E extends { readonly ciphertext: string }, T>(
  input: OpenSealedSnapshotInput<E, T>,
): Promise<OpenedSealedSnapshot<E, T> | null> {
  if (!input.live()) return null;
  let keyBase64Url: string | undefined;
  try {
    keyBase64Url = await input.loadKey();
  } catch {
    keyBase64Url = undefined;
  }
  if (!input.live()) return null;
  const envelope = await input.fetchEnvelope(keyBase64Url);
  if (!envelope || !input.live()) return null;
  if (!keyBase64Url) return { envelope, plaintext: null };
  let plaintext: T | null;
  try {
    const decrypted = await decryptE2eJson({
      keyBase64Url,
      aad: input.aad(envelope),
      ciphertext: envelope.ciphertext,
    });
    if (!input.live()) return null;
    plaintext = input.schema.parse(decrypted);
  } catch {
    plaintext = null;
  }
  return input.live() ? { envelope, plaintext } : null;
}
