// One deployment or rollback at a time in each environment, whether GitHub or a Mac runs it (ADR-0138).
import { randomUUID } from "node:crypto";

import { z } from "zod";

import { summary } from "./output.ts";
import type { ReleaseEnvironment } from "./plan.ts";
import { stateObjects } from "./state-objects.ts";

const MINUTE = 60_000;
/** No job may run longer (`promote-official-service.yml`), so an older lock was left by a run that died. */
const ABANDONED_MS = 30 * MINUTE;
/** A holder stops changing Workers this long after it took the lock, well before another may take it. */
const HOLD_MS = 25 * MINUTE;
const WAIT_MS = 10 * MINUTE;
const POLL_MS = 5_000;

const lockSchema = z.strictObject({
  schema: z.literal(1),
  holder: z.string().min(1),
  token: z.uuid(),
});

export interface ReleaseLock {
  /** Throws when this run may have lost the lock, for example because the Mac slept. */
  readonly assertHeld: () => void;
}

interface HeldLock {
  readonly holder: string;
  readonly token: string;
  readonly etag: string;
  readonly ageMs: number;
}

type StateObjects = Awaited<ReturnType<typeof stateObjects>>;

const lockKey = (env: ReleaseEnvironment) => `lock-${env}.json`;

async function read(objects: StateObjects, env: ReleaseEnvironment): Promise<HeldLock | null> {
  const response = await objects("GET", lockKey(env));
  if (response.status === 404) return null;
  if (!response.ok)
    throw new Error(`Reading the ${env} release lock failed (HTTP ${response.status})`);
  const { holder, token } = lockSchema.parse(await response.json());
  // Both times come from R2, so the clock of this machine does not matter.
  const ageMs =
    Date.parse(response.headers.get("date") ?? "") -
    Date.parse(response.headers.get("last-modified") ?? "");
  const etag = response.headers.get("etag");
  if (!etag || Number.isNaN(ageMs)) throw new Error(`The ${env} release lock has no version`);
  return { holder, token, etag, ageMs };
}

/** Who deploys to `env` now. Needs only read access. */
export async function lockHolder(env: ReleaseEnvironment, token?: string) {
  const lock = await read(await stateObjects(token), env);
  return lock && lock.ageMs < ABANDONED_MS ? lock.holder : null;
}

async function acquire(objects: StateObjects, env: ReleaseEnvironment, holder: string) {
  const token = randomUUID();
  const body = JSON.stringify({ schema: 1, holder, token });
  const deadline = Date.now() + WAIT_MS;
  let condition: Record<string, string> = { "if-none-match": "*" };
  let announced: string | undefined;
  for (;;) {
    const response = await objects("PUT", lockKey(env), { headers: condition, body });
    await response.body?.cancel();
    if (response.ok) return token;
    if (response.status !== 412)
      throw new Error(`Taking the ${env} release lock failed (HTTP ${response.status})`);
    const current = await read(objects, env);
    if (current?.token === token) return token;
    condition = { "if-none-match": "*" };
    if (!current) continue;
    if (current.ageMs >= ABANDONED_MS) {
      summary(`- Taking over the ${env} release lock that ${current.holder} left behind`);
      condition = { "if-match": current.etag };
      continue;
    }
    if (Date.now() >= deadline)
      throw new Error(`${current.holder} still deploys to ${env}. Try again when it is done.`);
    if (announced !== current.holder) summary(`- Waiting for ${current.holder} to leave ${env}`);
    announced = current.holder;
    await new Promise((done) => setTimeout(done, POLL_MS));
  }
}

async function leave(objects: StateObjects, env: ReleaseEnvironment, token: string) {
  try {
    const current = await read(objects, env);
    if (current?.token !== token) return;
    const response = await objects("DELETE", lockKey(env));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    // The result of the release stands. The lock ends by itself.
    summary(
      `- WARNING: The ${env} release lock stays for up to 30 minutes. ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Runs `use` while no other run can deploy to `env`. */
export async function withReleaseLock<T>(
  env: ReleaseEnvironment,
  holder: string,
  use: (lock: ReleaseLock) => Promise<T>,
): Promise<T> {
  const objects = await stateObjects();
  const token = await acquire(objects, env, holder);
  const until = Date.now() + HOLD_MS;
  try {
    return await use({
      assertHeld() {
        if (Date.now() >= until)
          throw new Error(`This run held the ${env} release lock for too long. Run a new release.`);
      },
    });
  } finally {
    await leave(objects, env, token);
  }
}
