import type { FollowUp } from "@sigo/explainers/contract";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { toast } from "../../ui/index.ts";
import { pageOriginOr } from "../account/page-location.ts";
import { useOpenTerminalPane } from "../environment/use-open-terminal-pane.ts";
import { FollowUpOutcome } from "../explainers/explainer-follow-up-outcome.tsx";

// The links to a terminal from pages that stay open: a Bot's chat and an Explainer's follow-up.

vi.mock("../account/page-location.ts", async (original) => ({
  ...(await original<typeof import("../account/page-location.ts")>()),
  pageOriginOr: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const terminal = { environmentId: "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d", coreId: "main" };
const followUp = {
  id: "f1",
  status: "active",
  environmentId: terminal.environmentId,
  terminal: { coreId: "main", address: "t7" },
} as unknown as FollowUp;

function Links() {
  const openTerminal = useOpenTerminalPane();
  return (
    <>
      <button type="button" onClick={() => openTerminal({ ...terminal, terminalId: "t7" })}>
        Open terminal
      </button>
      <FollowUpOutcome item={followUp} agentName="Claude" retry={() => null} pending={false} />
    </>
  );
}

async function openLinks(origin: string) {
  vi.mocked(pageOriginOr).mockReturnValue(origin);
  const info = vi.spyOn(toast, "info").mockReturnValue("toast");
  const router = createRouter({
    routeTree: createRootRoute({ component: Links, notFoundComponent: Links }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  const link = (await screen.findByText("In progress")) && screen.queryByRole("link");
  fireEvent.click(screen.getByRole("button", { name: "Open terminal" }));
  return { info, router, link };
}

test("https://sigo.sh names Sigo Desktop instead of leading to a terminal", async () => {
  const { info, router, link } = await openLinks("https://sigo.sh");
  expect(link).toBeNull();
  expect(info).toHaveBeenCalledWith("Open this terminal in the Sigo Desktop app.");
  expect(router.state.location.pathname).toBe("/");
});

test("https://staging.sigo.sh leads to the terminal", async () => {
  const { info, router, link } = await openLinks("https://staging.sigo.sh");
  expect(link).not.toBeNull();
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(
      `/computers/${terminal.environmentId}/terminals/main/t7`,
    ),
  );
  expect(info).not.toHaveBeenCalled();
});
