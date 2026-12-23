import { type Accessor, computed, type Point, signal, Text, untracked, View } from "nsh";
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

import type { MainStageMode } from "../shell/slots.ts";
import { handleTargetedCommand } from "../shortcuts/index.ts";
import {
  type DesktopMenuEntry,
  IconButton,
  popupMenu,
  Scroll,
  toast,
  Tooltip,
} from "../ui/index.ts";
import { nativeSidebarActions, type SidebarActions } from "./sidebar-actions.ts";
import { unseenResultOf } from "./sidebar-bot-rows.ts";
import { agentMenu, computerMenu, createInSpaceMenu, spaceMenu } from "./sidebar-menus.ts";
import { computerKey, type SidebarRow, spaceKey } from "./sidebar-row.ts";
import { buildSidebarTree } from "./sidebar-tree.ts";
import { SidebarAccountRow } from "./SidebarAccountRow.tsx";
import { type RevealedRow, SidebarTreeRow } from "./SidebarTreeRow.tsx";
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
  readonly deviceApprovals?: Accessor<number>;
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

/** Terminal in front: the Peek over the panes first, then the focused pane. */
function terminalInFront(layout: LayoutShellSnapshot | undefined): string {
  if (!layout) return "";
  if (layout.peek.open) return layout.peek.terminalId;
  return layout.panes.find((pane) => pane.paneId === layout.focusedPaneId)?.terminalId ?? "";
}

/**
 * The sidebar list under the Search strip (`DeskShell.dc.html`, decision 0168): Home, what is
 * pinned, Bots, then every computer with its Spaces and their agents, and the account row.
 */
export function DeskSidebar(props: DeskSidebarProps) {
  const actions: SidebarActions = { ...nativeSidebarActions, ...props.actions };
  // shortcut: folds of Spaces last until the app quits, store them when people ask for more
  const unfolded = signal<ReadonlySet<string>>(new Set());
  const folded = signal<ReadonlySet<string>>(new Set());
  const renamingKey = signal("");
  const revealed = signal<RevealedRow | null>(null);

  const route = computed(() => {
    const surface = props.webSurface?.();
    return surface?.presentation.kind === "page" ? surface.activeRoute : "";
  });
  const now = () => props.nowMs ?? currentTimeMs();

  const tree = computed(() =>
    buildSidebarTree({
      spaces: props.spaces(),
      inbox: props.inbox?.(),
      bots: props.bots?.(),
      current: {
        home: props.stageMode() === "home",
        route: route(),
        terminalId: terminalInFront(props.layout?.()),
      },
      computerFolds: props.computerFolds?.() ?? [],
      unfolded: unfolded(),
      folded: folded(),
      verificationCodes: verificationCodes(props.computers?.().computers ?? []),
      deviceApprovals: props.deviceApprovals?.() ?? 0,
      nowMs: now(),
    }),
  );
  const homeRows = computed(() => [tree().home]);
  const hasPinned = computed(() => tree().pinned.length > 0);
  const signedIn = computed(() => Boolean(props.bots?.().signedIn));

  const setFold = (row: SidebarRow, open: boolean) => {
    if (row.expanded === null || row.expanded === open) return;
    if (row.target.kind === "computer") {
      actions.setComputerOpen(row.target.computer.environmentId, open);
      return;
    }
    unfolded.set(open ? new Set([...unfolded(), row.key]) : without(unfolded(), row.key));
    folded.set(open ? without(folded(), row.key) : new Set([...folded(), row.key]));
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

  const open = (row: SidebarRow) => {
    const { target } = row;
    switch (target.kind) {
      case "home":
        actions.openHome();
        return;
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
        actions.openTarget({
          kind: "terminal",
          environmentId: target.agent.environmentId,
          coreId: target.agent.coreId,
          terminalId: target.agent.terminalId,
        });
        return;
      case "machine":
        actions.openMachine(target.machine.environmentId, target.machine.id, target.machine.name);
        return;
      case "computer":
        // Trying again cannot help while this app is the old one, so the row goes to its update.
        if (resolveComputerUpdate(target.computer)?.side === "app") {
          actions.openSettings("general");
          return;
        }
        retryUnreachable(target.computer);
        setFold(row, row.expanded !== true);
        return;
      case "space": {
        const { activeEnvironmentId, activeCoreId, activeSpaceId } = props.spaces();
        const inFront =
          props.stageMode() === "workbench" &&
          target.computer.environmentId === activeEnvironmentId &&
          target.openSpace.coreId === activeCoreId &&
          target.openSpace.spaceId === activeSpaceId;
        // The Space in front folds and unfolds; any other one is gone to, which opens it.
        if (inFront) {
          setFold(row, row.expanded !== true);
          return;
        }
        const update = resolveComputerUpdate(target.computer);
        if (update) {
          toast({
            title: `Can't open ${target.space.displayName}`,
            description: `${update.detail}, then try again.`,
            tone: "danger",
          });
          return;
        }
        if (!target.computer.online || !target.space.online) {
          const place = target.computer.online ? target.space.machineName : target.computer.name;
          toast({
            title: `${place ?? target.computer.name} is offline`,
            description: "Check that it is on and connected, then try again.",
            tone: "danger",
          });
          return;
        }
        folded.set(without(folded(), spaceKey(target.space)));
        actions.openSpace(target.openSpace);
      }
    }
  };

  const showMenu = (menuId: string, items: readonly DesktopMenuEntry[], at?: Point) => {
    if (items.length === 0) return;
    void popupMenu(items, {
      menuId,
      ...(at ? { at } : {}),
      ...(props.skipNativePopup ? { skipNativePopup: true } : {}),
    });
  };

  const add = (row: SidebarRow) => {
    const { target } = row;
    if (target.kind === "computer") actions.createSpace(target.computer.environmentId);
    if (target.kind === "machine") {
      actions.createSpace(target.machine.environmentId, target.machine.id);
    }
    if (target.kind === "space") {
      showMenu(
        "sidebar-create",
        createInSpaceMenu(target, actions, {
          scratch: props.scratch?.(),
          onOpenNewTerminal: props.onOpenNewTerminal,
        }),
      );
    }
  };

  /** Menu of the Bots label, the only way back for hidden Bots. */
  const botsMenu = (at: Point) => {
    const bots = props.bots?.();
    if (!bots?.signedIn) return;
    showMenu(
      "sidebar-bots",
      [
        { id: "new-bot", label: "New Bot", icon: "plus", onSelect: newBot },
        bots.hiddenBotIds.length > 0 && {
          id: "show-hidden-bots",
          label: "Show hidden Bots",
          icon: "eye",
          onSelect: actions.showHiddenBots,
        },
      ],
      at,
    );
  };

  const contextMenu = (row: SidebarRow, at: Point) => {
    const { target } = row;
    switch (target.kind) {
      case "agent":
        showMenu("sidebar-agent", agentMenu(target.agent, actions), at);
        return;
      case "newBot":
        botsMenu(at);
        return;
      case "bot": {
        const { botId } = target.bot;
        showMenu(
          "sidebar-bot",
          [
            { id: "new-bot", label: "New Bot", icon: "plus", onSelect: newBot },
            {
              id: "hide-from-sidebar",
              label: "Hide from sidebar",
              icon: "eye",
              onSelect: () => actions.hideBot(botId),
            },
          ],
          at,
        );
        return;
      }
      case "computer":
        showMenu(
          "sidebar-computer",
          computerMenu(target, actions, {
            serviceOrigin: signedIn() ? (props.webSurface?.().serviceOrigin ?? "") : "",
            nowMs: now(),
          }),
          at,
        );
        return;
      case "space":
        showMenu(
          "sidebar-space",
          spaceMenu(target, actions, { onRename: () => renamingKey.set(row.key) }),
          at,
        );
        return;
      default:
    }
  };

  const rows = (list: Accessor<readonly SidebarRow[]>) => (
    <Each of={list()} key={(row) => row.key}>
      {(row) => (
        <SidebarTreeRow
          row={row}
          renaming={() => renamingKey() === row().key}
          revealed={revealed}
          onOpen={open}
          onFold={setFold}
          onAdd={add}
          onRetry={({ target }) => {
            if (target.kind === "computer") retryUnreachable(target.computer);
          }}
          onMenu={contextMenu}
          onRename={(current, name) => {
            renamingKey.set("");
            if (current.target.kind === "space") {
              actions.renameSpace(current.target.space, name);
            }
          }}
          onCancelRename={() => renamingKey.set("")}
        />
      )}
    </Each>
  );

  const section = (
    label: string,
    list: Accessor<readonly SidebarRow[]>,
    plus?: { readonly label: string; readonly visible: Accessor<boolean>; onPress: () => void },
    onMenu?: (at: Point) => void,
  ) => (
    <View
      testID={`sidebar-group-${label.toLowerCase()}`}
      role="region"
      accessibilityLabel={label}
      class="mt-4 shrink-0 flex-col gap-px"
    >
      <View
        testID={`sidebar-group-label-${label.toLowerCase()}`}
        class="h-[26px] shrink-0 pl-[9px] pr-1 flex-row items-center"
        onContextMenu={(event) => onMenu?.(event.pagePosition)}
      >
        <Text class="flex-1 text-(--text-label) font-medium text-fg-subtle select-none">
          {label}
        </Text>
        {() =>
          plus?.visible() ? (
            <IconButton
              testID={`sidebar-group-add-${label.toLowerCase()}`}
              icon="plus"
              size="sm"
              iconSize="sm"
              tone="subtle"
              accessibilityLabel={plus.label}
              tooltip={<Tooltip>{plus.label}</Tooltip>}
              onPress={plus.onPress}
            />
          ) : null
        }
      </View>
      {rows(list)}
    </View>
  );

  return (
    <>
      <Scroll testID="sidebar-list" class="flex-1 min-h-0 -mx-2.5" contentClass="px-2.5 flex-col">
        <View class="shrink-0 flex-col">{rows(homeRows)}</View>
        {() => (hasPinned() ? section("Pinned", () => tree().pinned) : null)}
        {props.bots
          ? section(
              "Bots",
              () => tree().bots,
              { label: "New Bot", visible: signedIn, onPress: newBot },
              botsMenu,
            )
          : null}
        {section("Computers", () => tree().computers, {
          label: "Add computer",
          visible: () => true,
          onPress: () => actions.openSettings("devices"),
        })}
      </Scroll>
      <SidebarAccountRow
        account={() => props.account?.()}
        bots={() => props.bots?.()}
        route={route}
        computerNotice={() => Boolean(props.computerNotice?.())}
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
