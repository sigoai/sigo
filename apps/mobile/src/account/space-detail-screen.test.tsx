import { LayoutEditUnconfirmed } from "@sigo/layout/client";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

const applyLayoutEdit = vi.hoisted(() => vi.fn());
vi.mock("./computer-update-callout.tsx", () => ({ ComputerUpdateCallout: "Update" }));
vi.mock("react-native", () => ({
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: "View",
}));
vi.mock("@sigo/layout/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  applyLayoutEdit,
}));
vi.mock("../ui/index.ts", () => ({
  Button: "Button",
  Callout: "Callout",
  EmptyState: "EmptyState",
  FormScrollView: "FormScrollView",
  SkeletonList: "SkeletonList",
}));
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => ({ id: "env-1", rpc: {} }),
}));
vi.mock("../page-header/page-header-slot.tsx", () => ({ PageHeaderDeclaration: "PageHeader" }));
vi.mock("../page-header/use-page-scrolled.ts", () => ({
  usePageScrolled: () => ({ scrolled: false, scrollProps: {} }),
}));
vi.mock("./computer-screen.tsx", () => ({ refusalMessages: {} }));
vi.mock("./space-detail.tsx", () => ({
  SpaceDetail: "SpaceDetail",
  spaceDetailPageHeader: (header: object) => header,
}));
vi.mock("./use-computer.ts", () => ({
  useComputerAccess: () => ({
    state: {
      kind: "ready",
      directory: { cores: [{ coreId: "core-1", name: "default", terminals: [] }] },
    },
    retry: vi.fn(),
  }),
  useComputerConnectionNotice: () => ({ interrupted: false }),
}));
vi.mock("./use-computer-layouts.ts", () => ({
  useComputerLayouts: () => ({
    views: [
      {
        version: 1,
        value: {
          spaces: [
            {
              id: "space-1",
              name: "sigo",
              tabs: [
                {
                  id: "tab-1",
                  name: "zsh",
                  root: { id: "p1", type: "block", content: { terminal: "t1" } },
                },
              ],
            },
          ],
        },
      },
    ],
    retry: vi.fn(),
  }),
}));
import { SpaceDetailScreen } from "./space-detail-screen.tsx";

it("disables the start actions in More while a terminal is being added", async () => {
  let refuse: (error: Error) => void = () => undefined;
  applyLayoutEdit.mockReturnValueOnce(
    new Promise((_, reject) => {
      refuse = reject;
    }),
  );
  const client = createTestQueryClient();
  const root = createRoot();
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <SpaceDetailScreen
          service={new URL("https://api.sigo.sh")}
          target={{
            environmentId: "env-1",
            computerName: "MacBook",
            coreId: "core-1",
            spaceId: "space-1",
            spaceName: "sigo",
          }}
          inboxes={[]}
          active
          networkEpoch={0}
          onBack={vi.fn()}
          onOpenTerminal={vi.fn()}
        />
      </QueryClientProvider>,
    ),
  );
  const more = (): { title: string; disabled?: boolean; onPress: () => void }[] =>
    root.container.queryAll((node) => node.type === "PageHeader")[0]?.props.header.right[0].actions;
  const disabled = () =>
    more()
      .filter((action) => action.disabled)
      .map((action) => action.title);

  expect(disabled()).toEqual([]);
  act(() => more()[0]?.onPress());
  expect(applyLayoutEdit).toHaveBeenCalledTimes(1);
  expect(disabled()).toEqual(["New terminal", "Start Claude", "Start Codex"]);
  await act(async () => refuse(new Error("Offline")));
  expect(disabled()).toEqual([]);

  // The computer answered nothing: the message says so, and nothing is sent again.
  const error = () =>
    root.container.queryAll((node) => node.type === "SpaceDetail")[0]?.props.createError;
  applyLayoutEdit.mockRejectedValueOnce(new LayoutEditUnconfirmed(new Error("timeout")));
  await act(async () => more()[1]?.onPress());
  expect(error()).toContain("Look for it here before you try again.");
  expect(applyLayoutEdit).toHaveBeenCalledTimes(2);
  expect(applyLayoutEdit.mock.calls[1]?.[1].intent).toMatchObject({
    placement: { kind: "tab-current-directory", spaceId: "space-1", terminal: "t1" },
    run: { kind: "agent-preset", preset: "claude" },
  });
  act(() => root.unmount());
  client.clear();
});
