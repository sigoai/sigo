import {
  type Accessor,
  computed,
  type Modifiers,
  type Point,
  signal,
  View,
  type ViewRef,
} from "nsh";
import type {
  ComputerFoldVm,
  ComputerGroupSliceVm,
  ComputersSnapshot,
  LayoutShellSnapshot,
  MachineFoldVm,
  ScratchSnapshot,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  WaitingSliceVm,
  WebSurfaceSnapshot,
} from "sigo-native";

import { inboxTargetKey } from "../inbox/inbox-target.ts";
import { reuse } from "../shell/reuse.ts";
import type { MainStageMode } from "../shell/slots.ts";
import { Scroll } from "../ui/index.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import {
  buildAgentGroups,
  groupRows,
  isGroupOpen,
  type SidebarAgentGroup,
  type SidebarSort,
} from "./sidebar-agent-groups.ts";
import { collectAgents } from "./sidebar-agents.ts";
import { handleSidebarCommands } from "./sidebar-commands.ts";
import { hiddenNeeds, isListed } from "./sidebar-filter.ts";
import { createSidebarFront } from "./sidebar-front.ts";
import { createRowOpener } from "./sidebar-open-row.ts";
import { buildPlaceRows, type SidebarListing } from "./sidebar-places.ts";
import { createRowMenus } from "./sidebar-row-menus.ts";
import type { SidebarFolds, SidebarRow } from "./sidebar-row.ts";
import { createAgentSelection } from "./sidebar-selection.ts";
import { SidebarAgentList } from "./SidebarAgentList.tsx";
import { SidebarNoAgents } from "./SidebarNoAgents.tsx";
import { SidebarSays } from "./SidebarSays.tsx";
import { SidebarSpacesHead } from "./SidebarSpacesHead.tsx";
import { type RevealedRow, SidebarTreeRow } from "./SidebarTreeRow.tsx";
import { SidebarUnavailable } from "./SidebarUnavailable.tsx";
import { setSpaceIcon, spaceIcons } from "./space-icons.ts";
import { SpaceIconPicker } from "./SpaceIconPicker.tsx";
import { verificationCodes } from "./spaces-model.ts";

export interface TerminalsListProps {
  readonly spaces: Accessor<SidebarSpacesSliceVm>;
  readonly computerFolds?: Accessor<readonly ComputerFoldVm[]>;
  readonly machineFolds?: Accessor<readonly MachineFoldVm[]>;
  readonly inbox?: Accessor<SidebarInboxSliceVm | undefined>;
  /** What waits, for the new devices in it. */
  readonly waiting?: Accessor<WaitingSliceVm>;
  readonly signedIn: Accessor<boolean>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly stageMode: Accessor<MainStageMode>;
  readonly nowMs: Accessor<number>;
  readonly onOpenNewTerminal: () => void;
  /** Brings this list into view when a command elsewhere is about one of its rows. */
  readonly onReveal: () => void;
  readonly actions: SidebarActions;
  readonly skipNativePopup: boolean;
}

function without(keys: ReadonlySet<string>, key: string): ReadonlySet<string> {
  return new Set([...keys].filter((other) => other !== key));
}

/**
 * What runs on the computers (`DeskShell.dc.html`, decisions 0179 and 0227): the Spaces under their
 * computers, then the agents that work there. The two scroll by themselves. What a Bot works on is
 * in the list of Bots.
 */
export function TerminalsList(props: TerminalsListProps) {
  const actions: SidebarActions = {
    ...props.actions,
    // A new Space would be out of sight under a folded computer or machine.
    createSpace: (...args) => {
      const [environmentId, machineId] = args;
      props.actions.setComputerOpen(environmentId, true);
      if (machineId !== undefined) {
        props.actions.setMachineOpen(environmentId, machineId, true);
      }
      props.actions.createSpace(...args);
    },
  };
  // shortcut: folds of groups and the order last until the app quits, store them when people ask for more
  const folds = signal<SidebarFolds>({ unfolded: new Set(), folded: new Set() });
  const sort = signal<SidebarSort>("need");
  const renamingKey = signal("");
  const revealed = signal<RevealedRow | null>(null);
  const reconnecting = signal<ReadonlySet<string>>(new Set());
  const iconFor = signal<{ key: string; name: string; anchor: ViewRef } | null>(null);

  const now = props.nowMs;
  const front = createSidebarFront(props);
  // Without the Space in front, so that a change to another one makes no list again.
  const listing = computed<SidebarListing>((previous) => {
    const { activeSpaceId: _front, ...rest } = props.spaces();
    return reuse(previous, rest);
  });
  const closing = computed<readonly string[]>((previous) => {
    const { environmentId = "", coreId = "", closingTerminalIds = [] } = props.layout?.() ?? {};
    return reuse(
      previous,
      closingTerminalIds.map((terminalId) =>
        inboxTargetKey({ kind: "terminal", environmentId, coreId, terminalId }),
      ),
    );
  });
  const agents = computed(() =>
    collectAgents({
      computers: listing().computers,
      inbox: props.inbox?.(),
      waiting: props.waiting?.(),
      closing: new Set(closing()),
    }),
  );
  const listedAgents = computed(() =>
    agents().filter(({ target }) => isListed(listing(), target.target.environmentId)),
  );
  const needsElsewhere = computed(() => hiddenNeeds(listing(), agents()).length);
  const groups = computed<readonly SidebarAgentGroup[]>((previous) =>
    reuse(previous, buildAgentGroups(listedAgents(), { sort: sort(), nowMs: now() })),
  );
  const selection = createAgentSelection(
    () =>
      groups()
        .filter((group) => isGroupOpen(group, folds(), front.agent()))
        .flatMap((group) => groupRows(group, front.agent())),
    front.has,
  );
  const noSpace = computed(() => {
    const layout = props.layout?.();
    return !layout || (layout.connected && layout.spaces.length === 0);
  });
  const placeRows = computed<readonly SidebarRow[]>((previous) =>
    reuse(
      previous,
      buildPlaceRows({
        spaces: listing(),
        agents: agents(),
        computerFolds: props.computerFolds?.() ?? [],
        machineFolds: props.machineFolds?.() ?? [],
        icons: spaceIcons(),
        reconnecting: reconnecting(),
        verificationCodes: verificationCodes(props.computers?.().computers ?? []),
        nowMs: now(),
        noSpace: noSpace(),
      }),
    ),
  );
  const hasAgents = computed(() => listedAgents().length > 0);

  const setFold = (key: string, open: boolean) => {
    const { unfolded, folded } = folds();
    folds.set(
      open
        ? { unfolded: new Set([...unfolded, key]), folded: without(folded, key) }
        : { unfolded: without(unfolded, key), folded: new Set([...folded, key]) },
    );
  };
  const foldRow = (row: SidebarRow, open: boolean) => {
    const { target } = row;
    if (row.expanded === null || row.expanded === open) return;
    if (target.kind === "computer") actions.setComputerOpen(target.computer.environmentId, open);
    if (target.kind === "machine") {
      actions.setMachineOpen(target.machine.environmentId, target.machine.id, open);
    }
  };
  // A click on a computer that cannot be reached tries it again, and so does Search.
  const retryUnreachable = (computer: ComputerGroupSliceVm) => {
    if (!computer.online && !computer.isSelf) actions.retryComputer(computer.environmentId);
  };

  const menus = createRowMenus({
    actions,
    nowMs: now,
    spaces: props.spaces,
    agents,
    scratch: () => props.scratch?.(),
    serviceOrigin: () => (props.signedIn() ? (props.webSurface?.().serviceOrigin ?? "") : ""),
    onOpenNewTerminal: props.onOpenNewTerminal,
    onRename: (key) => renamingKey.set(key),
    onPickIcon: (row, anchor) => iconFor.set({ key: row.key, name: row.name, anchor }),
    onReconnecting: (key, busy) =>
      reconnecting.set(busy ? new Set([...reconnecting(), key]) : without(reconnecting(), key)),
    skipNativePopup: props.skipNativePopup,
  });
  handleSidebarCommands({
    actions,
    spaces: props.spaces,
    placeRows,
    onReveal: props.onReveal,
    onRevealed: (row) => revealed.set(row),
    onRetry: retryUnreachable,
    onRename: (key) => renamingKey.set(key),
  });
  const openRow = createRowOpener({
    actions,
    spaces: props.spaces,
    onRetry: retryUnreachable,
    onFold: foldRow,
    onMenu: menus.context,
  });
  const open = (row: SidebarRow, modifiers?: Modifiers) => {
    if (selection.press(row, modifiers)) return true;
    openRow(row);
    return false;
  };
  /** The menu of a row, or of all selected agents when it is one of them. */
  const menu = (row: SidebarRow, at: Point, view: ViewRef | null) => {
    if (selection.has(row.key) && selection.rows().length > 1) {
      menus.several(selection.rows(), at);
      return;
    }
    if (!selection.has(row.key)) selection.clear();
    menus.context(row, at, view);
  };
  const pickedIcon = computed(() => {
    const row = placeRows().find((one) => one.key === iconFor()?.key);
    return row?.space?.icon ?? null;
  });
  const pickingIcon = computed(() => pickedIcon() !== null);

  const rows = (list: Accessor<readonly SidebarRow[]>) => (
    <Each of={list()} key={(row) => row.key}>
      {(row) => (
        <SidebarTreeRow
          row={row}
          front={() => front.has(row())}
          renaming={() => renamingKey() === row().key}
          picked={() =>
            row().target.kind === "agent" && selection.rows().length > 0
              ? selection.has(row().key)
              : null
          }
          revealed={revealed}
          onOpen={open}
          onFold={foldRow}
          onAdd={menus.add}
          onDelete={(one) => menus.remove([one])}
          onRetry={({ target }) => {
            if (target.kind === "computer") retryUnreachable(target.computer);
          }}
          onMenu={menu}
          onRename={(current, name) => {
            renamingKey.set("");
            menus.rename(current, name);
          }}
          onCancelRename={() => renamingKey.set("")}
        />
      )}
    </Each>
  );

  return (
    <>
      <View testID="sidebar-list" class="flex-1 min-h-0 -mx-2.5 flex-col">
        <Scroll
          testID="sidebar-places"
          class={`shrink min-h-0 ${hasAgents() ? "max-h-[60%]" : ""}`}
          contentClass="px-2.5 pb-3 flex-col gap-3"
          fadingEdgeLength={12}
        >
          <View
            testID="sidebar-group-spaces"
            role="region"
            accessibilityLabel="Spaces"
            class="shrink-0 flex-col gap-px"
          >
            <SidebarSpacesHead
              spaces={props.spaces}
              hiddenNeeds={needsElsewhere}
              onFilter={menus.filter}
              onAdd={menus.addPlace}
            />
            <SidebarSays
              when={() => noSpace() && placeRows().length === 0}
              text="The folders you work in."
            />
            {rows(placeRows)}
          </View>
        </Scroll>
        <View class="shrink-0 px-2.5 flex-col">
          <SidebarUnavailable
            testID="sidebar-inbox-unavailable"
            feature="Inbox"
            problem={() => props.inbox?.()?.problem}
            onRetry={actions.retryInbox}
            onOpenSettings={() => actions.openSettings("general")}
          />
        </View>
        {() =>
          hasAgents() ? (
            <SidebarAgentList
              agents={listedAgents}
              groups={groups}
              folds={folds}
              front={front.agent}
              sort={sort}
              onGroupBy={() => menus.groupBy(sort(), (next) => sort.set(next))}
              onFold={setFold}
              onGroupMenu={menus.group}
              rows={rows}
              selection={selection}
              onDelete={menus.remove}
            />
          ) : (
            <SidebarNoAgents />
          )
        }
      </View>
      {() => {
        // A pick changes the icon and must not open the popover anew.
        const target = pickingIcon() ? iconFor() : null;
        return target ? (
          <SpaceIconPicker
            name={target.name}
            icon={pickedIcon() ?? { color: "label-gray", shape: "center" }}
            anchor={target.anchor}
            onPick={(next) => setSpaceIcon(target.key, next)}
            onClose={() => iconFor.set(null)}
          />
        ) : null;
      }}
    </>
  );
}
