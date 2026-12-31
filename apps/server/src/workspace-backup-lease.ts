import { z } from "zod";

const KEY = "sweep.json";
const HOLD_MS = 90_000;
const RENEW_MS = 20_000;
const lease = z.object({ until: z.int().nonnegative() });

/**
 * Runs one sweep at a time. A new capture frees the rows that the capture before it still reads, so a sweep that
 * starts during a slow one would break it, and the next one would break that. Returns false when another sweep
 * runs. A sweep that dies without releasing holds the others back for at most `HOLD_MS`.
 */
export async function withSweepLease(bucket: R2Bucket, run: () => Promise<void>): Promise<boolean> {
  const holder = crypto.randomUUID();
  const write = (until: number, onlyIf: R2Conditional) =>
    bucket.put(KEY, JSON.stringify({ holder, until }), { onlyIf });

  const current = await bucket.get(KEY);
  if (current && lease.parse(await current.json()).until > Date.now()) return false;
  let held = await write(
    Date.now() + HOLD_MS,
    current ? { etagMatches: current.etag } : { etagDoesNotMatch: "*" },
  );
  if (!held) return false;

  // One write at a time, so that each one names the version that the one before it left.
  let writing = Promise.resolve();
  const update = (until: () => number) => {
    writing = writing.then(async () => {
      if (!held) return;
      try {
        held = await write(until(), { etagMatches: held.etag });
      } catch (error) {
        console.error("Workspace backup sweep lease not renewed", { error: String(error) });
      }
    });
    return writing;
  };
  const timer = setInterval(() => void update(() => Date.now() + HOLD_MS), RENEW_MS);
  try {
    await run();
  } finally {
    clearInterval(timer);
    await update(() => 0);
  }
  return true;
}
