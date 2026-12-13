import { expect, test } from "vitest";
import { commands } from "vitest/browser";

declare module "vitest/browser" {
  interface BrowserCommands {
    sharedInbox(): Promise<string | null>;
  }
}

test("a SharedWorker serves the signed-in scope after another tab closes", async () => {
  await expect(commands.sharedInbox()).resolves.toBe("true");
});
