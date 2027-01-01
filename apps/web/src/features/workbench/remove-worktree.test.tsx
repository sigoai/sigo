import { WorktreeRemovalRefusal } from "@sigo/daemon-protocol";
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import type { Bindings } from "@sigo/terminal-engine/bindings";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, test } from "vitest";

import { toast, Toaster } from "../../ui/index.ts";
import { environmentKey } from "../environment/environment-api.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import { CoreLayout } from "./core-layout.ts";
import { RemoveWorktree } from "./remove-worktree.tsx";
import { loadTestEngine } from "./testing/load-engine.ts";

let bindings: Bindings;
beforeAll(async () => {
  bindings = await loadTestEngine();
});
afterEach(() => act(() => toast.dismiss()));

const space = {
  name: "Fix",
  spaceId: "fix",
  coreId: "core",
  core: undefined,
  machine: undefined,
  nested: true,
  branch: "fix",
  terminals: ["t1"],
};
const value = {
  spaces: [
    {
      id: "fix",
      name: "Fix",
      tabs: [{ id: "tab", root: { id: "pane", type: "block", content: { terminal: "t1" } } }],
    },
  ],
};

async function check(answer: (call: FakeRpcCall, layout: CoreLayout) => unknown) {
  const calls: FakeRpcCall[] = [];
  const rpc = createFakeRpcClient((call) => {
    calls.push(call);
    if (call.method === "RemoveWorktree" && call.input.checkOnly)
      return { path: "/repo/fix", branch: "fix", changedFiles: 2 };
    return answer(call, layout);
  });
  const session = resolveEnvironmentSession({
    service: new URL("https://service.example"),
    environmentId: "mac",
  })!;
  const client = { ...session.client, connectedRpc: rpc };
  const layout = new CoreLayout({
    environmentId: "mac",
    coreId: "core",
    rpc,
    scene: new bindings.LayoutScene(),
  });
  layout.follow({ version: 1, value });
  const queries = createTestQueryClient();
  const { rerender } = render(
    <QueryClientProvider client={queries}>
      <Toaster />
      <RemoveWorktree
        client={client}
        space={space}
        layout={layout}
        onClose={() => rerender(<Toaster />)}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByText(/2 uncommitted files/)).toHaveTextContent("The branch fix stays.");
  return {
    layout,
    calls,
    confirm: () => fireEvent.click(screen.getByRole("button", { name: "Remove worktree" })),
    clear: () =>
      queries.removeQueries({ queryKey: ["environment", environmentKey(client.target)] }),
    cached: () => queries.getQueryCache().getAll().length,
  };
}

test("closing access to the computer clears the worktree check", async () => {
  const { clear, cached } = await check(() => ({}));
  expect(cached()).toBe(1);
  clear();
  expect(cached()).toBe(0);
});

test("a confirmed removal ends its tabs once and offers no undo", async () => {
  const { confirm, calls, layout } = await check(({ method }) =>
    method === "RemoveWorktree"
      ? { removed: true }
      : {
          result: {
            case: "settled",
            value: { snapshot: { version: 2, valueJson: '{"spaces":[]}' } },
          },
        },
  );
  confirm();
  await screen.findByText("Removed Fix.");
  expect(calls.map(({ method }) => method)).toEqual([
    "RemoveWorktree",
    "RemoveWorktree",
    "EditLayout",
  ]);
  expect(calls[1]?.input).toMatchObject({ expectedPath: "/repo/fix", discardChanges: true });
  expect(layout.store.getState().layout.value?.spaces).toEqual([]);
  expect(layout.store.getState().notice).toBeUndefined();
});

test("a refusal leaves the Space open and explains how to retry", async () => {
  const { confirm, calls } = await check(() => ({
    removed: false,
    refusal: WorktreeRemovalRefusal.LOCKED,
  }));
  confirm();
  await screen.findByText(/Check the folder before removing it again/);
  expect(calls).toHaveLength(2);
});

test("a changed layout after removal leaves the new tabs alone", async () => {
  const { confirm, calls } = await check((_call, layout) => {
    layout.follow({ version: 2, value });
    return { removed: true };
  });
  confirm();
  await screen.findByText(/The worktree is gone. Close the remaining tabs/);
  expect(calls).toHaveLength(2);
});

test("a conflict on the computer after removal never retries a destructive close", async () => {
  const { confirm, calls } = await check(({ method }) => {
    if (method === "RemoveWorktree") return { removed: true };
    return {
      result: {
        case: "conflict",
        value: { snapshot: { version: 2, valueJson: JSON.stringify(value) } },
      },
    };
  });
  confirm();
  await screen.findByText(/The worktree is gone. Close the remaining tabs/);
  expect(calls.map(({ method }) => method)).toEqual([
    "RemoveWorktree",
    "RemoveWorktree",
    "EditLayout",
  ]);
});
