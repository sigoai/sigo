import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { layoutIds, type VersionedLayout } from "@sigo/layout/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { Toaster, toast } from "../../ui/index.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import { useNewSpace } from "./new-space-button.tsx";
import { loadTestEngine } from "./testing/load-engine.ts";

afterEach(() => toast.dismiss());

test("a new Space that vanishes before publication frees the button only on a newer complete layout", async () => {
  await loadTestEngine();
  const session = resolveEnvironmentSession({
    service: new URL("https://service.example"),
    environmentId: "mac",
  })!;
  const rpc = createFakeRpcClient(({ input }) => {
    const intent = z.object({ value: z.object({ id: z.string() }) }).parse(input.intent);
    const { spaceId, tabId, paneId } = layoutIds(intent.value);
    const root = { id: paneId, type: "block", content: { terminal: "t1" } };
    const spaces = [{ id: spaceId, name: "New", tabs: [{ id: tabId, root }] }];
    return {
      result: {
        case: "terminalCreated",
        value: {
          snapshot: { version: 3, valueJson: JSON.stringify({ spaces }) },
          tabCreated: true,
          tabId,
          paneId,
        },
      },
    };
  });
  const client = { ...session.client, rpc };
  const queries = createTestQueryClient();
  const empty = { spaces: [] };
  function Page() {
    const [watched, publish] = useState<VersionedLayout>({ version: 1, value: empty });
    const { create, creating } = useNewSpace(client, "core", watched);
    return (
      <>
        <Toaster />
        <button type="button" onClick={create} disabled={creating}>
          New Space
        </button>
        <button type="button" onClick={() => publish({ version: 2, value: empty })}>
          Older
        </button>
        <button type="button" onClick={() => publish({ version: 4, value: null })}>
          Incomplete
        </button>
        <button type="button" onClick={() => publish({ version: 5, value: empty })}>
          Newer
        </button>
      </>
    );
  }
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={queries}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const button = await screen.findByRole("button", { name: "New Space" });
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeDisabled());
  fireEvent.click(screen.getByRole("button", { name: "Older" }));
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Incomplete" }));
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Newer" }));
  expect(await screen.findByText(/The new Space closed/)).toBeVisible();
  expect(button).toBeEnabled();
  expect(router.state.location.pathname).toBe("/");
});
