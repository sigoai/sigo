import {
  type Accessor,
  computed,
  effect,
  type Modifiers,
  type Point,
  signal,
  Text,
  untracked,
  View,
  type ViewRef,
} from "nsh";
import type {
  AccountSnapshot,
  ComputerFoldVm,
  ComputerGroupSliceVm,
  ComputersSnapshot,
  LayoutShellSnapshot,
  ScratchSnapshot,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  WebSurfaceSnapshot,
} from "sigo-native";

import { inboxTargetKey } from "../inbox/inbox-target.ts";
import { reuse } from "../shell/reuse.ts";
import type { MainStageMode } from "../shell/slots.ts";
import { handleTargetedCommand } from "../shortcuts/index.ts";
import { Scroll } from "../ui/index.ts";
import { nativeSidebarActions, type SidebarActions } from "./sidebar-actions.ts";
import {
  buildAgentGroups,
  groupRows,
  isGroupOpen,
  type SidebarAgentGroup,
  type SidebarSort,
} from "./sidebar-agent-groups.ts";
import { collectAgents } from "./sidebar-agents.ts";
import { buildBotRows } from "./sidebar-bot-rows.ts";
import { createSidebarFront } from "./sidebar-front.ts";
import { createRowOpener } from "./sidebar-open-row.ts";
import { buildPlaceRows } from "./sidebar-places.ts";
import { createRowMenus } from "./sidebar-row-menus.ts";
import { computerKey, type SidebarFolds, type SidebarRow, spaceKey } from "./sidebar-row.ts";
import { createAgentSelection } from "./sidebar-selection.ts";
import { SidebarAccountRow } from "./SidebarAccountRow.tsx";
import { SidebarAgentList } from "./SidebarAgentList.tsx";
import { SidebarBotsGroup } from "./SidebarBotsGroup.tsx";
import { SIDEBAR_HEAD, SIDEBAR_HEAD_NAME, SidebarHeadButton } from "./SidebarHeadButton.tsx";
import { SidebarSays } from "./SidebarSays.tsx";
import { type RevealedRow, SidebarTreeRow } from "./SidebarTreeRow.tsx";
import { SidebarUnavailable } from "./SidebarUnavailable.tsx";
import { setSpaceIcon, spaceIcons } from "./space-icons.ts";
import { SpaceIconPicker } from "./SpaceIconPicker.tsx";
import { currentTimeMs, verificationCodes } from "./spaces-model.ts";

export interface DeskSidebarProps {
  readonly spaces: Accessor<SidebarSpacesSliceVm>;
  readonly computerFolds?: Accessor<readonly ComputerFoldVm[]>;
  readonly inbox?: Accessor<SidebarInboxSliceVm | undefined>;
  readonly bots?: Accessor<SidebarBotsSliceVm>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly stageMode: Accessor<MainStageMode>;
  /** A device waits for approval on this computer. */
  readonly deviceWaiting?: Accessor<boolean>;
  readonly computerNotice?: Accessor<boolean>;
  readonly onOpenNewTerminal: () => void;
  /** Brings the sidebar into view when a command elsewhere is about one of its rows. */
  readonly onReveal?: () => void;
  /** Replaces native calls in tests and fixtures. */
  readonly actions?: Partial<SidebarActions>;
  readonly nowMs?: number;
  readonly skipNativePopup?: boolean;
}

function without(keys: ReadonlySet<string>, key: string): ReadonlySet<string> {
  return new Set([...keys].filter((other) => other !== key));
}

/** Minutes are what a row shows, so half of one is soon enough. */
const CLOCK_MS = 30_000;

/**
 * The sidebar under the Search strip (`DeskShell.dc.html`, decision 0179): the places (Bots, and
 * Spaces under their computers), then the agents that work there, and the account row. The two
 * lists scroll by themselves.
 */
export function DeskSidebar(props: DeskSidebarProps) {
  const given: SidebarActions = { ...nativeSidebarActions, ...props.actions };
  const actions: SidebarActions = {
    ...given,
    // A new Space would be out of sight under a folded computer.
    createSpace: (...args) => {
      given.setComputerOpen(args[0], true);
      given.createSpace(...args);
    },
  };
  // shortcut: folds of groups and the order last until the app quits, store them when people ask for more
  const folds = signal<SidebarFolds>({ unfolded: new Set(), folded: new Set() });
  const sort = signal<SidebarSort>("need");
  const renamingKey = signal("");
  const revealed = signal<RevealedRow | null>(null);
  const reconnecting = signal<ReadonlySet<string>>(new Set());
  const iconFor = signal<{ key: string; name: string; anchor: ViewRef } | null>(null);

  const clock = signal(currentTimeMs());
  effect(() => {
    const timer = setInterval(() => clock.set(currentTimeMs()), CLOCK_MS);
    return () => clearInterval(timer);
  });
  const now = () => props.nowMs ?? clock();

  const front = createSidebarFront(props);
  const computerGroups = computed<readonly ComputerGroupSliceVm[]>((previous) =>
    reuse(previous, props.spaces().computers),
  );
  const activeEnvironmentId = computed(() => props.spaces().activeEnvironmentId);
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
      computers: computerGroups(),
      inbox: props.inbox?.(),
      bots: props.bots?.(),
      closing: new Set(closing()),
    }),
  );
  const groups = computed<readonly SidebarAgentGroup[]>((previous) =>
    reuse(previous, buildAgentGroups(agents(), { sort: sort(), nowMs: now() })),
  );
  const selection = createAgentSelection(
    () =>
      groups()
        .filter((group) => isGroupOpen(group, folds(), front.agent()))
        .flatMap((group) => groupRows(group, front.agent())),
    front.has,
  );
  const botRows = computed<readonly SidebarRow[]>((previous) => {
    const bots = props.bots?.();
    return reuse(previous, bots ? buildBotRows(bots) : []);
  });
  const noSpace = computed(() => {
    const layout = props.layout?.();
    return !layout || (layout.connected && layout.spaces.length === 0);
  });
  const placeRows = computed<readonly SidebarRow[]>((previous) =>
    reuse(
      previous,
      buildPlaceRows({
        computers: computerGroups(),
        activeEnvironmentId: activeEnvironmentId(),
        agents: agents(),
        computerFolds: props.computerFolds?.() ?? [],
        icons: spaceIcons(),
        reconnecting: reconnecting(),
        verificationCodes: verificationCodes(props.computers?.().computers ?? []),
        nowMs: now(),
        noSpace: noSpace(),
      }),
    ),
  );
  const signedIn = computed(() => Boolean(props.bots?.().signedIn));
  const hasAgents = computed(() => agents().length > 0);

  const setFold = (key: string, open: boolean) => {
    const { unfolded, folded } = folds();
    folds.set(
      open
        ? { unfolded: new Set([...unfolded, key]), folded: without(folded, key) }
        : { unfolded: without(unfolded, key), folded: new Set([...folded, key]) },
    );
  };
  const foldRow = (row: SidebarRow, open: boolean) => {
    if (row.target.kind === "computer" && row.expanded !== null && row.expanded !== open) {
      actions.setComputerOpen(row.target.computer.environmentId, open);
    }
  };
  const newBot = () => {
    const bots = props.bots?.();
    if (bots?.signedIn) actions.openPage("bot:new", bots.newBotRoute, "New Bot");
    else actions.openSettings("account");
  };

  // A click on a computer that cannot be reached tries it again, and so does Search.
  const retryUnreachable = (computer: ComputerGroupSliceVm) => {
    if (!computer.online && !computer.isSelf) actions.retryComputer(computer.environmentId);
  };

  const revealRow = (row: RevealedRow, environmentId: string) => {
    actions.setComputerOpen(environmentId, true);
    props.onReveal?.();
    revealed.set(row);
  };
  handleTargetedCommand("show-computer", (environmentId) => {
    const { computers } = untracked(props.spaces);
    const computer = computers.find((group) => group.environmentId === environmentId);
    if (computer) {
      untracked(() => {
        retryUnreachable(computer);
        const key = computerKey(environmentId);
        // Without a row it would take the keyboard later, when its first Space is made.
        if (placeRows().some((row) => row.key === key)) {
          revealRow({ key, focus: true }, environmentId);
        } else props.onReveal?.();
      });
    }
    return true;
  });
  handleTargetedCommand("rename-space", (targetKey) => {
    const { activeEnvironmentId, activeCoreId, activeSpaceId } = props.spaces();
    const key = spaceKey({
      environmentId: activeEnvironmentId,
      coreId: activeCoreId,
      spaceId: activeSpaceId,
    });
    if (key !== targetKey) return false;
    untracked(() => {
      revealRow({ key, focus: false }, activeEnvironmentId);
      renamingKey.set(key);
    });
    return true;
  });

  const menus = createRowMenus({
    actions,
    nowMs: now,
    spaces: props.spaces,
    bots: () => ({ signedIn: signedIn(), hidden: props.bots?.().hiddenBotIds.length ?? 0 }),
    scratch: () => props.scratch?.(),
    serviceOrigin: () => (signedIn() ? (props.webSurface?.().serviceOrigin ?? "") : ""),
    onNewBot: newBot,
    onOpenNewTerminal: props.onOpenNewTerminal,
    onRename: (key) => renamingKey.set(key),
    onPickIcon: (row, anchor) => iconFor.set({ key: row.key, name: row.name, anchor }),
    onReconnecting: (key, busy) =>
      reconnecting.set(busy ? new Set([...reconnecting(), key]) : without(reconnecting(), key)),
    skipNativePopup: Boolean(props.skipNativePopup),
  });
  const openRow = createRowOpener({
    actions,
    spaces: props.spaces,
    inbox: () => props.inbox?.(),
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
          {props.bots ? (
            <SidebarBotsGroup
              bots={props.bots}
              empty={() => botRows().length === 0}
              rows={rows(botRows)}
              actions={actions}
              onAdd={newBot}
              onMenu={menus.bots}
            />
          ) : null}
          <View
            testID="sidebar-group-spaces"
            role="region"
            accessibilityLabel="Spaces"
            class="shrink-0 flex-col gap-px"
          >
            <View class={SIDEBAR_HEAD}>
              <Text class={`flex-1 ${SIDEBAR_HEAD_NAME}`}>Spaces</Text>
              <SidebarHeadButton
                testID="sidebar-group-add-spaces"
                icon="plus"
                label="New Space or computer"
                onPress={menus.addPlace}
              />
            </View>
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
              agents={agents}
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
            <View
              testID="sidebar-no-agents"
              role="region"
              accessibilityLabel="Agents"
              class="shrink-0 px-2.5 flex-col gap-px"
            >
              <View class={SIDEBAR_HEAD}>
                <Text class={SIDEBAR_HEAD_NAME}>Agents</Text>
              </View>
              <SidebarSays when={() => true} text="Whoever works in your Spaces." />
            </View>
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
      <SidebarAccountRow
        account={() => props.account?.()}
        bots={() => props.bots?.()}
        route={front.route}
        computerNotice={() => Boolean(props.computerNotice?.())}
        deviceWaiting={() => Boolean(props.deviceWaiting?.())}
        actions={actions}
        onOpenWorkspaces={() => {
          if (props.webSurface?.().openTabs.some((page) => page.tabId === "workspaces")) {
            actions.selectPage("workspaces");
            return;
          }
          const first = props.bots?.().workspaces[0]?.route;
          actions.openPage("workspaces", first ?? "/?workspaces=open", "Workspaces");
        }}
        {...(props.skipNativePopup ? { skipNativePopup: true } : {})}
      />
    </>
  );
}
