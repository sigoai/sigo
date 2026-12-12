import {
  authorizeOwners,
  escapeHint,
  itemScope,
  itemsInScope,
  paletteHome,
  rankPaletteItems,
  scopeKey,
  scopeLabel,
  scopePlaceholder,
  type ItemRef,
  type PaletteResult,
  type Scope,
} from "@sigo/commands";
import { isNavigationShortcut, isShortcutId, type ShortcutId } from "@sigo/keymap";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import {
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandList,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../ui/index.ts";
import { botLink } from "../bots/bot-links.ts";
import { AddPhoneDialog } from "../devices/desktop-add-phone.tsx";
import { computerClient } from "../environment/environment-api.ts";
import { useOpenWorkbenchTerminal } from "../inbox/use-inbox-navigation.ts";
import { useTaskPaletteSource } from "../tasks/index.ts";
import { useCachedWorkspaceMemberships } from "../workspaces/workspaces-api.ts";
import { taskLink } from "../workspaces/workspaces-links.ts";
import { newSpaceTarget, newSpaceUnavailableReason } from "./command-palette.ts";
import { visibleComputers, type Computer } from "./computers.ts";
import { useCreateSpaceAction } from "./create-space.ts";
import { focusedTerminalCwd, useFocusedTerminal } from "./focused-terminal.ts";
import { usePaletteFavorites } from "./palette-favorites-source.ts";
import {
  commandPaletteItems,
  useComputerPaletteItems,
  type ComputerPaletteSource,
} from "./palette-items.ts";
import { recordPaletteChoice, usePaletteMemory } from "./palette-memory-storage.ts";
import {
  flushPaletteVisit,
  useCurrentDestination,
  usePaletteAccount,
} from "./palette-memory-sync.tsx";
import { PaletteResultRow } from "./palette-result-row.tsx";
import { useSplitBeside } from "./pane-requests.ts";
import {
  canRunShortcut,
  captureTargetedShortcut,
  isApple,
  isComposingKey,
  runShortcut,
  shortcutAvailableNow,
  useShortcut,
} from "./shortcuts.ts";
import { useWorkbenchCommands, type PresentedAction } from "./use-action-presentation.ts";
import { useNow } from "./use-now.ts";
import { useOpenScene } from "./use-open-scene.ts";
import { usePaletteSearch } from "./use-palette-search.ts";
import { useWorkbench } from "./workbench-context.ts";
import { useWorkbenchOverlays } from "./workbench-overlays.tsx";
import { useWorkbenchStores } from "./workbench-stores.tsx";

// Command palette (ADR-0065, DeskPalette, decision 0130), shared by the sidebar Search trigger and its shortcut.
// Typing shows one Results list ranked across kinds (Spaces, terminals, Bots, Tasks, Commands); each row ends with its kind.
// Items are projected by their owning contexts from the snapshots of every authorized computer and the open Workspace;
// the sidebar computer filter only lifts that computer's items. Opening the palette starts no request.
// Pressing Cmd+Enter (Ctrl+Enter on Windows/Linux) on a terminal row opens it to the right of the main area's focused pane.

/** cmdk value matching no row: the empty palette has nothing selected until the user moves (ADR-0065). */
const NO_SELECTION = "palette:none";

/** Keys with which the user moves the selection; only these (or the pointer) may select a row in the empty palette. */
const SELECTION_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

/** Cmd+Enter / Ctrl+Enter; Enter during IME composition does not count. */
function isSplitEnter(event: KeyboardEvent) {
  return (
    event.key === "Enter" &&
    (isApple ? event.metaKey : event.ctrlKey) &&
    !event.nativeEvent.isComposing
  );
}

export function CommandPalette({
  open,
  generation,
  initialScope,
  onOpenChange,
  computers,
  filter,
  botsHidden = false,
  onNewBot,
  onShowBots,
  selectedSpace,
}: {
  open: boolean;
  generation: number;
  /** Scope the palette opens in (`search-commands` opens Commands); the root when absent. */
  initialScope?: Scope | undefined;
  onOpenChange: () => void;
  /** Every computer listed for the account; items come from those this device holds current Access to. */
  computers: readonly Computer[];
  /** Sidebar computer filter (`all` or an Environment id): only raises that computer's items and picks the New Space target. */
  filter: string;
  /** Whether the sidebar Bots section is currently hidden. */
  botsHidden?: boolean;
  /** Opens the single-screen New Bot dialog. */
  onNewBot?: (() => void) | undefined;
  /** Restores the hidden Bots section in the sidebar. */
  onShowBots?: (() => void) | undefined;
  /** Selected Space in the sidebar: New Space shares placement rules with the group header `+` (SIGO-195 review A2). */
  selectedSpace?: { environmentId: string; coreId: string } | undefined;
}) {
  // Query and Scope stack; each open starts fresh. Remount the focus trap by open generation so reopening during exit animation still focuses the search input.
  const search = usePaletteSearch(open, initialScope);
  const { query, scope } = search;
  // Row the user moved to (by id) for the current query and Scope; until then the first result is selected. Cmd+Enter acts on it too.
  const [picked, setPicked] = useState({ key: "", id: "" });
  const [addingPhone, setAddingPhone] = useState<number>();
  // Ranking clock for decayed Palette memory (minute precision is plenty for a three-day half-life).
  const now = useNow(open);
  const account = usePaletteAccount();
  const memory = usePaletteMemory(account);
  const favorites = usePaletteFavorites(account);
  const current = useCurrentDestination();
  // Whether the user moved the selection since the query last changed; cmdk's own auto-selection is ignored when empty.
  const moved = useRef(false);
  useEffect(() => {
    if (!open) return;
    // A destination still settling counts before the palette reads Recent.
    flushPaletteVisit();
  }, [open]);
  const createSpace = useCreateSpaceAction();
  const workbench = useWorkbench();
  const navigate = useNavigate();
  const openScene = useOpenScene();
  const openTerminal = useOpenWorkbenchTerminal();
  const { forgetFocus, ownsFocus, restoreFocus } = useWorkbenchOverlays();
  const closeAction = useRef<
    | {
        generation: number;
        run?: () => boolean;
      }
    | undefined
  >(undefined);
  const visible = visibleComputers(computers, filter);
  const filtered = visible.length !== computers.length;
  const sources = useComputerPaletteItems(computers, open);
  const tasks = useTaskPaletteSource();
  const memberships = useCachedWorkspaceMemberships();
  // New Space targets the filtered computer, or the local computer under "All computers"; within a computer, prefer the focused terminal's core.
  const stores = useWorkbenchStores();
  const focus = useFocusedTerminal();
  const spaceHome = newSpaceTarget(visible, filtered, focus, selectedSpace);
  const splitBeside = useSplitBeside();
  useShortcut("new-space", createSpaceNow, {
    available: !!spaceHome && !createSpace.isPending,
    ...(spaceHome && {
      target: JSON.stringify([spaceHome.directory.environmentId, spaceHome.coreId]),
    }),
    ...(spaceHome
      ? { targetLabel: spaceHome.directory.name || "This computer" }
      : { unavailableReason: newSpaceUnavailableReason(visible, filtered) }),
  });
  // Command rows come from the Workbench Command registry (ADR-0065, SIGO-735).
  const commands = useWorkbenchCommands({
    botsHidden,
    palette: {
      addPhone: () => {
        closeAction.current = { generation };
        setAddingPhone(generation);
        onOpenChange();
      },
      newBot: onNewBot && closeThen(onNewBot),
      showBots: onShowBots && closeThen(onShowBots),
    },
  });
  const actions = new Map<string, PresentedAction>(
    commands.actions.map((action) => [action.id, action]),
  );
  const items = open
    ? [...sources.items, ...tasks.items, ...commandPaletteItems(commands.actions)]
    : [];
  const isOwnerAuthorized = authorizeOwners({
    environmentIds: sources.environmentIds,
    workspaceIds: memberships,
  });
  // Empty root palette: Recent, Needs you, Favorites (DeskPalette `empty`); a query or a Scope shows Results.
  const home =
    open && !scope && query.trim() === ""
      ? paletteHome(items, { memory, favorites, current, isOwnerAuthorized })
      : undefined;
  const results = home
    ? home.groups.flatMap((group) => group.results)
    : open
      ? rankPaletteItems(itemsInScope(items, scope), {
          query,
          scope: scopeKey(scope),
          now,
          isOwnerAuthorized,
          memory,
          boostEnvironmentId: filtered ? visible[0]?.environmentId : undefined,
          boostWorkspaceId: tasks.workspaceId,
        })
      : [];
  const userPick = picked.key === search.searchKey ? picked.id : "";
  const fallback = home ? (home.preselected ?? NO_SELECTION) : (results[0]?.id ?? "");
  const selected = results.some(({ id }) => id === userPick) ? userPick : fallback;
  const searchPrompt = "Search or run a command";
  const inputRef = useRef<HTMLInputElement>(null);

  function change(next: boolean) {
    if (!next) onOpenChange();
  }

  function closeForNavigation() {
    forgetFocus(generation);
    onOpenChange();
  }

  /** Cmd+Enter: if the selected row is a terminal on the main area's core, open it to the right of the focused pane; other rows use normal Enter. */
  function splitSelected(event: KeyboardEvent<HTMLDivElement>) {
    if (!isSplitEnter(event) || !canRunShortcut(event.nativeEvent) || !splitBeside) return;
    const ref = results.find(({ id }) => id === selected)?.item.ref;
    if (
      ref?.kind !== "terminal" ||
      ref.environmentId !== splitBeside.environmentId ||
      ref.coreId !== splitBeside.coreId
    )
      return;
    event.preventDefault();
    closeForNavigation();
    splitBeside.split(ref.address);
  }

  /** Runs a row's primary Command; a typed query remembers which row it chose (Palette memory). */
  function choose(ref: ItemRef) {
    if (account && query.trim() !== "")
      recordPaletteChoice(account, { query, scope: scopeKey(scope), ref });
    switch (ref.kind) {
      case "terminal":
        closeForNavigation();
        void openTerminal({
          environmentId: ref.environmentId,
          coreId: ref.coreId,
          address: ref.address,
        });
        return;
      case "space":
        closeForNavigation();
        openScene({
          kind: "workbench",
          environmentId: ref.environmentId,
          coreId: ref.coreId,
          spaceId: ref.spaceId,
        });
        return;
      case "bot":
        closeForNavigation();
        void navigate(botLink(ref.environmentId, ref.botId));
        return;
      case "task": {
        const key = tasks.routeKey(ref.taskId);
        if (!key) return;
        closeForNavigation();
        void navigate(taskLink(ref.workspaceId, key));
        return;
      }
      case "command": {
        const action = actions.get(ref.commandId);
        if (action) chooseAction(action);
        return;
      }
      default:
        return;
    }
  }

  /** One-step creation (SIGO-197): create Space, first tab, and shell directly; uses the focused terminal's cwd on the target computer as the initial directory. */
  function createSpaceNow() {
    if (!spaceHome) return false;
    const { directory, coreId } = spaceHome;
    const environmentId = directory.environmentId;
    return createSpace.create({
      client: computerClient(workbench, environmentId),
      environmentId,
      coreId,
      cwd: focusedTerminalCwd(stores, environmentId, coreId),
    });
  }

  /** Close the palette (keeping focus for the follow-up) before running a palette-only Command. */
  function closeThen(run: () => void) {
    return () => {
      closeAction.current = { generation };
      onOpenChange();
      run();
    };
  }

  function chooseAction(row: PresentedAction) {
    if (row.unavailable || row.local) return;
    if (row.id === "search-commands") {
      // Already in the palette: lock the Commands Scope instead of reopening it.
      search.enter(itemScope("command"));
      return;
    }
    if (isShortcutId(row.id)) chooseShortcut(row.id);
    else commands.run(row.id);
  }

  function chooseShortcut(id: ShortcutId) {
    if (
      id === "new-tab" ||
      id === "rename-tab" ||
      id === "move-tab" ||
      id === "resize-split" ||
      isNavigationShortcut(id)
    ) {
      // Actions move focus to a target outside the palette, so tear down the focus trap first.
      const run = captureTargetedShortcut(id, stores);
      if (!run) return;
      closeAction.current = { generation, run };
      onOpenChange();
      return;
    }
    if (id === "toggle-scratch") {
      // Tear down the palette focus trap before toggling Scratch so opening focuses Scratch and closing returns focus to the prior pane.
      if (!shortcutAvailableNow(id)) return;
      closeAction.current = { generation, run: () => runShortcut(id, stores) };
      onOpenChange();
      return;
    }
    if (!runShortcut(id, stores)) return;
    if (id === "settings" || id === "keyboard-settings") closeAction.current = { generation };
    onOpenChange();
  }

  return (
    <>
      <Dialog open={open} onOpenChange={change} closeOnRouteChange={false}>
        <DialogContent
          key={generation}
          data-command-palette
          anchor="top"
          size="palette"
          showCloseButton={false}
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (closeAction.current?.generation !== generation) {
              restoreFocus(generation);
              return;
            }
            const { run } = closeAction.current;
            closeAction.current = undefined;
            if (!ownsFocus(generation) || !run) return;
            if (run()) forgetFocus(generation);
            else restoreFocus(generation);
          }}
          onEscapeKeyDown={(event) => {
            if (isComposingKey(event)) {
              event.preventDefault();
              return;
            }
            // Esc clears the query, then goes back one Scope, and only then closes (ADR-0065).
            const action = search.keyAction(event);
            if (action && search.runKey(action)) event.preventDefault();
          }}
          className="gap-0 overflow-hidden bg-surface-popover p-0 text-body-lg sm:top-32"
        >
          <DialogHeader className="sr-only">
            <DialogTitle>Command palette</DialogTitle>
            <DialogDescription>{searchPrompt}</DialogDescription>
          </DialogHeader>
          <Command
            shouldFilter={false}
            label="Command palette"
            value={selected}
            onValueChange={(id) => {
              if (home && !moved.current) return;
              setPicked({ key: search.searchKey, id });
            }}
            onPointerMoveCapture={() => {
              moved.current = true;
            }}
            onKeyDown={splitSelected}
            onKeyDownCapture={(event) => {
              // Single key entry for the palette: while an IME composes, every key belongs to the IME (ADR-0065).
              if (isComposingKey(event.nativeEvent)) {
                event.stopPropagation();
                return;
              }
              if (SELECTION_KEYS.has(event.key)) moved.current = true;
              if (event.key === "Enter" && !canRunShortcut(event.nativeEvent)) {
                event.stopPropagation();
                return;
              }
              // Esc reaches the dialog's onEscapeKeyDown first; Tab and Backspace go through the palette key grammar here.
              if (event.key === "Escape" || event.target !== inputRef.current) return;
              const action = search.keyAction(event.nativeEvent);
              if (action && search.runKey(action)) {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
          >
            <CommandInput
              ref={inputRef}
              value={query}
              onValueChange={(next) => {
                moved.current = false;
                search.changeQuery(next);
              }}
              placeholder={scope ? scopePlaceholder(scope) : searchPrompt}
              aria-label={searchPrompt}
              autoFocus
              leading={
                scope && (
                  <ScopeChip
                    label={scopeLabel(scope)}
                    onRemove={() => {
                      search.back();
                      inputRef.current?.focus();
                    }}
                  />
                )
              }
            />
            <CommandList>
              {!home && <CommandEmpty>No results found</CommandEmpty>}
              {home?.groups.map((group) => (
                <CommandGroup key={group.label} heading={group.label}>
                  {group.results.map((result) => (
                    <PaletteResultRow
                      key={result.id}
                      result={result}
                      bot={botOf(result, sources.bot)}
                      onSelect={() => choose(result.item.ref)}
                    />
                  ))}
                </CommandGroup>
              ))}
              {!home && results.length > 0 && (
                <CommandGroup
                  heading={scope ? scopeLabel(scope) : query.trim() ? "Results" : undefined}
                >
                  {results.map((result) => (
                    <PaletteResultRow
                      key={result.id}
                      result={result}
                      showKind={scope?.kind !== "items"}
                      bot={botOf(result, sources.bot)}
                      onSelect={() => choose(result.item.ref)}
                    />
                  ))}
                </CommandGroup>
              )}
            </CommandList>
            <div
              data-slot="palette-footer"
              className="flex h-9.5 items-center gap-4 border-t border-line-hair px-5 text-caption text-fg-subtle"
            >
              <span>↑↓ Select</span>
              {selected !== NO_SELECTION && selected !== "" && <span>↵ Open</span>}
              {splitBeside && <span>{isApple ? "⌘↵" : "Ctrl+↵"} Open in right pane</span>}
              <span className="flex-1" />
              <Button
                type="button"
                size="small"
                variant="ghost"
                className="h-6 px-2 text-caption text-fg-subtle hover:text-fg"
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.stopPropagation();
                }}
                onClick={() => chooseShortcut("keyboard-settings")}
              >
                Keyboard shortcuts
              </Button>
              <span>{escapeHint({ query, stack: search.stack })}</span>
            </div>
          </Command>
        </DialogContent>
      </Dialog>
      <AddPhoneDialog
        open={addingPhone !== undefined}
        onOpenChange={(next) => {
          if (next || addingPhone === undefined) return;
          setAddingPhone(undefined);
          requestAnimationFrame(() => restoreFocus(addingPhone));
        }}
      />
    </>
  );
}

/** Scope chip left of the query (DeskPalette `spaces`); removing it goes back one Scope. */
function ScopeChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Remove ${label} scope`}
      data-slot="palette-scope-chip"
      tabIndex={-1}
      onClick={onRemove}
      className="flex h-6.5 flex-none items-center rounded-capsule bg-fill-selected px-2.5 text-body font-medium text-fg"
    >
      {label}
    </button>
  );
}

function botOf(result: PaletteResult, lookup: ComputerPaletteSource["bot"]) {
  const { ref } = result.item;
  return ref.kind === "bot" ? lookup(ref.environmentId, ref.botId) : undefined;
}
