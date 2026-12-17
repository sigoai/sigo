// A computer whose layout answers come from plain layout values, for tests above the layout RPC client.
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import type { TopicState } from "@sigo/relay/channel-client";

import type { EnvironmentClient } from "../../environment/environment-api.ts";

interface LayoutSnapshot {
  readonly version: number;
  readonly value: unknown;
}

function document({ version, value }: LayoutSnapshot) {
  return { version, ...(value !== null && { valueJson: JSON.stringify(value) }) };
}

/** Reply of an applied edit. */
export function settled(snapshot: LayoutSnapshot, obsolete = false) {
  return {
    result: { case: "settled", value: { snapshot: document(snapshot), obsolete } },
  };
}

/** Reply of an edit that was based on an older version. */
export function conflict(snapshot: LayoutSnapshot) {
  return { result: { case: "conflict", value: { snapshot: document(snapshot) } } };
}

interface LayoutEditCall {
  readonly coreId: string;
  readonly version: number;
  readonly intent: { readonly case: string; readonly value: Record<string, unknown> };
}

interface LayoutComputerOptions {
  readonly environmentId: string;
  readonly via?: "local" | "relay";
  readonly read?: (coreId: string) => LayoutSnapshot;
  readonly edit?: (edit: LayoutEditCall) => unknown;
  /** Answers any other unary call by its method name. */
  readonly other?: (method: string, input: Record<string, unknown>) => unknown;
}

/** Records layout reads, edits, and subscriptions; `push` publishes layouts to open subscriptions. */
export function layoutComputer({
  environmentId,
  via = "local",
  read = () => ({ version: 1, value: { spaces: [] } }),
  edit,
  other,
}: LayoutComputerOptions) {
  const reads: string[] = [];
  const edits: LayoutEditCall[] = [];
  const subscriptions: unknown[] = [];
  const listeners = new Set<(state: TopicState<unknown>) => void>();
  let seq = 0;
  const generation = crypto.randomUUID();

  const rpc = createFakeRpcClient(({ method, input }) => {
    if (method === "ReadLayout") {
      const coreId = String(input.coreId);
      reads.push(coreId);
      return { snapshot: document(read(coreId)) };
    }
    if (method === "EditLayout") {
      const call = input as unknown as LayoutEditCall;
      edits.push(call);
      return edit?.(call);
    }
    return other?.(method, input);
  });

  async function* topic(target: unknown, signal: AbortSignal): AsyncGenerator<TopicState<unknown>> {
    subscriptions.push(target);
    const states: TopicState<unknown>[] = [];
    let wake = () => {};
    const listener = (state: TopicState<unknown>) => {
      states.push(state);
      wake();
    };
    listeners.add(listener);
    signal.addEventListener("abort", () => wake(), { once: true });
    try {
      while (!signal.aborted) {
        const state = states.shift();
        if (state) yield state;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    } finally {
      listeners.delete(listener);
    }
  }

  const client = {
    target:
      via === "local"
        ? { via, environmentId }
        : { via, environmentId, service: new URL("https://layout.test") },
    rpc,
    topic,
  } as unknown as EnvironmentClient;

  return {
    client,
    reads,
    edits,
    subscriptions,
    push(value: Record<string, unknown>) {
      const state = { live: true, cursor: { generation, seq: ++seq }, value };
      for (const listener of listeners) listener(state);
    },
  };
}
