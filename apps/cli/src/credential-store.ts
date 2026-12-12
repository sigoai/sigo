import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import {
  clearCompletionScope,
  publishCompletionScope,
  readCompletionScope,
} from "./completion-cache.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";

export interface AccountKeychain {
  get(options: { service: string; name: string }): Promise<string | null>;
  set(options: { service: string; name: string; value: string }): Promise<void>;
  delete(options: { service: string; name: string }): Promise<boolean>;
}

const accountCredentialFields = {
  kind: z.enum(["session", "personal_access_token"]),
  bearer: z.string().min(1),
};
const credentialSchema = z.strictObject({
  ...accountCredentialFields,
  accountId: z.string().min(1),
  receiptId: z.uuid().optional(),
});
export type StoredAccountCredential = z.infer<typeof credentialSchema>;
export type AccountCredential = Pick<StoredAccountCredential, "kind" | "bearer">;

export function credentialReceipt(credential: StoredAccountCredential): string {
  return credential.receiptId ?? "legacy";
}

const keychainService = "sh.sigo.cli";
const fallbackWarning =
  "Secret Service is unavailable. Sigo uses a private plaintext credential file. Your OS user, administrators, and backups can access it.";

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function secretServiceUnavailable(error: unknown): boolean {
  return (
    process.platform === "linux" &&
    error instanceof Error &&
    /libsecret not available|Cannot autolaunch D-Bus without X11 \$DISPLAY|Unable to autolaunch a dbus-daemon without a \$DISPLAY|Cannot spawn a message bus without a machine-id|The name org\.freedesktop\.secrets was not provided by any \.service files/i.test(
      error.message,
    )
  );
}

async function privateDirectory(path: string, create: boolean) {
  if (create) await mkdir(path, { mode: 0o700, recursive: true });
  const stat = await lstat(path).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new Error("Credential directory is not private.");
  }
  return true;
}

async function remove(path: string) {
  await unlink(path).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
}

async function readPrivateFile(path: string) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: unknown) => {
    if (!missing(error)) throw error;
  });
  if (!file) return null;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600) {
      throw new Error("Credential file is not private.");
    }
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

async function writePrivateFile(path: string, value: string) {
  const temporary = `${path}.${randomUUID()}`;
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.chmod(0o600);
      await file.writeFile(value);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } finally {
    await remove(temporary);
  }
}

function parseCredential(value: string | null): StoredAccountCredential | undefined {
  if (value === null) return;
  try {
    const parsed: unknown = JSON.parse(value);
    return credentialSchema.safeParse(parsed).data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

export async function accountCredentialStore(
  context: Pick<CliContext, "runtime" | "stateDirectory"> & Partial<Pick<CliContext, "output">>,
  service: URL,
) {
  const { accountKeychain } = context.runtime;
  if (!accountKeychain) {
    throw new CliFailure(
      "failed",
      "The account credential store requires the standalone Sigo executable.",
      "sigo --help",
    );
  }
  const keychain: AccountKeychain = accountKeychain;
  const state = resolve(context.stateDirectory);
  const canonical = await realpath(state).catch((error: unknown) => {
    if (!missing(error)) throw error;
    return state;
  });
  const name = createHash("sha256")
    .update(canonical)
    .update("\0")
    .update(service.origin)
    .digest("hex");
  const key = { service: keychainService, name };
  const directory = join(state, "cli-credentials");
  const path = join(directory, createHash("sha256").update(service.origin).digest("hex") + ".json");

  async function fallbackDirectory(create: boolean) {
    return (await privateDirectory(state, create)) && (await privateDirectory(directory, create));
  }

  async function removeFallback() {
    if (process.platform !== "linux") return;
    const stat = await lstat(directory).catch((error: unknown) => {
      if (!missing(error)) throw error;
    });
    if (stat && (await fallbackDirectory(false))) await remove(path);
  }

  function publishScope(credential: StoredAccountCredential): void {
    try {
      publishCompletionScope(state, {
        service: service.origin,
        accountId: credential.accountId,
        receiptId: credentialReceipt(credential),
      });
    } catch {
      // Credentials remain usable when the optional offline catalog cannot be written.
    }
  }

  async function read(): Promise<StoredAccountCredential | undefined> {
    let value: string | null;
    try {
      value = await keychain.get(key);
    } catch (error) {
      if (!secretServiceUnavailable(error)) throw error;
      value = (await fallbackDirectory(false)) ? await readPrivateFile(path) : null;
    }
    return parseCredential(value);
  }

  async function update<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(state, { mode: 0o700, recursive: true });
    const info = await lstat(state);
    // Only private state can carry an offline catalog.
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
      return operation();
    using lock = new DatabaseSync(join(state, "cli-credentials.lock"), { timeout: 0 });
    const deadline = performance.now() + 2000;
    for (;;) {
      try {
        lock.exec("BEGIN IMMEDIATE");
        break;
      } catch (error: unknown) {
        if (
          !(error instanceof Error) ||
          !("errcode" in error) ||
          error.errcode !== 5 ||
          performance.now() >= deadline
        )
          throw error;
        await delay(25);
      }
    }
    return await operation();
  }

  return {
    async read() {
      const credential = await read();
      if (
        credential &&
        !readCompletionScope(state, service.origin) &&
        process.env.SIGO_TOKEN === undefined
      ) {
        // Backfill the local receipt for credentials stored by an earlier CLI.
        await update(async () => {
          const current = await read();
          if (current) publishScope(current);
        }).catch(() => undefined);
      }
      return credential;
    },
    async write(credential: StoredAccountCredential): Promise<void> {
      await update(async () => {
        const value = JSON.stringify(credential);
        clearCompletionScope(state, service.origin);
        try {
          await keychain.set({ ...key, value });
        } catch (error) {
          if (!secretServiceUnavailable(error)) throw error;
          if (!(await fallbackDirectory(true)))
            throw new Error("Credential directory unavailable.", { cause: error });
          await writePrivateFile(path, value);
          context.output?.progress(fallbackWarning);
          publishScope(credential);
          return;
        }
        await removeFallback();
        publishScope(credential);
      });
    },
    async clear(): Promise<void> {
      await update(async () => {
        clearCompletionScope(state, service.origin);
        try {
          await keychain.delete(key);
        } catch (error) {
          if (!secretServiceUnavailable(error)) throw error;
        }
        await removeFallback();
      });
    },
  };
}
