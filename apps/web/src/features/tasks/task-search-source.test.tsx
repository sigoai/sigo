import { itemScope, type Scope } from "@sigo/commands";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useTaskSearchSource, type TaskSearchSourceInput } from "./task-search-source.ts";

// In-flight remote Task search answers (SIGO-742) only count for the account, Scope, and sign-in they were asked for.
// The Service is the boundary faked here: each request stays pending until the test answers it.

const SERVICE = "https://sigo.example";

const service = vi.hoisted(() => ({
  signedIn: true,
  requests: [] as { url: URL; answer: (body: unknown) => void }[],
}));

vi.mock("../account/account-transport.ts", async (original) => ({
  ...(await original<typeof import("../account/account-transport.ts")>()),
  useAccountTransport: () =>
    service.signedIn
      ? {
          origin: SERVICE,
          fetch: (request: Request) =>
            new Promise<Response>((resolve) => {
              service.requests.push({
                url: new URL(request.url),
                answer: (body) => resolve(Response.json(body)),
              });
            }),
        }
      : undefined,
}));

vi.mock("../workspaces/workspaces-api.ts", async (original) => ({
  ...(await original<typeof import("../workspaces/workspaces-api.ts")>()),
  useCachedWorkspaceList: () => [{ id: "ws-1", name: "Payments" }],
}));

afterEach(() => {
  service.signedIn = true;
  service.requests.length = 0;
});

const checkoutHit = {
  workspaceId: "ws-1",
  taskId: "t-1",
  number: 1,
  identifier: "PAY-1",
  title: "Checkout redesign",
};

function renderSource(initial: TaskSearchSourceInput) {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook((input: TaskSearchSourceInput) => useTaskSearchSource(input), {
    initialProps: initial,
    wrapper,
  });
}

const searching = (overrides: { accountId?: string; scope?: Scope } = {}) =>
  ({
    open: true,
    query: "checkout",
    scope: overrides.scope,
    accountId: overrides.accountId ?? "user-alice",
    memory: undefined,
  }) satisfies TaskSearchSourceInput;

async function pendingRequest() {
  await waitFor(() => expect(service.requests).toHaveLength(1));
  return service.requests[0]!;
}

/** Lets a late answer reach the hook (fetch, JSON parse, Query cache) before asserting it was dropped. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

describe("remote Task search source", () => {
  it("shows an answer for the account, Scope, and query it was asked for", async () => {
    const { result } = renderSource(searching());
    const request = await pendingRequest();
    expect(request.url.searchParams.get("q")).toBe("checkout");
    act(() => request.answer({ hits: [checkoutHit], incomplete: false }));
    await waitFor(() => expect(result.current.items.map(({ title }) => title)).toHaveLength(1));
  });

  it("drops an in-flight answer after sign-out", async () => {
    const { result, rerender } = renderSource(searching());
    const request = await pendingRequest();
    service.signedIn = false;
    rerender(searching());
    request.answer({ hits: [checkoutHit], incomplete: false });
    await settle();
    expect(result.current.items).toEqual([]);
  });

  it("drops an in-flight answer after an account switch", async () => {
    const { result, rerender } = renderSource(searching());
    const request = await pendingRequest();
    rerender(searching({ accountId: "user-bob" }));
    request.answer({ hits: [checkoutHit], incomplete: false });
    await settle();
    expect(result.current.items).toEqual([]);
  });

  it("drops an in-flight answer after a Scope switch", async () => {
    const { result, rerender } = renderSource(searching());
    const request = await pendingRequest();
    rerender(searching({ scope: itemScope("space") }));
    request.answer({ hits: [checkoutHit], incomplete: false });
    await settle();
    expect(result.current.items).toEqual([]);
    // Back in a Scope that lists Tasks, the Tasks Scope asks again instead of reusing the root's late answer.
    rerender(searching({ scope: itemScope("task") }));
    await waitFor(() => expect(service.requests).toHaveLength(2));
    expect(result.current.items).toEqual([]);
  });
});
