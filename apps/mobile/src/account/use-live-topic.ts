import { TopicReader } from "@sigo/relay/channel-client";
import { useEffect, useEffectEvent, useRef } from "react";

import type { EnvironmentConnection } from "../environment/connection.ts";

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    if (signal.aborted) finish();
    else signal.addEventListener("abort", finish, { once: true });
  });
}

/** Reconnect while the visible, authorized consumer still owns the subscription. */
export function useLiveTopic<Value>(options: {
  connection: EnvironmentConnection;
  key: string;
  active: boolean;
  retryToken?: number | undefined;
  subscribe: (reader: TopicReader<Value>, signal: AbortSignal) => AsyncIterable<Value>;
  publish: (value: Value) => void;
}): void {
  const { connection, key, active, retryToken } = options;
  const subscribe = useEffectEvent(options.subscribe);
  const publish = useEffectEvent(options.publish);
  const current = useRef<{
    connection: EnvironmentConnection;
    key: string;
    reader: TopicReader<Value>;
  }>(undefined);

  useEffect(() => {
    if (current.current?.connection !== connection || current.current.key !== key)
      current.current = { connection, key, reader: new TopicReader<Value>() };
    if (!active) return;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const { reader } = current.current;
    let retry = 500;
    async function run() {
      while (!signal.aborted) {
        try {
          for await (const value of subscribe(reader, signal)) {
            if (signal.aborted) return;
            retry = 500;
            publish(value);
          }
        } catch {
          // Keep the last authorized view while a new subscription catches up.
        }
        await pause(retry, signal);
        retry = Math.min(retry * 2, 10_000);
      }
    }
    void run();
    return () => lifetime.abort();
  }, [connection, key, active, retryToken]);
}
