import { createTestQueryClient } from "@sigo/state/testing";
import { NO_INBOX_MARK, type InboxEntry } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { accountInboxView } from "../../inbox/inbox-view.ts";
import { sidebarAgents } from "./agents.ts";
import { useAgentsSection } from "./inbox-section.tsx";

const mark = vi.hoisted(() => vi.fn());
vi.mock("../../inbox/account-inbox.ts", () => ({
  useAccountInbox: () => ({ view, mark, now: 0, inboxes: [] }),
}));

function agent(terminalId: string, parent: InboxEntry["parent"] = null): InboxEntry {
  return {
    reference: { environmentId: "mac", coreId: "core", terminalId },
    createdAt: 1,
    group: "attention",
    state: "needs_you",
    title: terminalId,
    agent: "claude",
    kind: "permission",
    message: "Continue?",
    progress: null,
    since: 10,
    turn: 1,
    parent,
    cwd: "/code/app",
    request: null,
    mark: NO_INBOX_MARK,
  };
}

const parent = agent("alpha");
const helper = agent("helper", parent.reference);
const other = agent("beta");
const view = accountInboxView(
  [
    {
      computer: { id: "mac", name: "Studio", online: true, lastSeenAt: new Date(0) },
      inbox: { entries: [parent, helper, other], fallback: null },
      connected: true,
      refused: undefined,
    },
  ],
  new Set(["mac"]),
  0,
);

function Agents() {
  const section = useAgentsSection(
    sidebarAgents(view, []),
    undefined,
    { tasks: [], onOpen: vi.fn() },
    undefined,
    [],
  );
  return <>{section.content}</>;
}

test("a range includes visible helpers and their menu acts on the whole selection", async () => {
  const router = createRouter({
    routeTree: createRootRoute({ component: Agents }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const first = await screen.findByRole("link", { name: /alpha/ });
  const last = screen.getByRole("link", { name: /beta/ });
  const nested = screen.getByRole("link", { name: /helper/ });
  fireEvent.click(first, { metaKey: true, ctrlKey: true });
  fireEvent.click(last, { shiftKey: true });
  expect(screen.getByRole("toolbar")).toHaveTextContent("3 selected");
  expect(nested).toHaveAttribute("data-selected", "true");
  fireEvent.contextMenu(nested);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
  expect(mark.mock.calls.map(([entry]) => entry.reference.terminalId)).toEqual([
    "alpha",
    "helper",
    "beta",
  ]);
  fireEvent.click(nested, { metaKey: true, ctrlKey: true });
  expect(screen.getByRole("toolbar")).toHaveTextContent("2 selected");
  expect(nested).toHaveAttribute("data-selected", "false");
});
