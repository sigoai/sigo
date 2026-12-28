import { useSendFirstBotMessage } from "@sigo/bots/headless";
import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { expect, test } from "vitest";

test("the same words tried again are the same message, and other words are another one", async () => {
  const asked: unknown[] = [];
  const rpc = createFakeRpcClient(({ input }) => {
    asked.push(input);
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "the answer was lost");
  });
  const none = async () => Promise.reject(new Error("no snapshot"));
  const snapshots = {
    readPresence: none,
    readConversation: none,
    readArchivePage: none,
  };
  let made = 0;
  const { result } = renderHook(
    () =>
      useSendFirstBotMessage(
        { environmentId: "env-1", environmentKey: "relay:env-1", rpc, snapshots },
        () => `op-${++made}`,
      ),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={createTestQueryClient()}>{children}</QueryClientProvider>
      ),
    },
  );
  for (const text of ["Watch the build", "Watch the build", "Watch the tests"])
    await expect(result.current.mutateAsync(text)).rejects.toThrow("the answer was lost");
  expect(asked).toMatchObject([
    { text: "Watch the build", operationId: "op-1" },
    { text: "Watch the build", operationId: "op-1" },
    { text: "Watch the tests", operationId: "op-2" },
  ]);
});
