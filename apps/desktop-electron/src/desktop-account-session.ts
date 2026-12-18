import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

import { accountProviderSchema } from "@sigo/accounts/contract";
import { safeStorage } from "electron";
import { z } from "zod";

export const storedSessionSchema = z.object({
  service: z.string(),
  token: z.string().min(1),
  account: z.object({ id: z.string(), name: z.string(), email: z.string() }),
  provider: accountProviderSchema.optional(),
});
export type StoredSession = z.infer<typeof storedSessionSchema>;

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    state: randomBytes(16).toString("base64url"),
  };
}

/** Encrypts the Account session with the OS keychain; falls back to memory-only when unavailable. */
export class AccountSessionStore {
  readonly #file: string;

  constructor(file: string) {
    this.#file = file;
  }

  read(service: URL): StoredSession | undefined {
    if (!safeStorage.isEncryptionAvailable()) return;
    try {
      const decrypted = safeStorage.decryptString(readFileSync(this.#file));
      const parsed = storedSessionSchema.safeParse(JSON.parse(decrypted));
      return parsed.success && parsed.data.service === service.origin ? parsed.data : undefined;
    } catch {
      // Not saved yet, file corrupted, or keychain changed: treat as signed out.
      return;
    }
  }

  write(session: StoredSession): void {
    if (!safeStorage.isEncryptionAvailable()) return;
    try {
      writeFileSync(this.#file, safeStorage.encryptString(JSON.stringify(session)), {
        mode: 0o600,
      });
    } catch (error: unknown) {
      console.error(error);
      rmSync(this.#file, { force: true });
    }
  }

  clear(): void {
    rmSync(this.#file, { force: true });
  }
}
