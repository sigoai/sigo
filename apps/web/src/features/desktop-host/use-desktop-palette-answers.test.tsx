import type {
  DesktopBridgePaletteSearchRequestEvent,
  DesktopBridgePaletteSearchResponseInput,
} from "@sigo/desktop-bridge";
import { createTestQueryClient } from "@sigo/state/testing";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import type { DesktopHost } from "./desktop-host.ts";
import type { DesktopPaletteSearchSources } from "./desktop-palette-search.ts";
import { useDesktopPaletteAnswers } from "./use-desktop-palette-answers.ts";

// The Service is the boundary faked here: each search stays pending until the test answers it.

const SERVICE = "https://sigo.example";

const searches = vi.hoisted(
  () => [] as { query: string | null; answer: (body: unknown) => void }[],
);

vi.mock("../account/account-transport.ts", async (original) => ({
  ...(await original<typeof import("../account/account-transport.ts")>()),
  useAccountTransport: () => ({
    origin: SERVICE,
    fetch: (request: Request) =>
      new Promise<Response>((resolve) => {
        searches.push({
          query: new URL(request.url).searchParams.get("q"),
          answer: (body) => resolve(Response.json(body)),
        });
      }),
  }),
}));

vi.mock("../preferences/palette-account.ts", async (original) => ({
  ...(await original<typeof import("../preferences/palette-account.ts")>()),
  usePaletteAccount: () => ({ origin: SERVICE, accountId: "user-alice" }),
}));

afterEach(() => {
  searches.length = 0;
});

const sources: DesktopPaletteSearchSources = {
  taskItems: [
    {
      ref: { kind: "task", workspaceId: "ws-1", taskId: "t-1" },
      title: "PAY-1 Checkout redesign",
      searchTerms: [],
      wordMatch: { labels: [] },
      primaryCommand: "open-task",
      enterable: false,
    },
  ],
  workspaceItems: [],
  explainers: [],
  workspace: { name: "Payments", address: "payments" },
};

const hit = (workspaceId: string, taskId: string, identifier: string, title: string) => ({
  workspaceId,
  taskId,
  number: 1,
  identifier,
  title,
});

function renderAnswers() {
  const client = createTestQueryClient();
  client.setQueryData(workspacesQueryKeys.list(SERVICE), [
    { id: "ws-1", name: "Payments", address: "payments" },
    { id: "ws-2", name: "Shop", address: "shop" },
  ]);
  client.setQueryDefaults(workspacesQueryKeys.list(SERVICE), { staleTime: Infinity });
  let search: (event: DesktopBridgePaletteSearchRequestEvent) => void = () => undefined;
  const answers: DesktopBridgePaletteSearchResponseInput[] = [];
  const host = {
    onPaletteSearchRequest: (listener: typeof search) => {
      search = listener;
      return () => undefined;
    },
    respondPaletteSearch: (answer: DesktopBridgePaletteSearchResponseInput) => {
      answers.push(answer);
    },
  } as Partial<DesktopHost> as DesktopHost;
  renderHook(() => useDesktopPaletteAnswers(host, sources), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return {
    answers,
    setWorkspaces: (...addresses: string[]) =>
      act(() => {
        client.setQueryData(
          workspacesQueryKeys.list(SERVICE),
          addresses.map((address, index) => ({
            id: `ws-${String(index + 1)}`,
            name: address,
            address,
          })),
        );
      }),
    ask: (requestId: string, query: string) => act(() => search({ requestId, query, limit: 8 })),
  };
}

const routes = (answer: DesktopBridgePaletteSearchResponseInput | undefined) =>
  answer?.items.map(({ route }) => route);

test("answers from this page at once, and again with the Tasks of other Workspaces", async () => {
  const { answers, ask } = renderAnswers();
  ask("r-1", "checkout");
  expect(answers.map(routes)).toEqual([["/payments/tasks/t-1"]]);

  await waitFor(() => expect(searches).toHaveLength(1));
  searches[0]?.answer({
    hits: [
      hit("ws-1", "t-1", "PAY-1", "Checkout redesign"),
      hit("ws-2", "t-2", "SHOP-7", "Slow checkout"),
      hit("ws-gone", "t-3", "OLD-1", "Checkout"),
    ],
    incomplete: false,
  });
  await waitFor(() => expect(answers).toHaveLength(2));
  expect(answers[1]).toMatchObject({ requestId: "r-1", query: "checkout" });
  expect(routes(answers[1])).toEqual(["/payments/tasks/t-1", "/shop/tasks/SHOP-7"]);
  expect(answers[1]?.items[1]).toMatchObject({ workspaceId: "ws-2", workspaceName: "Shop" });
});

test("drops what the Service found for an older search", async () => {
  const { answers, ask } = renderAnswers();
  ask("r-1", "checkout");
  await waitFor(() => expect(searches).toHaveLength(1));
  ask("r-2", "refund");
  await act(async () => {
    searches[0]?.answer({
      hits: [hit("ws-2", "t-2", "SHOP-7", "Slow checkout")],
      incomplete: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(answers.map(({ requestId }) => requestId)).toEqual(["r-1", "r-2"]);

  await waitFor(() => expect(searches).toHaveLength(2));
  expect(searches[1]?.query).toBe("refund");
  searches[1]?.answer({ hits: [hit("ws-2", "t-4", "SHOP-9", "Refund twice")], incomplete: false });
  await waitFor(() => expect(answers).toHaveLength(3));
  expect(routes(answers[2])).toEqual(["/shop/tasks/SHOP-9"]);
});

/** Long enough for an answer that should not come. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 150)));

test("does not list a Task of this device by the title that the Service still has", async () => {
  const { answers, ask } = renderAnswers();
  ask("r-1", "invoice");
  await waitFor(() => expect(searches).toHaveLength(1));
  // Renamed here to "Checkout redesign".
  searches[0]?.answer({
    hits: [
      hit("ws-1", "t-1", "PAY-1", "Invoice page"),
      hit("ws-2", "t-2", "SHOP-7", "Invoice list"),
    ],
    incomplete: false,
  });
  await waitFor(() => expect(answers).toHaveLength(2));
  expect(routes(answers[1])).toEqual(["/shop/tasks/SHOP-7"]);
});

test("answers again when the list of Workspaces changes what was found, and only then", async () => {
  const { answers, ask, setWorkspaces } = renderAnswers();
  const hits = [
    hit("ws-2", "t-2", "SHOP-7", "Slow checkout"),
    hit("ws-3", "t-3", "NEW-1", "New checkout"),
  ];
  ask("r-1", "checkout");
  await waitFor(() => expect(searches).toHaveLength(1));
  searches[0]?.answer({ hits, incomplete: false });
  await waitFor(() => expect(answers).toHaveLength(2));
  expect(routes(answers[1])).toEqual(["/payments/tasks/t-1", "/shop/tasks/SHOP-7"]);

  setWorkspaces("payments", "shop", "new");
  await waitFor(() => expect(searches).toHaveLength(2));
  // Nothing goes away while the Service is asked again.
  await settle();
  expect(answers).toHaveLength(2);
  searches[1]?.answer({ hits, incomplete: false });
  await waitFor(() => expect(answers).toHaveLength(3));
  expect(answers[2]).toMatchObject({ requestId: "r-1", query: "checkout" });
  expect(routes(answers[2])).toContain("/new/tasks/NEW-1");

  // A Workspace without a hit changes nothing.
  setWorkspaces("payments", "shop", "new", "other");
  await waitFor(() => expect(searches).toHaveLength(3));
  searches[2]?.answer({ hits, incomplete: false });
  await settle();
  expect(answers).toHaveLength(3);

  setWorkspaces("payments");
  await waitFor(() => expect(searches).toHaveLength(4));
  searches[3]?.answer({ hits: [], incomplete: false });
  await waitFor(() => expect(answers).toHaveLength(4));
  expect(routes(answers[3])).toEqual(["/payments/tasks/t-1"]);
});
