import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { afterEach, expect, test, vi } from "vitest";

const { clearMobileEnvironment } = vi.hoisted(() => ({
  clearMobileEnvironment: vi.fn(async () => undefined),
}));
vi.mock("./security/access-scopes.ts", () => ({ clearMobileEnvironment }));

import { chatClientFor } from "./chat-client.ts";
import { fakeEnvironmentConnection } from "./test/environment-connection.ts";

const reference = { environmentId: "env", coreId: "core", terminalId: "t1" };

function connection(
  watch: (signal: AbortSignal | undefined) => AsyncIterable<unknown>,
  signal = new AbortController().signal,
) {
  const access = { scope: { origin: "https://sigo.example", environmentId: "env" }, signal };
  return fakeEnvironmentConnection({
    access,
    rpc: createFakeRpcClient(
      () => ({}),
      (call) => watch(call.signal),
    ),
  });
}

afterEach(() => void vi.clearAllMocks());

test("a computer has one chat client, which lets go of its streams when access ends", async () => {
  const lease = new AbortController();
  const signals: (AbortSignal | undefined)[] = [];
  const environment = connection(async function* (signal) {
    signals.push(signal);
    yield { update: { case: "full", value: { agentName: "Codex", status: {} } } };
    await new Promise((resolve) => signal?.addEventListener("abort", resolve));
  }, lease.signal);
  const chat = chatClientFor(environment).terminal(reference);
  expect(chatClientFor(environment).terminal(reference)).toBe(chat);
  chat.watch(30);
  await vi.waitFor(() => expect(chat.store.getState().state?.agentName).toBe("Codex"));
  lease.abort();
  expect(signals.map((signal) => signal?.aborted)).toEqual([true]);
  expect(chat.watched).toBe(false);
});

test("a computer that takes this device's access away is forgotten here", async () => {
  const environment = connection(() => {
    throw new DaemonRpcError(StatusCode.PERMISSION_DENIED, "", "revoked");
  });
  const chat = chatClientFor(environment).terminal(reference);
  chat.watch(30);
  await vi.waitFor(() => expect(chat.store.getState().connection).toBe("ended"));
  expect(clearMobileEnvironment).toHaveBeenCalledExactlyOnceWith(environment.access);
});
