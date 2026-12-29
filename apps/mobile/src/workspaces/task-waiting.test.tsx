import { createTestQueryClient } from "@sigo/state/testing";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

import { useContainerInbox } from "./use-container-inbox.ts";

const clear = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./workspace-notifications.ts", () => ({ clearStaleWorkspacePresented: clear }));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("../account/account-client.ts", () => ({ readBearer: () => Promise.resolve("bearer") }));

it("refreshes the waiting rows on foreground after another device reads a Task", async () => {
  const service = new URL("https://sigo.example");
  const workspace = { id: "payments", name: "Payments", color: "tile-1" };
  let waiting = [
    {
      workspace,
      total: 1,
      items: [
        {
          reason: "mention",
          workspace,
          commentId: "first",
          subject: { kind: "task", id: "task", key: "PAY-1", title: "Pay suppliers" },
          actorName: "Bea",
          via: null,
          excerpt: "@Ada Please check",
          since: 1,
          at: 1,
        },
      ],
    },
  ];
  vi.stubGlobal("fetch", (url: string) =>
    Promise.resolve(
      Response.json(url.endsWith("/inbox") ? { items: [], notifications: [], waiting } : []),
    ),
  );
  function Home({ active }: { active: boolean }) {
    const { waiting: rows } = useContainerInbox({
      service,
      active,
      now: 100,
      activeContainer: undefined,
      onJoined: undefined,
      onOpenJoin: undefined,
      onRemoved: undefined,
    });
    return rows.rows
      .map(({ subject }) => (subject.kind === "task" ? subject.key : subject.title))
      .join(" ");
  }
  const root = createRoot();
  const client = createTestQueryClient();
  const show = async (active: boolean) => {
    await act(async () => {
      focusManager.setFocused(active);
      root.render(
        <QueryClientProvider client={client}>
          <Home active={active} />
        </QueryClientProvider>,
      );
    });
  };
  try {
    await show(true);
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(root.container.children).toEqual(["PAY-1"]);
      expect(clear).toHaveBeenCalledWith(service, expect.objectContaining({ waiting }));
    });
    await show(false);
    waiting = [];
    await show(true);
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(root.container.children).toEqual([]);
    });
  } finally {
    act(() => root.unmount());
    focusManager.setFocused(undefined);
    client.clear();
    vi.unstubAllGlobals();
  }
});
