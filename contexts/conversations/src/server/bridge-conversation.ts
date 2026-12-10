import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { z } from "zod";

// The record a Chat bridge keeps of its terminal's conversation: which one it is, the settings chosen in it, and which
// bridge has it open.

/** Settings chosen from Chat in a conversation, by setting id. */
export type Choices = Readonly<Record<string, string>>;

const recordSchema = z.object({
  sessionId: z.string().min(1).max(256),
  config: z.record(z.string().min(1).max(128), z.string().min(1).max(256)).optional(),
});
/** The conversation this terminal's bridge created before, and the settings chosen in it, from its record. */
export async function recordedSession(
  file: string | undefined,
): Promise<{ readonly sessionId: string; readonly config?: Choices | undefined } | undefined> {
  const text = file && (await readFile(file, "utf8").catch(() => undefined));
  if (!text) return undefined;
  try {
    return recordSchema.safeParse(JSON.parse(text)).data;
  } catch {
    // A damaged record names no conversation; the bridge starts a new one and records that.
    return undefined;
  }
}

export async function recordSession(
  file: string,
  sessionId: string,
  config?: Choices,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ sessionId, config }), { mode: 0o600 });
}

/** Whether process `pid` runs; EPERM means it runs as another user. */
function running(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/**
 * Claims conversation record `file` for this bridge, so one conversation never has two bridges (SIGO-498): false while
 * a running bridge holds it. A claim left by a bridge that was killed names a process that is gone, and is taken over.
 * shortcut: a reused pid reads as a running bridge, so a stale claim can refuse once until it is removed; check the
 * holder's socket too if that ever shows up.
 */
export async function claimConversation(file: string): Promise<boolean> {
  const lock = `${file}.lock`;
  const temp = `${lock}.${process.pid}`;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(temp, String(process.pid), { mode: 0o600 });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      // link is atomic and never replaces, so the claim always holds a whole pid.
      const linked = await link(temp, lock).then(
        () => true,
        () => false,
      );
      if (linked) return true;
      if (running(Number(await readFile(lock, "utf8").catch(() => "")))) return false;
      await rm(lock, { force: true });
    }
    return false;
  } finally {
    await rm(temp, { force: true });
  }
}

/** Gives up this bridge's claim on conversation record `file`. */
export async function releaseConversation(file: string): Promise<void> {
  const lock = `${file}.lock`;
  if ((await readFile(lock, "utf8").catch(() => "")) === String(process.pid))
    await rm(lock, { force: true });
}
