import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";

import type { EnvironmentClient } from "./environment-api.ts";
import { resolveEnvironmentSession } from "./environment-context.ts";
import { useComputerLayouts, useFollowLayouts } from "./layout-watch.ts";

const layout = (name: string) => ({
  version: 1,
  value: { spaces: [{ id: "s1", name, tabs: [] }] },
});

/** A computer that publishes these layouts, one each time `next` is called. */
function computer(values: readonly unknown[]) {
  let subscriptions = 0;
  let at = 0;
  const steps = values.map(() => {
    let resolve = () => {};
    const promise = new Promise<void>((done) => (resolve = done));
    return { promise, resolve };
  });
  const { client: real } = resolveEnvironmentSession({
    service: new URL("https://service.example"),
    environmentId: "e1",
  })!;
  const client: EnvironmentClient = {
    ...real,
    access: undefined,
    async *topic(_topic, signal) {
      subscriptions += 1;
      for (const [index, value] of values.entries()) {
        await steps[index]?.promise;
        signal?.throwIfAborted();
        yield { live: true, value };
      }
      await new Promise((_, reject) =>
        signal?.addEventListener("abort", () => reject(new Error("left"))),
      );
    },
  };
  return {
    client,
    next: () => steps[at++]?.resolve(),
    subscriptions: () => subscriptions,
  };
}

test("layouts that this browser cannot read are said to be unreadable, until it can read them", async () => {
  const { client, next, subscriptions } = computer([
    { c1: layout("Shop") },
    { c1: { version: 2, value: { spaces: "a newer shape" } } },
    { c1: layout("Store") },
  ]);
  const queryClient = createTestQueryClient();
  const { result } = renderHook(
    () => {
      useFollowLayouts(client, ["c1"]);
      return useComputerLayouts(client, ["c1"]);
    },
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    },
  );
  next();
  await waitFor(() => expect(result.current?.spaces["c1"]?.[0]?.name).toBe("Shop"));
  expect(result.current?.unreadable).toBeUndefined();

  next();
  await waitFor(() => expect(result.current?.unreadable).toBe(true));
  // The last places stay on screen, and the same bytes are not asked for again and again.
  expect(result.current?.spaces["c1"]?.[0]?.name).toBe("Shop");
  expect(subscriptions()).toBe(1);

  next();
  await waitFor(() => expect(result.current?.spaces["c1"]?.[0]?.name).toBe("Store"));
  expect(result.current?.unreadable).toBeUndefined();
});
