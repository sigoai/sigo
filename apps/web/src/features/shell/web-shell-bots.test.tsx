import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createAppRouter } from "../../router.tsx";
import { serveBots, serveWaitingTask } from "../bots/testing/bots-rpc.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";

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

const computer = (id: string, name: string, online = true) => ({
  id,
  name,
  online,
  latencyMs: null,
  generation: 1,
  linkedAt: new Date("2026-12-01T00:00:00Z"),
  lastSeenAt: new Date("2026-12-24T00:00:00Z"),
});

function renderAt(path: string, environments = [computer(MAC, "Studio"), computer(VPS, "Attic")]) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(accountQueryKeys.session(SERVICE), ADA);
  queryClient.setQueryData(accountQueryKeys.environments(SERVICE), { quota: 3, environments });
  const history = createMemoryHistory({
    initialEntries: [`${path}?service=${encodeURIComponent(SERVICE)}`],
  });
  const router = createAppRouter({ queryClient }, history);
  // It renders the whole page. Inside a container, React never ends an event of a dialog over it.
  render(<RouterProvider router={router} />, { container: document });
  return router;
}

const unanswered = () => new Promise<Response>(() => undefined);

/** What a connection to a computer asks the Service first. Unanswered, it stays connecting. */
const CONNECTING = { "/api/auth/token": unanswered, "/v1/account/environments": unanswered };

/** Answers the requests whose path is listed; every other request fails like a lost network. */
function answer(responses: Readonly<Record<string, () => Response | Promise<Response>>>) {
  localStorage.setItem(`sigo-account:${SERVICE}`, "token");
  vi.mocked(fetch).mockImplementation(async (input) => {
    const respond = responses[new URL(new Request(input).url).pathname];
    if (!respond) throw new TypeError("Failed to fetch");
    return respond();
  });
}

/** The Mac answers with the Bot Nova. */
function serveNova(others: Readonly<Record<string, string>> = {}) {
  const { client } = resolveEnvironmentSession({
    service: new URL(SERVICE),
    environmentId: MAC,
  })!;
  vi.spyOn(client, "rpc", "get").mockReturnValue(
    serveBots(MAC, { bot_nova00000001: "Nova", ...others }),
  );
}

const sidebar = () => screen.findByRole("complementary", { name: "Sidebar" });

const place = async (name: string | RegExp) =>
  within(await screen.findByRole("navigation", { name: "Main" })).getByRole("link", { name });

async function next() {
  fireEvent.click(screen.getAllByRole("button", { name: /^Search/ }).at(-1)!);
  const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
  fireEvent.change(palette.getByRole("combobox"), { target: { value: "Next that needs you" } });
  fireEvent.click(await palette.findByRole("option", { name: /Next that needs you/ }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  localStorage.clear();
});

afterEach(() => vi.unstubAllGlobals());

test.each([
  ["has not answered", unanswered],
  ["fails", () => Response.json({ error: "internal_error" }, { status: 500 })],
  ["cannot be reached", () => Promise.reject(new TypeError("Failed to fetch"))],
])("Bots and their conversation open while the cloud usage %s", async (_name, usage) => {
  answer({ ...CONNECTING, "/v1/cloud/usage": usage });
  serveNova();
  renderAt(`/computers/${MAC}/bots/bot_nova00000001`);

  expect(await within(await sidebar()).findByRole("link", { name: /^Nova/ })).toBeVisible();
  expect(await screen.findByRole("main", { name: "Nova session" })).toBeVisible();
});

test("a failed cloud usage is asked again by its timer, not by every page that shows it", async () => {
  const usage = vi.fn(() => Response.json({ error: "internal_error" }, { status: 500 }));
  answer({ ...CONNECTING, "/v1/cloud/usage": usage });
  serveNova({ bot_iris00000001: "Iris" });
  const router = renderAt(`/computers/${MAC}/bots/bot_iris00000001`);
  const link = await within(await sidebar()).findByRole("link", { name: /^Nova/ });
  await waitFor(() => expect(usage).toHaveBeenCalled());
  const asked = usage.mock.calls.length;

  fireEvent.click(link);
  await waitFor(() => expect(router.state.location.pathname).toMatch(/\/bots\/bot_nova00000001$/));
  expect(await screen.findByRole("main", { name: "Nova session" })).toBeVisible();
  expect(usage).toHaveBeenCalledTimes(asked);
});

test("the list of Bots loads, says when it could not, and is empty only once every computer answered", async () => {
  const presence = `/v1/environments/${VPS}/bot-presence`;
  let respond: (response: Response) => void = () => undefined;
  answer({ [presence]: () => new Promise((resolve) => (respond = resolve)) });
  renderAt("/", [computer(VPS, "Attic", false)]);
  const bots = within(within(await sidebar()).getByRole("region", { name: "Bots" }));
  expect(await bots.findByRole("status", { name: "Loading Bots" })).toBeVisible();
  expect(bots.queryByText("They work while you are away.")).toBeNull();

  respond(Response.json({ error: "internal_error" }, { status: 500 }));
  expect(await bots.findByText("Could not load your Bots")).toBeVisible();

  answer({ [presence]: () => Response.json({ error: "snapshot_not_found" }, { status: 404 }) });
  fireEvent.click(bots.getByRole("button", { name: "Try again" }));
  expect(await bots.findByText("They work while you are away.")).toBeVisible();
});

test("a computer whose Bots this browser cannot open does not count as one without Bots", async () => {
  answer({
    [`/v1/environments/${VPS}/bot-presence`]: () =>
      Response.json({
        environmentId: VPS,
        snapshotSeq: 1,
        keyId: null,
        cloudState: null,
        queuedCount: 0,
        quotaExhausted: false,
        updatedAt: 1,
        ciphertext: "sealed",
      }),
  });
  renderAt("/", [computer(VPS, "Attic", false)]);
  expect(await screen.findByText("Open a computer to see its Bots")).toBeVisible();
  expect(screen.queryByText("They work while you are away.")).toBeNull();
});

test("Bots that their computer cannot serve say so alone, also before the cloud usage answers", async () => {
  answer({
    ...CONNECTING,
    "/v1/cloud/usage": unanswered,
    [`/v1/environments/${MAC}/bot-presence`]: () =>
      Response.json({ error: "snapshot_not_found" }, { status: 404 }),
  });
  const refuse = () => {
    throw new DaemonRpcError(
      StatusCode.FAILED_PRECONDITION,
      DOMAIN_CODES.STORE_MIGRATION_DRIFT,
      "bots has migration drift",
    );
  };
  const { client } = resolveEnvironmentSession({
    service: new URL(SERVICE),
    environmentId: MAC,
  })!;
  vi.spyOn(client, "rpc", "get").mockReturnValue(createFakeRpcClient(refuse, refuse));
  renderAt(`/computers/${MAC}/bots`, [computer(MAC, "Studio")]);

  const bots = within(within(await sidebar()).getByRole("region", { name: "Bots" }));
  expect(await bots.findByText("Bots unavailable")).toBeVisible();
  expect(bots.getByText("Run sigo doctor on Studio to fix it.")).toBeVisible();
  expect(bots.queryByText("Could not load your Bots")).toBeNull();
});

/** A page of the Mac, whose Bot Nova has a result that waits. */
async function waitingTask() {
  answer({ ...CONNECTING, "/v1/cloud/usage": unanswered });
  const { client } = resolveEnvironmentSession({
    service: new URL(SERVICE),
    environmentId: MAC,
  })!;
  const served = serveWaitingTask(MAC, "bot_nova00000001", "Nova");
  vi.spyOn(client, "rpc", "get").mockReturnValue(served.rpc);
  const router = renderAt(`/computers/${MAC}`);
  await waitFor(async () => expect(await place("Bots, 1 needs you")).toBeVisible());
  await next();
  const dialog = await screen.findByRole("dialog", { name: "Nova needs you" });
  const card = await within(dialog).findByRole("region", { name: "Review: Fix the login page" });
  return { ...served, router, dialog, card };
}

test("Next opens the card of a Local Task over the page, and Accept settles it and its count", async () => {
  const { accepted, card, router } = await waitingTask();
  expect(card).toHaveFocus();
  expect(router.state.location.pathname).toBe(`/computers/${MAC}`);

  fireEvent.click(within(card).getByRole("button", { name: "Accept" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(accepted).toEqual(["t1 r1"]);
  await waitFor(async () => expect(await place("Bots")).toBeVisible());
});

test("an open card says that its Task was answered elsewhere, and leads to the Bot", async () => {
  const { dialog, router, settle } = await waitingTask();
  settle();
  expect(await within(dialog).findByText(/Accepted on another device/)).toBeVisible();
  expect(within(dialog).queryByRole("button", { name: "Accept" })).toBeNull();

  fireEvent.click(within(dialog).getByRole("button", { name: "Open chat" }));
  await waitFor(() => expect(router.state.location.pathname).toMatch(/\/bots\/bot_nova00000001$/));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a Bot says what it asks, and an answer on another device takes it off the row and the count", async () => {
  answer({ ...CONNECTING, "/v1/cloud/usage": unanswered });
  const { client } = resolveEnvironmentSession({
    service: new URL(SERVICE),
    environmentId: MAC,
  })!;
  const { rpc, settle } = serveWaitingTask(MAC, "bot_nova00000001", "Nova");
  vi.spyOn(client, "rpc", "get").mockReturnValue(rpc);
  renderAt(`/computers/${MAC}/bots/bot_nova00000001`);
  const row = await within(await sidebar()).findByRole("link", {
    name: /^Nova.*Needs you.*Review: Fix the login page$/,
  });
  expect(row).toHaveAttribute("aria-current", "page");
  expect(await place("Bots, 1 needs you")).toHaveAttribute("aria-current", "page");

  settle();
  await waitFor(async () => expect(await place("Bots")).toBeVisible());
  await waitFor(() => expect(row).not.toHaveTextContent("Review: Fix the login page"));
});

test("Next that needs you goes to Workspaces, shows the list and puts the focus on an invitation", async () => {
  const invitation = {
    kind: "invitation",
    id: "i1",
    workspace: { id: "w1", name: "Payments", color: "tile-1" },
    inviterName: "Mei",
    role: "member",
    canJoin: true,
    createdAt: 1,
    expiresAt: 2,
  };
  answer({
    ...CONNECTING,
    "/v1/workspaces/inbox": () => Response.json({ items: [invitation], notifications: [] }),
  });
  renderAt("/");
  expect(await place(/^Workspaces/)).toBeVisible();
  await waitFor(async () => expect(await place("Workspaces, 1 needs you")).toBeVisible());
  expect(screen.queryByRole("article", { name: /Payments/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));

  await next();
  const row = await screen.findByRole("article", { name: /Payments/ });
  await waitFor(() => expect(row).toHaveFocus());
  expect(row).toBeVisible();
});
