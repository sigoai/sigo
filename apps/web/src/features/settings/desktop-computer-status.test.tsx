import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import type { DesktopUpdateSnapshot, DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { DesktopComputerStatus, OfflineComputerSettings } from "./desktop-computer-status.tsx";

interface Degraded {
  readonly module: string;
  readonly code: number;
  readonly message: string;
  readonly recoveryAction: string;
}

const hello = (degraded: readonly Degraded[] = []) => ({
  protocolVersion: 1,
  appVersion: "1.2.3",
  features: [],
  degraded,
});
const connected = (degraded?: readonly Degraded[], generation = 1) => ({
  status: "connected",
  hello: hello(degraded),
  generation,
});
const failure = {
  version: "1.2.3",
  code: "database_locked",
  message: "Could not open the database.",
  consecutiveFailures: 4,
  firstFailureAt: Date.UTC(2026, 11, 17, 13, 0),
  lastFailureAt: Date.UTC(2026, 11, 17, 14, 2),
};
const brokenBots: Degraded = {
  module: "bots_store",
  code: 4,
  message: "file is not a database",
  recoveryAction: "sigo doctor",
};
const lockedConnector: Degraded = {
  module: "connector:c1",
  code: 3,
  message: "Connector 'Linear' (linear) needs re-authorization.",
  recoveryAction: "Reconnect Linear in Connected services (sigo open)",
};

type Service = { status: string; serving: boolean; busy: boolean } | null;

function openDesktop(
  ui: React.ReactNode,
  initial: { service: Service; daemon: unknown; updates?: DesktopWorkbench["updates"] },
) {
  let { service, daemon } = initial;
  let live: readonly Degraded[] | undefined;
  const states = new Set<(state: unknown) => void>();
  const changes = new Set<(serving: unknown) => void>();
  const change = vi.fn<(action: string) => Promise<boolean>>(async () => true);
  const diagnostics = vi.fn(async () => {
    if (!live) throw new Error("unavailable");
    return { degraded: live };
  });
  const writeText = vi.fn(async () => undefined);
  const host = {
    titleBar: "inset",
    clipboard: { writeText },
    onHostDaemonChange: (listener: (serving: unknown) => void) => {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    onLoginItemChange: () => () => undefined,
    loginItem: { state: async () => ({ openAtLogin: false }), set: vi.fn() },
    computerService: { state: async () => service, change },
    daemon: { protocol: "proto", state: async () => daemon, diagnostics },
    onDaemonStateChange: (listener: (state: unknown) => void) => {
      states.add(listener);
      return () => states.delete(listener);
    },
    ...(initial.updates && { updates: initial.updates }),
  } as unknown as DesktopWorkbench;
  const router = createRouter({
    routeTree: createRootRouteWithContext<{ host?: DesktopWorkbench }>()({ component: () => ui }),
    context: { host },
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    change,
    diagnostics,
    writeText,
    states,
    reportLive: (degraded: readonly Degraded[]) => {
      live = degraded;
    },
    push(next: { service?: Service; daemon?: unknown }) {
      act(() => {
        if (next.service !== undefined) service = next.service;
        if (next.daemon !== undefined) {
          daemon = next.daemon;
          for (const notify of states) notify(daemon);
        }
        for (const notify of changes) notify(false);
      });
    },
  };
}

/** This computer once its status reads `title`; the loading placeholder is a different section. */
async function computerShowing(title: string) {
  await screen.findByText(title);
  return screen.getByRole("region", { name: "This computer" });
}
const attention = { status: "attention", serving: false, busy: false } as const;
const running = { status: "running", serving: true, busy: false } as const;

test("a failed start shows its diagnosis and goes online again", async () => {
  const user = userEvent.setup();
  const desktop = openDesktop(<OfflineComputerSettings />, {
    service: attention,
    daemon: { status: "unavailable", reason: "refused", startupHealth: failure },
  });
  const computer = await computerShowing("Can't start");
  expect(
    within(computer).getByText("Sigo couldn't start on this computer. Go online to try again"),
  ).toBeVisible();
  expect(await within(computer).findByText("Sigo 1.2.3 failed to start 4 times")).toBeVisible();
  expect(within(computer).getByText("Could not open the database.")).toBeVisible();
  expect(within(computer).getByText("database_locked")).toBeVisible();
  expect(computer.querySelector("time")).toHaveAttribute("datetime", "2026-12-17T14:02:00.000Z");
  await user.click(within(computer).getByRole("button", { name: "Copy details" }));
  expect(desktop.writeText).toHaveBeenCalledWith(
    "Sigo 1.2.3 failed to start 4 times [database_locked]: Could not open the database. Last failure: 2026-12-17T14:02:00.000Z",
  );
  await user.click(within(computer).getByRole("button", { name: "Go online" }));
  expect(desktop.change).toHaveBeenCalledWith("start");
});

test("an offline computer keeps the diagnosis of its last failed start", async () => {
  openDesktop(<OfflineComputerSettings />, {
    service: { status: "offline", serving: false, busy: false },
    daemon: { status: "paused", startupHealth: { ...failure, consecutiveFailures: 1 } },
  });
  const computer = await computerShowing("Offline");
  expect(
    within(computer).getByText("Your other devices can't reach it until you go online"),
  ).toBeVisible();
  expect(await within(computer).findByText("Sigo 1.2.3 failed to start")).toBeVisible();
});

test("a failed action is explained in the row", async () => {
  const user = userEvent.setup();
  const desktop = openDesktop(<DesktopComputerStatus />, {
    service: attention,
    daemon: { status: "unavailable", reason: "not_running" },
  });
  desktop.change.mockResolvedValueOnce(false);
  await user.click(await screen.findByRole("button", { name: "Go online" }));
  expect(await screen.findByText("Couldn't make that change. Try again")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a running computer lists each degraded module with its code and recovery action", async () => {
  const user = userEvent.setup();
  const desktop = openDesktop(<DesktopComputerStatus />, {
    service: running,
    daemon: connected([brokenBots, lockedConnector]),
  });
  const computer = await computerShowing("Online, with problems");
  expect(
    within(computer).getByText("Some features need attention. Everything else keeps working"),
  ).toBeVisible();
  const bots = await within(computer).findByRole("listitem", { name: "Bots" });
  expect(within(bots).getByText("file is not a database")).toBeVisible();
  expect(within(bots).getByText("store_degraded")).toBeVisible();
  await user.click(within(bots).getByRole("button", { name: "Copy command" }));
  expect(desktop.writeText).toHaveBeenCalledWith("sigo doctor");
  const connector = within(computer).getByRole("listitem", { name: "Connected service" });
  expect(within(connector).getByText("credential_unavailable")).toBeVisible();
  expect(
    within(connector).getByText("Reconnect Linear in Connected services (sigo open)"),
  ).toBeVisible();
  expect(within(connector).queryByRole("button")).toBeNull();
  expect(within(computer).getByRole("button", { name: "Go offline" })).toBeEnabled();
});

test("live diagnostics replace the modules reported when Desktop connected", async () => {
  const desktop = openDesktop(<DesktopComputerStatus />, {
    service: running,
    daemon: connected([brokenBots]),
  });
  expect(await screen.findByRole("listitem", { name: "Bots" })).toBeVisible();
  desktop.reportLive([{ ...brokenBots, module: "new_module", code: 99, recoveryAction: "" }]);
  desktop.push({ daemon: connected([brokenBots], 2) });
  const unknown = await screen.findByRole("listitem", { name: "new_module" });
  expect(within(unknown).getByText("degraded")).toBeVisible();
  expect(within(unknown).getByText("sigo daemon logs")).toBeVisible();
  expect(screen.queryByRole("listitem", { name: "Bots" })).toBeNull();
  // A planned restart keeps the last known modules on screen.
  desktop.push({ daemon: { status: "reconnecting", graceDeadline: 1, lastHello: hello() } });
  expect(screen.getByRole("listitem", { name: "new_module" })).toBeVisible();
});

test("a computer service too new for this Desktop offers Update Desktop", async () => {
  const user = userEvent.setup();
  const snapshot: DesktopUpdateSnapshot = {
    status: "idle",
    currentVersion: "1.0.0",
    autoDownload: false,
    required: false,
    canAutoUpdate: true,
  };
  const download = vi.fn(async () => snapshot);
  openDesktop(<OfflineComputerSettings />, {
    service: attention,
    daemon: { status: "incompatible", updateTarget: "client", daemonVersion: "2.0.0" },
    updates: {
      state: async () => snapshot,
      check: async () => ({ ...snapshot, status: "available_manual", targetVersion: "2.0.0" }),
      download,
      onChange: () => () => undefined,
    } as unknown as NonNullable<DesktopWorkbench["updates"]>,
  });
  const computer = await computerShowing("Desktop needs an update");
  expect(
    within(computer).getByText("This computer runs Sigo 2.0.0, which needs a newer Desktop"),
  ).toBeVisible();
  expect(within(computer).queryByRole("button", { name: "Go online" })).toBeNull();
  await user.click(await within(computer).findByRole("button", { name: "Update Desktop" }));
  await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
  expect(screen.getByRole("region", { name: "Updates" })).toBeVisible();
});

test("a computer service too old for this Desktop offers Update this computer, then says it is updating", async () => {
  const user = userEvent.setup();
  const incompatible = {
    status: "incompatible",
    updateTarget: "daemon",
    daemonVersion: "0.1.0",
  };
  const desktop = openDesktop(<DesktopComputerStatus />, {
    service: attention,
    daemon: incompatible,
  });
  expect(await screen.findByText("Needs an update")).toBeVisible();
  expect(
    screen.getByText("This computer runs Sigo 0.1.0, which is too old for this Desktop"),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Update this computer" }));
  expect(desktop.change).toHaveBeenCalledWith("start");
  desktop.push({ service: { status: "starting", serving: false, busy: true } });
  expect(await screen.findByText("Updating")).toBeVisible();
  expect(screen.getByText("Bringing it up to date with this Desktop")).toBeVisible();
});

test("without a managed service the same states come from the connection", async () => {
  const user = userEvent.setup();
  const desktop = openDesktop(<OfflineComputerSettings />, {
    service: null,
    daemon: { status: "unavailable", reason: "not_running" },
  });
  expect(await screen.findByText("Can't go online")).toBeVisible();
  expect(
    screen.getByText("Your other devices can't reach it. Go online to try again"),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Remove…" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Go online" }));
  expect(desktop.change).toHaveBeenCalledWith("start");
  desktop.push({ daemon: { status: "connecting" } });
  expect(await screen.findByText("Going online")).toBeVisible();
  desktop.push({ daemon: { status: "incompatible", updateTarget: "daemon" } });
  expect(await screen.findByText("Needs an update")).toBeVisible();
  expect(screen.getByText("sigo update")).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});
