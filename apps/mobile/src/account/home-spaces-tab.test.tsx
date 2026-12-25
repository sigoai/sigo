import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  alert: vi.fn(),
  applyLayoutEdit: vi.fn(),
  readLayout: vi.fn(),
  present: vi.fn(),
  directory: undefined as object | undefined,
}));
vi.mock("react-native", () => ({ Alert: { alert: mocks.alert } }));
vi.mock("@sigo/layout/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  applyLayoutEdit: mocks.applyLayoutEdit,
  readLayout: mocks.readLayout,
}));
vi.mock("../ui/index.ts", () => ({
  ChoiceSheet: "ChoiceSheet",
  Sheet: "Sheet",
  useSheet: () => ({ present: mocks.present, confirm: vi.fn(), cancel: vi.fn() }),
}));
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: (_service: URL, id: string) => ({ id, rpc: {} }),
}));
vi.mock("../environment/environment-projection-store.ts", () => ({
  getEnvironmentProjectionStore: () => ({
    getSnapshot: () => ({ projection: mocks.directory && { directory: mocks.directory } }),
  }),
}));
vi.mock("./add-computer-sheet.tsx", () => ({ AddComputerSheet: "AddComputerSheet" }));
vi.mock("./spaces-page.tsx", () => ({ SpacesPage: "SpacesPage" }));

import type { PageHeaderMenu } from "../page-header/page-header.ts";
import { HomeSpacesTab } from "./home-spaces-tab.tsx";
import { selectSpacesFilter, spacesFilterStore } from "./spaces-filter.ts";

type Props = ComponentProps<typeof HomeSpacesTab>;
const computer = (id: string, name: string, online = true) =>
  ({ id, name, online }) as NonNullable<Props["computers"]>[number];
const MAC = computer("mac", "MacBook Pro");
const MINI = computer("mini", "Mac mini");

function mount(computers: Props["computers"], extra: Partial<Props> = {}) {
  const client = createTestQueryClient();
  const openSpace = vi.fn();
  const root = createRoot();
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <HomeSpacesTab
          service={new URL("https://api.sigo.sh")}
          computers={computers}
          inboxes={[]}
          indexedSpaces={[]}
          accountName="Mei"
          onConfirmDevice={vi.fn()}
          openSpace={openSpace}
          openTerminal={vi.fn()}
          onOpenComputer={vi.fn()}
          spacesBack={undefined}
          spacesNode={null}
          {...extra}
        />
      </QueryClientProvider>,
    ),
  );
  const menus = () =>
    root.container.queryAll((node) => node.type === "SpacesPage")[0]?.props
      .actions as readonly PageHeaderMenu[];
  const add = (title: string) =>
    menus()
      .at(-1)
      ?.actions.find((action) => action.title === title);
  return { root, openSpace, menus, add };
}

beforeEach(() => {
  vi.clearAllMocks();
  selectSpacesFilter({ kind: "all" });
  mocks.directory = {
    cores: [{ coreId: "vps", machine: { name: "vps" } }, { coreId: "local" }],
  };
  mocks.readLayout.mockResolvedValue({ version: 7, value: { spaces: [] } });
  mocks.applyLayoutEdit.mockImplementation(async (_rpc, { intent }) => ({
    snapshot: {
      version: 8,
      value: { spaces: [{ id: `sp${intent.id.replaceAll("-", "")}`, name: "leen", tabs: [] }] },
    },
  }));
});

it("makes a Space on the only computer and goes to it", async () => {
  const { root, add, menus, openSpace } = mount([MAC]);
  expect(menus()).toHaveLength(1);
  await act(async () => add("New Space")?.onPress());
  expect(mocks.present).not.toHaveBeenCalled();
  expect(mocks.applyLayoutEdit.mock.calls[0]?.[1]).toMatchObject({
    coreId: "local",
    version: 7,
    intent: { kind: "create-terminal", placement: { kind: "space" }, run: { kind: "shell" } },
  });
  expect(openSpace).toHaveBeenCalledWith(
    expect.objectContaining({ environmentId: "mac", coreId: "local", spaceName: "leen" }),
  );
  act(() => root.unmount());
});

it("asks which computer when several are shown, and not when one is chosen", async () => {
  const { root, add, menus, openSpace } = mount([MAC, MINI]);
  expect(menus()).toHaveLength(2);
  mocks.present.mockResolvedValueOnce({ status: "cancelled" });
  await act(async () => add("New Space")?.onPress());
  expect(mocks.applyLayoutEdit).not.toHaveBeenCalled();

  mocks.present.mockResolvedValueOnce({ status: "confirmed", value: "mini" });
  await act(async () => add("New Space")?.onPress());
  expect(openSpace).toHaveBeenLastCalledWith(expect.objectContaining({ environmentId: "mini" }));

  act(() => selectSpacesFilter({ kind: "computer", id: "mac" }));
  await act(async () => add("New Space")?.onPress());
  expect(mocks.present).toHaveBeenCalledTimes(2);
  expect(openSpace).toHaveBeenLastCalledWith(expect.objectContaining({ environmentId: "mac" }));
  act(() => root.unmount());
});

it("sends nothing to a computer that this phone has not opened, and says why", async () => {
  mocks.directory = undefined;
  const { root, add, openSpace } = mount([MAC]);
  await act(async () => add("New Space")?.onPress());
  expect(mocks.applyLayoutEdit).not.toHaveBeenCalled();
  expect(openSpace).not.toHaveBeenCalled();
  expect(spacesFilterStore.getState()).toEqual({ kind: "computer", id: "mac" });
  expect(mocks.alert).toHaveBeenCalledWith(
    "No new Space yet",
    expect.stringContaining("was not connected to MacBook Pro"),
  );
  act(() => root.unmount());
});

it("cannot make a Space while every computer is offline, but can add a computer", () => {
  const { root, add } = mount([computer("mac", "MacBook Pro", false)]);
  expect(add("New Space")?.disabled).toBe(true);
  expect(add("Add computer")?.disabled).toBeUndefined();
  act(() => root.unmount());
});

it("shows no actions while a device code is confirmed", () => {
  const { root, menus } = mount([MAC, MINI], {
    spacesBack: { title: "Spaces", onPress: vi.fn() },
  });
  expect(menus()).toEqual([]);
  act(() => root.unmount());
});
