import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { expect, it, vi } from "vitest";

const deleteBot = vi.hoisted(() => vi.fn());

vi.mock("@sigo/bots/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sigo/bots/client")>()),
  deleteBot,
  exportBotMigration: async () => ({
    status: "ready",
    migrationId: "migration-1",
    botId: "bot_1",
    sourceEnvironmentId: "source",
    ciphertext: "sealed",
    contentHash: "hash",
    keyBase64Url: "key",
  }),
  importBotMigration: async () => {
    throw new DaemonRpcError(
      StatusCode.INVALID_ARGUMENT,
      "invalid_bundle",
      "Migration bundle version or botId mismatch.",
    );
  },
}));
vi.mock("../environment/environment-api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../environment/environment-api.ts")>()),
  computerClient: () => ({ rpc: {} }),
}));
vi.mock("./cloud-client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./cloud-client.ts")>()),
  resolveCloudClientOptions: () => undefined,
}));

const { executeBotMigration } = await import("./cloud-api.ts");

it("names the update when the destination is too old for the Bot, and leaves the Bot in place", async () => {
  const move = executeBotMigration({
    workbench: {} as Parameters<typeof executeBotMigration>[0]["workbench"],
    sourceEnvironmentId: "source",
    targetEnvironmentId: "target",
    targetRuntime: "local",
    botId: "bot_1",
  });
  await expect(move).rejects.toThrow(
    "Update Sigo on the destination computer, then move this Bot again.",
  );
  expect(deleteBot).not.toHaveBeenCalled();
});
