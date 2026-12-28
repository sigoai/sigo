import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { serveCreateBot } from "../bots/testing/bots-rpc.ts";
import { deviceKeyEnvironments } from "../environment/device-key.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import { recordLastLocation } from "./last-location.ts";
import { recordPlacePage } from "./navigation/place-pages.ts";
import {
  computer,
  MAC,
  noBotToOpen,
  place,
  renderAt,
  SERVICE,
  sidebar,
  VPS,
} from "./testing/shell-page.tsx";

vi.mock("../environment/device-key.ts", async (original) => ({
  ...(await original<typeof import("../environment/device-key.ts")>()),
  deviceKeyEnvironments: vi.fn(async () => []),
}));

vi.mock("../security/offline-snapshot-db.ts", async (original) => ({
  ...(await original<typeof import("../security/offline-snapshot-db.ts")>()),
  webSnapshotEnvironments: vi.fn(async () => [MAC]),
}));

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
  expect(await noBotToOpen()).toBeVisible();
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
  expect(await noBotToOpen()).toBeVisible();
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
  expect(await noBotToOpen()).toBeVisible();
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
