import { type Accessor, computed, effect, signal, Text, untracked, View, type ViewRef } from "nsh";
import type {
  AccountSnapshot,
  ComputerFoldVm,
  ComputerGroupSliceVm,
  ComputersSnapshot,
  LayoutShellSnapshot,
  ScratchSnapshot,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
  SidebarSpaceSliceVm,
  SidebarSpacesSliceVm,
  WebSurfaceSnapshot,
} from "sigo-native";

import type { MainStageMode } from "../shell/slots.ts";
import { terminalInFront } from "../shell/terminal-ref.ts";
import { handleTargetedCommand } from "../shortcuts/index.ts";
import { Scroll, toast } from "../ui/index.ts";
import { nativeSidebarActions, type SidebarActions } from "./sidebar-actions.ts";
import { buildAgentGroups, type SidebarSort } from "./sidebar-agent-groups.ts";
import { collectAgents } from "./sidebar-agents.ts";
import { buildBotRows, unseenResultOf } from "./sidebar-bot-rows.ts";
import { buildPlaceRows } from "./sidebar-places.ts";
import { createRowMenus } from "./sidebar-row-menus.ts";
import {
  computerKey,
  type SidebarAgentTarget,
  type SidebarCurrent,
  type SidebarFolds,
  type SidebarRow,
  spaceKey,
} from "./sidebar-row.ts";
import { SidebarAccountRow } from "./SidebarAccountRow.tsx";
import { SidebarAgentList } from "./SidebarAgentList.tsx";
import { SIDEBAR_HEAD, SIDEBAR_HEAD_NAME, SidebarHeadButton } from "./SidebarHeadButton.tsx";
import { type RevealedRow, SidebarTreeRow } from "./SidebarTreeRow.tsx";
import { setSpaceIcon, spaceIcons } from "./space-icons.ts";
import { SpaceIconPicker } from "./SpaceIconPicker.tsx";
import { currentTimeMs, resolveComputerUpdate, verificationCodes } from "./spaces-model.ts";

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

function isOffline(place: string, description: string): void {
  toast({ title: `${place} is offline`, description, tone: "danger" });
}

/** Minutes are what a row shows, so half of one is soon enough. */
const CLOCK_MS = 30_000;

/**
 * The sidebar under the Search strip (`DeskShell.dc.html`, decision 0179): the places (Bots, and
 * Spaces under their computers), then the agents that work there, and the account row. The two
 * lists scroll by themselves.
 */
export function DeskSidebar(props: DeskSidebarProps) {
  const actions: SidebarActions = { ...nativeSidebarActions, ...props.actions };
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

  const route = computed(() => {
    const surface = props.webSurface?.();
    return surface?.presentation.kind === "page" ? surface.activeRoute : "";
  });
  const current = computed<SidebarCurrent>(() => {
    const mode = props.stageMode();
    return {
      work: route() === "" && (mode === "workbench" || mode === "emptyWork"),
      route: route(),
      terminal: terminalInFront(props.layout?.()),
    };
  });

  const agents = computed(() =>
    collectAgents({ spaces: props.spaces(), inbox: props.inbox?.(), bots: props.bots?.() }),
  );
  const groups = computed(() =>
    buildAgentGroups(agents(), {
      sort: sort(),
      current: current(),
      folds: folds(),
      nowMs: now(),
    }),
  );
  const botRows = computed(() => {
    const bots = props.bots?.();
    return bots ? buildBotRows(bots, current()) : [];
  });
  const placeRows = computed(() =>
    buildPlaceRows({
      spaces: props.spaces(),
      agents: agents(),
      current: current(),
      computerFolds: props.computerFolds?.() ?? [],
      icons: spaceIcons(),
      reconnecting: reconnecting(),
      verificationCodes: verificationCodes(props.computers?.().computers ?? []),
      nowMs: now(),
    }),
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
        revealRow({ key: computerKey(environmentId), focus: true }, environmentId);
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

  const openAgent = (row: SidebarRow, { target, request }: SidebarAgentTarget) => {
    // What waits there cannot be decided from here (SIGO-1216).
    if (row.off && row.state === "needs") {
      const computer = props
        .spaces()
        .computers.find(({ environmentId }) => environmentId === target.environmentId);
      isOffline(
        computer?.name ?? "Its computer",
        "Answer on that computer, or connect it and try again.",
      );
      return;
    }
    if (request) menus.context(row);
    else actions.openTarget(target);
  };

  const openSpace = (computer: ComputerGroupSliceVm, space: SidebarSpaceSliceVm) => {
    const update = resolveComputerUpdate(computer);
    if (update) {
      toast({
        title: `Can't open ${space.displayName}`,
        description: `${update.detail}, then try again.`,
        tone: "danger",
      });
    } else if (!computer.online || !space.online) {
      const place = (computer.online && space.machineName) || computer.name;
      isOffline(place, "Check that it is on and connected, then try again.");
    } else actions.openSpace(space);
  };

  const open = (row: SidebarRow) => {
    const { target } = row;
    switch (target.kind) {
      case "newBot":
        newBot();
        return;
      case "bot": {
        const { bot } = target;
        const result = unseenResultOf(bot, props.inbox?.()?.entries ?? []);
        if (result) actions.openTarget(result);
        else actions.openPage(`bot:${bot.botId}`, bot.route, bot.name);
        return;
      }
      case "agent":
        openAgent(row, target.agent);
        return;
      case "machine":
        // Nothing to go to while it cannot be reached, so a click says what can be done.
        if (target.machine.online) {
          actions.openMachine(target.machine.environmentId, target.machine.id, target.machine.name);
        } else menus.context(row);
        return;
      case "computer":
        // Trying again cannot help while this app is the old one, so the row goes to its update.
        if (resolveComputerUpdate(target.computer)?.side === "app") {
          actions.openSettings("general");
          return;
        }
        retryUnreachable(target.computer);
        foldRow(row, row.expanded !== true);
        return;
      case "newSpace":
        actions.createSpace(target.computer.environmentId);
        return;
      case "space":
        openSpace(target.computer, target.space);
    }
  };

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
          renaming={() => renamingKey() === row().key}
          revealed={revealed}
          onOpen={open}
          onFold={foldRow}
          onAdd={menus.add}
          onRetry={({ target }) => {
            if (target.kind === "computer") retryUnreachable(target.computer);
          }}
          onMenu={menus.context}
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
            <View
              testID="sidebar-group-bots"
              role="region"
              accessibilityLabel="Bots"
              class="shrink-0 flex-col gap-px"
            >
              <View
                testID="sidebar-group-label-bots"
                class={SIDEBAR_HEAD}
                onContextMenu={(event) => menus.bots(event.pagePosition)}
              >
                <Text class={`flex-1 ${SIDEBAR_HEAD_NAME}`}>Bots</Text>
                {() =>
                  signedIn() ? (
                    <SidebarHeadButton
                      testID="sidebar-group-add-bots"
                      icon="plus"
                      label="New Bot"
                      onPress={newBot}
                    />
                  ) : null
                }
              </View>
              {rows(botRows)}
            </View>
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
            {rows(placeRows)}
          </View>
        </Scroll>
        {() =>
          hasAgents() ? (
            <SidebarAgentList
              agents={agents}
              groups={groups}
              sort={sort}
              onSort={(next) => sort.set(next)}
              onFold={setFold}
              onGroupMenu={menus.group}
              rows={rows}
            />
          ) : null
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
        route={route}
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
