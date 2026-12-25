// A computer whose ChatService sends what a test gives it and records what it is asked.
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { act } from "react";

import { CHAT_ROWS, IDLE } from "../dev/gallery/chat-states.ts";
import { fakeEnvironmentConnection } from "./environment-connection.ts";

/** The whole state of a chat, as `Watch` sends it first. */
export const chatFull = (status: object = IDLE, rows: readonly object[] = CHAT_ROWS) => ({
  update: {
    case: "full",
    value: {
      agent: "claude",
      agentName: "Claude Code",
      conversation: "c1",
      rows,
      status,
      mayType: true,
    },
  },
  now: Date.now(),
});

export function chatComputer(first: object | Error = chatFull()) {
  const calls: FakeRpcCall[] = [];
  const watches: FakeRpcCall[] = [];
  const replies: Record<string, unknown> = {};
  let push: (update: object) => void = () => undefined;
  const lease = new AbortController();
  const environment = fakeEnvironmentConnection({
    access: {
      scope: { origin: "https://chat.test", environmentId: "env" },
      signal: lease.signal,
    },
    rpc: createFakeRpcClient(
      (call) => {
        calls.push(call);
        return replies[call.method] ?? {};
      },
      async function* (call) {
        watches.push(call);
        if (first instanceof Error) throw first;
        yield first;
        while (!call.signal?.aborted)
          yield await new Promise<object>((resolve) => (push = resolve));
      },
    ),
  });
  return {
    environment,
    /** Ends this device's access. */
    lease,
    /** What was sent with each call of this method. */
    calls: (method: string) =>
      calls.filter((call) => call.method === method).map(({ input }) => input),
    /** Answers by method; without one, everything works. */
    replies,
    /** How many rows each open stream asked for. */
    watching: () => watches.filter(({ signal }) => !signal?.aborted).map(({ input }) => input.rows),
    update: (next: object) => act(async () => push(next)),
  };
}

export type ChatComputer = ReturnType<typeof chatComputer>;
