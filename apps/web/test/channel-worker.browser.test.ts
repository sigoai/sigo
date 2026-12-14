import { expect, test } from "vitest";
import { commands } from "vitest/browser";

declare module "vitest/browser" {
  interface BrowserCommands {
    sharedInbox(): Promise<string | null>;
  }
}

test("a SharedWorker closes a departed tab stream while keeping another tab live", async () => {
  await expect(commands.sharedInbox()).resolves.toBe("true");
});
