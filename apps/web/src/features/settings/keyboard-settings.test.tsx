import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { startShortcuts } from "../workbench/shortcuts.ts";
import { WorkbenchContext, type Workbench } from "../workbench/workbench-context.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "../workbench/workbench-stores.tsx";
import { KeyboardSettings } from "./keyboard-settings.tsx";

let stop: () => void;
beforeEach(() => {
  localStorage.clear();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/130.0.0.0",
  );
  stop = startShortcuts(undefined);
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  localStorage.clear();
});

function renderShortcuts() {
  const workbench: Workbench = {
    client: { target: { via: "local", environmentId: "env-1" } } as unknown as EnvironmentClient,
    host: false,
    environmentId: "env-1",
    local: true,
    localEnvironmentId: "env-1",
    service: undefined,
    relayAccount: undefined,
  };
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <WorkbenchStoresProvider stores={createWorkbenchStores()}>
        <WorkbenchContext value={workbench}>
          <KeyboardSettings />
        </WorkbenchContext>
      </WorkbenchStoresProvider>
    </QueryClientProvider>,
  );
}

test("the key is the button that opens its editor, already recording", async () => {
  const user = userEvent.setup();
  renderShortcuts();

  await user.type(
    screen.getByRole("searchbox", { name: "Search shortcuts by name or key" }),
    "Search terminal",
  );
  const row = screen
    .getAllByRole("listitem")
    .find((item) => item.textContent?.startsWith("Search terminal"));
  if (!row) throw new Error("Search terminal row missing");
  expect(within(row).getByText("While typing in a terminal")).toBeVisible();
  expect(within(row).queryByRole("button", { name: /^Edit/ })).toBeNull();
  expect(screen.getByText("Click a key to change it")).toBeVisible();

  const key = within(row).getByRole("button", { name: /^Change the Search terminal shortcut/ });
  expect(key).toHaveAttribute("aria-expanded", "false");
  await user.click(key);
  expect(key).toHaveAttribute("aria-expanded", "true");
  const editor = within(row).getByRole("region", { name: "Edit the Search terminal shortcut" });
  expect(
    within(editor).getByRole("button", { name: "Record combination: Waiting for a combination…" }),
  ).toHaveFocus();

  await user.click(within(editor).getByRole("button", { name: "Cancel" }));
  expect(within(row).queryByRole("region")).toBeNull();
  expect(key).toHaveFocus();
});

test("Back up shortcuts and Restore defaults are separate rows, and Restore still confirms", async () => {
  const user = userEvent.setup();
  // Restoring needs cross-window coordination, which jsdom lacks.
  Object.defineProperty(navigator, "locks", { value: { request: vi.fn() }, configurable: true });
  renderShortcuts();

  const advanced = screen.getByRole("region", { name: "Advanced" });
  expect(within(advanced).getByText("Back up shortcuts")).toBeVisible();
  expect(within(advanced).getByRole("button", { name: "Export" })).toBeVisible();
  expect(within(advanced).getByRole("button", { name: "Import…" })).toBeVisible();
  await user.click(within(advanced).getByRole("button", { name: "Restore…" }));
  expect(await screen.findByRole("alertdialog")).toBeVisible();
  Reflect.deleteProperty(navigator, "locks");
});
