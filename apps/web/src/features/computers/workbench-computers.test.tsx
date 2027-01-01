import type { AccountEnvironments } from "@sigo/relay/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { accountEnvironmentsQuery } from "../account/account-session.ts";
import { useComputerKeys } from "../environment/trusted-computers.ts";
import { AccountInboxContext, useCreateAccountInbox } from "../inbox/account-inbox.ts";
import { ComputersSettings } from "./computers-settings.tsx";
import { MyComputersPage } from "./my-computers-page.tsx";

const SERVICE = new URL("https://api.sigo.test");
const DAY_MS = 86_400_000;
const hostKey = "h".repeat(43);

type Computer = AccountEnvironments["environments"][number];

function computer(id: string, name: string, rest: Partial<Computer> = {}): Computer {
  return {
    id,
    name,
    publicKey: "p".repeat(87),
    linkedAt: new Date(2026, 10, 2),
    online: true,
    latencyMs: null,
    lastSeenAt: null,
    generation: "11111111-1111-4111-8111-111111111111",
    origin: { kind: "installed", hostKey },
    channelKeyCertificate: undefined,
    ...rest,
  };
}

const development = (label: string) => ({ kind: "development", hostKey, label }) as const;
const LAPTOP = computer("laptop", "MacBook Pro");
const MAIN = computer("main", "MacBook Pro (main)", { origin: development("MacBook Pro (main)") });
const OLD = computer("old", "MacBook Pro (feat-sigo-13)", {
  origin: development("MacBook Pro (feat-sigo-13)"),
  online: false,
  lastSeenAt: new Date(Date.now() - 2 * DAY_MS),
});

let environments: Computer[];
let requests: string[];

beforeEach(() => {
  environments = [LAPTOP, MAIN, OLD];
  requests = [];
  localStorage.clear();
  localStorage.setItem(`sigo-account:${SERVICE.origin}`, "bearer");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    if (method === "DELETE") {
      requests.push(`${method} ${pathname}`);
      environments = environments.filter(({ id }) => !pathname.endsWith(id));
      return new Response(null, { status: 204 });
    }
    return Response.json({ quota: 3, environments });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** The unit gate sets the test hooks flag, which also counts as a development build. */
function stubReleaseBuild() {
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_SIGO_TEST_HOOKS", "");
}

/** My computers starts with the Inbox of the account, which the shell owns. */
function WithInbox({ children }: { children: ReactNode }) {
  const inbox = useCreateAccountInbox({
    service: SERVICE,
    computers: undefined,
    keys: useComputerKeys(SERVICE, "account", undefined),
    answering: undefined,
  });
  return <AccountInboxContext value={inbox}>{children}</AccountInboxContext>;
}

function show(page: ReactNode) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(accountEnvironmentsQuery(SERVICE).queryKey, { quota: 3, environments });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient}>
          <WithInbox>{page}</WithInbox>
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router as never} />);
}

test("a release build leaves development instances out of My computers, but counts them", async () => {
  stubReleaseBuild();
  show(<MyComputersPage service={SERVICE} name="Ada" />);
  const list = await screen.findByRole("list", { name: "Computers" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(1);
  expect(within(list).getByText("MacBook Pro")).toBeTruthy();
  expect(screen.getByText(/^3 \/ 3 computers/)).toBeTruthy();
  expect(screen.queryByText(/development/i)).toBeNull();
});

test("a development build shows them with their label", async () => {
  show(<MyComputersPage service={SERVICE} name="Ada" />);
  const list = await screen.findByRole("list", { name: "Computers" });
  expect(within(list).getByText("MacBook Pro (main)")).toBeTruthy();
});

test("Settings lists them under Development, where an offline one can be removed", async () => {
  stubReleaseBuild();
  show(<ComputersSettings service={SERVICE} />);
  const computers = await screen.findByRole("region", { name: "Computers" });
  expect(within(computers).getByText("3 of 3")).toBeTruthy();
  expect(within(computers).getAllByRole("listitem")).toHaveLength(1);
  const group = screen.getByRole("region", { name: "Development" });
  expect(within(group).getByText("Offline for 2 days")).toBeTruthy();
  expect(within(group).queryByRole("button", { name: "More for MacBook Pro (main)" })).toBeNull();

  fireEvent.click(within(group).getByRole("button", { name: "MacBook Pro (main)" }));
  expect(screen.queryByRole("button", { name: "Remove…" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to Devices" }));
  fireEvent.click(screen.getByRole("button", { name: "MacBook Pro (feat-sigo-13)" }));
  expect(
    screen.getByText(
      "MacBook Pro (feat-sigo-13) is offline. Its phones and browsers show here when it is back.",
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
  const dialog = await screen.findByRole("alertdialog", {
    name: "Remove MacBook Pro (feat-sigo-13)?",
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove computer" }));

  await waitFor(() => expect(requests).toEqual(["DELETE /v1/account/environments/old"]));
  await waitFor(() => expect(screen.queryByText("MacBook Pro (feat-sigo-13)")).toBeNull());
  expect(screen.getByText("MacBook Pro (main)")).toBeTruthy();
  expect(screen.getByText("2 of 3")).toBeTruthy();
});

test("Settings has no Development group without a development instance", async () => {
  environments = [LAPTOP];
  show(<ComputersSettings service={SERVICE} />);
  await screen.findByRole("region", { name: "Computers" });
  expect(screen.queryByRole("region", { name: "Development" })).toBeNull();
});

test("Settings says by when an old computer must be updated, instead of its state", async () => {
  environments = [
    LAPTOP,
    computer("old", "home-mini", {
      online: false,
      lastSeenAt: new Date(Date.now() - 2 * DAY_MS),
      updateBy: "2027-01-24",
    }),
  ];
  show(<ComputersSettings service={SERVICE} />);
  const computers = await screen.findByRole("region", { name: "Computers" });
  expect(within(computers).getByText("Update Sigo by Jan 24")).toBeTruthy();
  expect(within(computers).queryByText("Offline for 2 days")).toBeNull();
});
