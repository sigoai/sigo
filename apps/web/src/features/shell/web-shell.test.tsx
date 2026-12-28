import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import type { EnvironmentOrigin } from "@sigo/relay/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createAppRouter } from "../../router.tsx";
import { serveCreateBot } from "../bots/testing/bots-rpc.ts";
import { deviceKeyEnvironments } from "../environment/device-key.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import { recordLastLocation } from "./last-location.ts";
import { recordPlacePage } from "./navigation/place-pages.ts";

vi.mock("../environment/device-key.ts", async (original) => ({
  ...(await original<typeof import("../environment/device-key.ts")>()),
  deviceKeyEnvironments: vi.fn(async () => []),
}));

vi.mock("../security/offline-snapshot-db.ts", async (original) => ({
  ...(await original<typeof import("../security/offline-snapshot-db.ts")>()),
  webSnapshotEnvironments: vi.fn(async () => [MAC]),
}));

const SERVICE = "https://relay.example.com";
const MAC = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const VPS = "1b9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const ADA: AccountSession = {
  user: { id: "u1", name: "Ada", email: "ada@example.com" },
  session: { expiresAt: new Date("2030-01-01T00:00:00Z") },
};

function computer(id: string, name: string, online = true, origin?: EnvironmentOrigin) {
  return {
    id,
    name,
    online,
    latencyMs: null,
    generation: 1,
    linkedAt: new Date("2026-12-01T00:00:00Z"),
    lastSeenAt: new Date("2026-12-24T00:00:00Z"),
    origin,
  };
}

function renderAt(
  path: string,
  environments = [computer(MAC, "Studio"), computer(VPS, "Attic")],
  listLoaded = true,
) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(accountQueryKeys.session(SERVICE), ADA);
  if (listLoaded)
    queryClient.setQueryData(accountQueryKeys.environments(SERVICE), { quota: 3, environments });
  const separator = path.includes("?") ? "&" : "?";
  const history = createMemoryHistory({
    initialEntries: [`${path}${separator}service=${encodeURIComponent(SERVICE)}`],
  });
  const router = createAppRouter({ queryClient }, history);
  render(<RouterProvider router={router} />);
  return router;
}

/** The Mac of these tests as a `pnpm dev` instance. */
const developmentMac = () =>
  computer(MAC, "Studio (main)", true, {
    kind: "development",
    hostKey: "h".repeat(43),
    label: "Studio (main)",
  });

function stubReleaseBuild() {
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_SIGO_TEST_HOOKS", "");
}

const sidebar = () => screen.findByRole("complementary", { name: "Sidebar" });

const place = async (name: string | RegExp) =>
  within(await screen.findByRole("navigation", { name: "Main" })).getByRole("link", { name });

const computersListed = async () => {
  const spaces = within(await sidebar()).getByRole("region", { name: "Spaces" });
  return within(spaces)
    .getAllByRole("group")
    .map((group) => group.getAttribute("aria-label"));
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("offline"))),
  );
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([]);
});

test("each place has its list, and leads back to the page it was left on", async () => {
  localStorage.setItem(`sigo-account:${SERVICE}`, "token");
  const router = renderAt("/");
  const aside = await sidebar();
  expect(within(aside).getByRole("region", { name: "Bots" })).toBeVisible();
  expect(await place("Bots")).toHaveAttribute("aria-current", "page");

  fireEvent.click(await place("Terminals"));
  await waitFor(() => expect(router.state.location.pathname).toBe("/computers"));
  expect(await screen.findByRole("heading", { name: "My computers" })).toBeVisible();
  expect(await computersListed()).toEqual(["Attic", "Studio"]);
  fireEvent.click(within(aside).getByRole("link", { name: "Studio" }));
  await waitFor(() => expect(router.state.location.pathname).toBe(`/computers/${MAC}`));
  expect(within(aside).getByRole("link", { name: "Studio" })).toHaveAttribute(
    "aria-current",
    "page",
  );

  fireEvent.click(await place("Workspaces"));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ workspaces: "open" }));
  expect(within(aside).getByRole("region", { name: "Workspaces" })).toBeVisible();
  expect(await place("Terminals")).not.toHaveAttribute("aria-current");
  expect(await sidebar()).toBe(aside);
});

test("a remembered computer that no longer trusts this browser is not opened", async () => {
  recordPlacePage({ origin: SERVICE, accountId: "u1" }, { kind: "computer", environmentId: MAC });
  renderAt("/");
  expect(await place("Terminals")).toHaveAttribute(
    "href",
    expect.stringMatching(/^\/computers(\?|$)/),
  );
});

test("a remembered computer that trusts this browser is where Terminals leads", async () => {
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([MAC]);
  recordPlacePage({ origin: SERVICE, accountId: "u1" }, { kind: "computer", environmentId: MAC });
  renderAt("/?workspaces=open");
  await waitFor(async () =>
    expect(await place("Terminals")).toHaveAttribute(
      "href",
      expect.stringContaining(`/computers/${MAC}`),
    ),
  );
});

test("the sidebar says when the computers could not be loaded, and loads them again", async () => {
  localStorage.setItem(`sigo-account:${SERVICE}`, "token");
  renderAt("/computers", undefined, false);
  const aside = await sidebar();
  const alert = await within(aside).findByRole("alert", undefined, { timeout: 10_000 });
  expect(alert).toHaveTextContent("Could not load your computers");
  vi.mocked(fetch).mockImplementation(async (input) => {
    if (!new Request(input).url.includes("/v1/account/environments"))
      throw new TypeError("offline");
    const studio = { ...computer(MAC, "Studio"), publicKey: "A".repeat(87), generation: undefined };
    return Response.json({ quota: 3, environments: [studio] });
  });
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(await within(aside).findByRole("link", { name: "Studio" })).toBeVisible();
});

test("a new page returns to the last computer that trusts this browser", async () => {
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([MAC]);
  recordLastLocation(
    { origin: SERVICE, accountId: "u1" },
    { kind: "terminal", environmentId: MAC, coreId: "c1", terminalId: "t1" },
  );
  const router = renderAt("/");
  await waitFor(() =>
    expect(router.state.location.pathname).toBe(`/computers/${MAC}/terminals/c1/t1`),
  );
});

test.each([
  ["this browser has no key for", [], [computer(MAC, "Studio")]],
  ["left the account", [MAC], [computer(VPS, "Attic")]],
])("a computer that %s is not opened by itself", async (_name, keys, environments) => {
  vi.mocked(deviceKeyEnvironments).mockResolvedValue(keys);
  recordLastLocation(
    { origin: SERVICE, accountId: "u1" },
    { kind: "computer", environmentId: MAC },
  );
  const router = renderAt("/", environments);
  expect(await screen.findByRole("heading", { name: "My computers" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/");
});

test("a release build leaves development instances out of the sidebar and does not return to one", async () => {
  stubReleaseBuild();
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([MAC]);
  recordLastLocation(
    { origin: SERVICE, accountId: "u1" },
    { kind: "computer", environmentId: MAC },
  );
  const router = renderAt("/", [developmentMac(), computer(VPS, "Attic")]);
  expect(await screen.findByRole("heading", { name: "My computers" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/");
  fireEvent.click(await place("Terminals"));
  await waitFor(() => expect(router.state.location.pathname).toBe("/computers"));
  expect(await computersListed()).toEqual(["Attic"]);
});

test("a release build lists a development instance that was opened by its address", async () => {
  stubReleaseBuild();
  renderAt(`/computers/${MAC}`, [developmentMac(), computer(VPS, "Attic")]);
  expect(await computersListed()).toEqual(["Attic", "Studio (main)"]);
});

test("a development build returns to a development instance", async () => {
  vi.stubEnv("DEV", true);
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([MAC]);
  recordLastLocation(
    { origin: SERVICE, accountId: "u1" },
    { kind: "computer", environmentId: MAC },
  );
  const router = renderAt("/", [developmentMac()]);
  await waitFor(() => expect(router.state.location.pathname).toBe(`/computers/${MAC}`));
});

test("going home stays home", async () => {
  const router = renderAt("/?workspaces=open");
  await waitFor(() => expect(localStorage.length).toBeGreaterThan(0));
  fireEvent.click(await place("Sigo, Bots"));
  expect(await screen.findByRole("heading", { name: "My computers" })).toBeVisible();
  expect(router.state.location.search).not.toHaveProperty("workspaces");
});

test("creating a Bot from the list closes New Bot and opens the Bot's page", async () => {
  const session = resolveEnvironmentSession({ service: new URL(SERVICE), environmentId: MAC })!;
  vi.spyOn(session.client, "rpc", "get").mockReturnValue(await serveCreateBot());
  const router = renderAt(`/computers/${MAC}/bots`);

  fireEvent.click((await screen.findAllByRole("button", { name: "New Bot" }))[0]!);
  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), {
    target: { value: "Nova" },
  });
  fireEvent.click(screen.getByRole("button", { name: /^Create/ }));

  await waitFor(() => expect(router.state.location.pathname).toMatch(/\/bots\/bot_created00001$/));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /New Bot/ })).toBeNull());
});
