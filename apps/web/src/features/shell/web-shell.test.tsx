import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import type { EnvironmentOrigin } from "@sigo/relay/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createAppRouter } from "../../router.tsx";
import { serveCreateBot } from "../bots/testing/bots-rpc.ts";
import { deviceKeyEnvironments } from "../environment/device-key.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import { recordLastLocation } from "./last-location.ts";

vi.mock("../environment/device-key.ts", async (original) => ({
  ...(await original<typeof import("../environment/device-key.ts")>()),
  deviceKeyEnvironments: vi.fn(async () => []),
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
  queryClient.setQueryData(workspacesQueryKeys.list(SERVICE), []);
  const separator = path.includes("?") ? "&" : "?";
  const history = createMemoryHistory({
    initialEntries: [`${path}${separator}service=${encodeURIComponent(SERVICE)}`],
  });
  const router = createAppRouter({ queryClient }, history);
  render(<RouterProvider router={router} />, { container: document });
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

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("offline"))),
  );
  localStorage.clear();
  localStorage.setItem(`sigo-account:${SERVICE}`, "token");
});

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([]);
});

test("one shell stays in place while the page changes", async () => {
  const router = renderAt("/");
  const aside = await sidebar();
  const spaces = within(aside).getAllByRole("group");
  expect(spaces.map((group) => group.getAttribute("aria-label"))).toEqual(["Attic", "Studio"]);

  fireEvent.click(within(aside).getByRole("link", { name: "Tasks" }));
  await waitFor(() => expect(router.state.location.search).toMatchObject({ workspaces: "open" }));
  expect(await sidebar()).toBe(aside);

  const studio = await within(aside).findByRole("link", { name: /^Studio/ });
  expect(studio).toHaveTextContent("Not approved");
  fireEvent.click(studio);
  await waitFor(() => expect(router.state.location.pathname).toBe(`/computers/${MAC}`));
  expect(await sidebar()).toBe(aside);
  expect(studio).toHaveAttribute("aria-current", "page");
});

test("opening an unavailable computer leaves the selected filter intact", async () => {
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([MAC, VPS]);
  const router = renderAt("/");
  const aside = await sidebar();
  const button = await within(aside).findByRole("button", { name: /^Filter by computer/ });
  fireEvent.keyDown(button, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Studio" }));
  await waitFor(() => expect(button).toHaveAccessibleName("Filter by computer: Studio"));
  const missing = "00000000-0000-0000-0000-000000000000";
  await router.navigate({
    to: "/computers/$environmentId",
    params: { environmentId: missing },
    search: { service: SERVICE },
  });
  await waitFor(() => expect(router.state.location.pathname).toEqual("/computers/" + missing));
  expect(button).toHaveAccessibleName("Filter by computer: Studio");

  await router.navigate({
    to: "/computers/$environmentId",
    params: { environmentId: VPS },
    search: { service: SERVICE },
  });
  await waitFor(() => expect(button).toHaveAccessibleName("Filter by computer: Attic"));
});

test("the sidebar says when the computers could not be loaded, and loads them again", async () => {
  localStorage.setItem(`sigo-account:${SERVICE}`, "token");
  renderAt("/?workspaces=open", undefined, false);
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
  expect(await within(aside).findByRole("link", { name: /^Studio/ })).toBeVisible();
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
  expect(await screen.findByRole("heading", { name: "Choose a computer to open" })).toBeVisible();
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
  const groups = within(await sidebar()).getAllByRole("group");
  expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual(["Attic"]);
  expect(await screen.findByRole("heading", { name: "Choose a computer to open" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/");
});

test("a release build lists a development instance that was opened by its address", async () => {
  stubReleaseBuild();
  renderAt(`/computers/${MAC}`, [developmentMac(), computer(VPS, "Attic")]);
  const groups = within(await sidebar()).getAllByRole("group");
  expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
    "Attic",
    "Studio (main)",
  ]);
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

test("the account menu offers Account and Sign out, with Settings beside Tasks", async () => {
  renderAt("/?workspaces=open");
  const aside = await sidebar();
  expect(within(aside).getByRole("link", { name: "Tasks" })).toBeVisible();
  expect(within(aside).getByRole("link", { name: "Settings" })).toBeVisible();
  fireEvent.keyDown(within(aside).getByRole("button", { name: "Account: Ada" }), { key: "Enter" });
  const menu = await screen.findByRole("menu");
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  ).toEqual(["Account", "Sign out"]);
  expect(within(menu).getByRole("menuitem", { name: "Account" })).toHaveAttribute(
    "href",
    expect.stringContaining("settings=account"),
  );
});

test("creating a Bot from the sidebar closes New Bot and opens the Bot's page", async () => {
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([MAC]);
  localStorage.setItem(`sigo-account:${SERVICE}`, "token");
  vi.mocked(fetch).mockImplementation(() => new Promise(() => undefined));
  const session = resolveEnvironmentSession({ service: new URL(SERVICE), environmentId: MAC })!;
  vi.spyOn(session.client, "rpc", "get").mockReturnValue(serveCreateBot(MAC));
  const router = renderAt(`/computers/${MAC}`, [computer(MAC, "Studio")]);

  fireEvent.click((await screen.findAllByRole("button", { name: "New Bot" }))[0]!);
  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), {
    target: { value: "Nova" },
  });
  fireEvent.click(screen.getByRole("button", { name: /^Create/ }));

  await waitFor(() => expect(router.state.location.pathname).toMatch(/\/bots\/bot_created00001$/));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /New Bot/ })).toBeNull());
});
