import { expect } from "@playwright/test";
import { z } from "zod";

import type { NativeDesktopClient } from "./desktop-native-fixture.ts";

const waitingSchema = z.object({
  counts: z.object({ bots: z.number(), terminals: z.number(), workspaces: z.number() }),
  things: z.array(z.object({ key: z.string(), since: z.number(), name: z.string() })),
  last: z.string().nullish(),
});

/** Everything that waits for the person, as the shell client lists it: the only place that counts. */
export async function readWaiting(client: NativeDesktopClient) {
  return waitingSchema.parse(await client.call("inbox.waiting"));
}

/** Chooses `Next that needs you` from the menu bar once the window knows how many wait. */
export async function openNext(client: NativeDesktopClient, waiting: number) {
  await expect.poll(() => countWaiting(client), { timeout: 25_000 }).toBe(waiting);
  const item = ["Terminal", "Navigation", "Next that needs you  ⇧⌘J"];
  expect(await client.applicationMenuItem(item, true)).toBe(true);
}

/** How many things wait in all three Places together. */
export async function countWaiting(client: NativeDesktopClient): Promise<number> {
  const { bots, terminals, workspaces } = (await readWaiting(client)).counts;
  return bots + terminals + workspaces;
}
