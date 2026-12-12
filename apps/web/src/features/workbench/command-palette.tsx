import {
  advanceQuickSwitch,
  alternateOpenAction,
  authorizeOwners,
  escapeHint,
  itemActions,
  itemRefKey,
  itemScope,
  itemsInScope,
  mergePaletteItems,
  orderSpacesScope,
  paletteHome,
  paletteSections,
  paletteSelection,
  rankPaletteItems,
  scopeKey,
  scopeLabel,
  scopePlaceholder,
  spacesScopePreselected,
  type ItemAction,
  type PaletteResult,
  type Scope,
} from "@sigo/commands";
import { isNavigationShortcut, isShortcutId, type ShortcutId } from "@sigo/keymap";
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
import { AddPhoneDialog } from "../devices/desktop-add-phone.tsx";
import { computerClient } from "../environment/environment-api.ts";
import { useTaskPaletteSource, useTaskSearchSource } from "../tasks/index.ts";
import { useCachedWorkspaceMembershipList } from "../workspaces/workspaces-api.ts";
import { newSpaceTarget, newSpaceUnavailableReason } from "./command-palette.ts";
import { visibleComputers, type Computer } from "./computers.ts";
import { useCreateSpaceAction } from "./create-space.ts";
import { focusedTerminalCwd, useFocusedTerminal } from "./focused-terminal.ts";
import { PaletteActionPanel } from "./palette-action-panel.tsx";
import { actionPanelChord, chordLabel, pressMatchesChord } from "./palette-chords.ts";
import { usePaletteFavorites } from "./palette-favorites.ts";
import { withTabShortcuts } from "./palette-inside.ts";
import { isNavigation, usePaletteItemHandlers } from "./palette-item-handlers.ts";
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
import {
  canRunShortcut,
  captureTargetedShortcut,
  isComposingKey,
  runShortcut,
  shortcutAvailableNow,
  useShortcut,
  useShortcutHint,
} from "./shortcuts.ts";
import { useWorkbenchCommands, type PresentedAction } from "./use-action-presentation.ts";
import { useNow } from "./use-now.ts";
import { usePaletteSearch } from "./use-palette-search.ts";
import { useSpacesQuickSwitch } from "./use-spaces-quick-switch.ts";
import { WORKBENCH_COMMANDS } from "./workbench-commands.ts";
import { useWorkbench } from "./workbench-context.ts";
import { useWorkbenchOverlays } from "./workbench-overlays.tsx";
import { useWorkbenchStores } from "./workbench-stores.tsx";

// Command palette (ADR-0065, DeskPalette, decision 0130), shared by the sidebar Search trigger and its shortcut.
// Typing shows one Results list ranked across kinds (Spaces, terminals, Bots, Tasks, Commands); each row ends with its kind.
// Items are projected by their owning contexts from the snapshots of every authorized computer and the open Workspace;
// the sidebar computer filter only lifts that computer's items. Opening the palette starts no request.
// Rows run their item's Commands from the registry: Enter the primary Command, Cmd+Enter (Ctrl+Enter on Windows/Linux)
// the alternate open only while it has a place, and Cmd+K (Ctrl+K) opens the selected item's action panel (SIGO-741).

/** cmdk value matching no row: the empty palette has nothing selected until the user moves (ADR-0065). */
const NO_SELECTION = "palette:none";

/** Keys with which the user moves the selection; only these (or the pointer) may select a row in the empty palette. */
const SELECTION_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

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
  // Query, Scope stack, and open action panel; each open starts fresh. Remount the focus trap by open generation so reopening during exit animation still focuses the search input.
  const search = usePaletteSearch(open, initialScope);
  const { query, scope, actionsFor } = search;
  // Row the user moved to (by id) for the current query and Scope; until then the first result is selected. Cmd+Enter acts on it too.
  // `steps` counts quick switch presses since that pick; they apply once the rows are there (SIGO-748).
  const [picked, setPicked] = useState({ key: "", id: "", steps: 0 });
  const [addingPhone, setAddingPhone] = useState<number>();
  // Ranking clock for decayed Palette memory (minute precision is plenty for a three-day half-life).
  const now = useNow(open);
  const account = usePaletteAccount();
  const memory = usePaletteMemory(account);
  const { favorites } = usePaletteFavorites();
  const current = useCurrentDestination();
  // Whether the user moved the selection since the query last changed; cmdk's own auto-selection is ignored when empty.
  const moved = useRef(false);
  // Last pointer position over the list: rows sliding under a still pointer (late results) must not select themselves.
  const pointer = useRef("");
  useEffect(() => {
    if (!open) return;
    // A destination still settling counts before the palette reads Recent.
    flushPaletteVisit();
  }, [open]);
  const createSpace = useCreateSpaceAction();
  const workbench = useWorkbench();
  const { forgetFocus, ownsFocus, restoreFocus, openPalette } = useWorkbenchOverlays();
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
  const memberships = useCachedWorkspaceMembershipList();
  // Tasks of Workspaces not open here, searched while typing (SIGO-742); opening the palette sends nothing.
  const taskSearch = useTaskSearchSource({
    open,
    query,
    scope,
    accountId: account?.accountId,
    memory,
  });
  // New Space targets the filtered computer, or the local computer under "All computers"; within a computer, prefer the focused terminal's core.
  const stores = useWorkbenchStores();
  const focus = useFocusedTerminal();
  const spaceHome = newSpaceTarget(visible, filtered, focus, selectedSpace);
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
    items: usePaletteItemHandlers({
      closeForNavigation,
      routeKey: (taskId) => tasks.routeKey(taskId) ?? taskSearch.routeKey(taskId),
    }),
  });
  const actions = new Map<string, PresentedAction>(
    commands.actions.map((action) => [action.id, action]),
  );
  const items = open
    ? mergePaletteItems(
        [...sources.items, ...tasks.items, ...commandPaletteItems(commands.actions)],
        taskSearch.items,
      )
    : [];
  const isOwnerAuthorized = authorizeOwners({
    environmentIds: sources.environmentIds,
    // Until the Workspace list is cached, the search response (checked by the service) vouches for its Workspaces.
    workspaceIds: memberships ?? taskSearch.workspaceIds,
  });
  // Empty root palette: Recent, Needs you, Favorites (DeskPalette `empty`); a query or a Scope shows Results.
  const home =
    open && !scope && query.trim() === ""
      ? paletteHome(items, { memory, favorites, current, isOwnerAuthorized })
      : undefined;
  const rankOptions = {
    query,
    scope: scopeKey(scope),
    now,
    isOwnerAuthorized,
    memory,
    boostEnvironmentId: filtered ? visible[0]?.environmentId : undefined,
    boostWorkspaceId: tasks.workspaceId,
  };
  // Inside a Space (`Tab` on a Space, DeskPalette `inside`): its terminals grouped by tab; the chip names the Space.
  const container = scope?.kind === "inside" ? scope.container : undefined;
  const containerKey = container && itemRefKey(container);
  const containerTitle = containerKey
    ? (items.find((item) => itemRefKey(item.ref) === containerKey)?.title ?? "Space")
    : "";
  const inside =
    open && container
      ? paletteSections(
          withTabShortcuts(
            sources.inside(container) ?? [],
            containerKey === current,
            (tab) => actions.get(`select-tab-${tab}`)?.bindings[0],
          ),
          rankOptions,
        )
      : undefined;
  // Spaces Scope on every platform: previous Space first, current Space last and labelled `Current` (SIGO-748).
  const inSpaces = scope?.kind === "items" && scope.itemKind === "space";
  const ranked = home
    ? home.groups.flatMap((group) => group.results)
    : inside
      ? inside.flatMap((group) => group.results)
      : open
        ? rankPaletteItems(itemsInScope(items, scope), rankOptions)
        : [];
  const results = inSpaces
    ? orderSpacesScope(ranked, { query, memory, current, isOwnerAuthorized })
    : ranked;
  // A pick (and its quick switch presses) belongs to one opening of the palette and one query and Scope (SIGO-748).
  const pickKey = JSON.stringify([generation, search.searchKey]);
  const userPick = picked.key === pickKey ? picked.id : "";
  const steps = picked.key === pickKey ? picked.steps : 0;
  const fallback = home
    ? (home.preselected ?? NO_SELECTION)
    : inSpaces
      ? (spacesScopePreselected(results) ?? NO_SELECTION)
      : (results[0]?.id ?? "");
  // A picked row stays selected while late results reorder; if it leaves, nothing is selected (SIGO-742).
  const base =
    paletteSelection(
      results.map(({ id }) => id),
      { picked: userPick, fallback },
    ) ?? NO_SELECTION;
  const selected =
    steps > 0
      ? (advanceQuickSwitch(
          results.map(({ id, item }) => ({ id, available: !item.accessories?.unavailable })),
          base,
          steps,
        ) ?? base)
      : base;
  const selectedResult = results.find(({ id }) => id === selected);
  const { platform } = commands.context;
  // One alternate-open check feeds the footer hint, the action panel, and Cmd+Enter.
  const alternate =
    selectedResult &&
    alternateOpenAction(WORKBENCH_COMMANDS, commands.context, selectedResult.item);
  // The panel belongs to the item it was opened on; it closes if that item leaves the Results.
  const actionTarget = actionsFor ? results.find(({ id }) => id === actionsFor) : undefined;
  const searchPrompt = "Search or run a command";
  const inputRef = useRef<HTMLInputElement>(null);
  // Cmd+P on macOS Desktop: Spaces Scope, then quick switch while Cmd stays held (DeskPalette `spaces-switching`).
  const quickSwitch = useSpacesQuickSwitch(
    { open, inSpaces, holdKey: platform === "macos" ? "Meta" : "Control" },
    {
      openSpaces: () => (open ? search.enter(itemScope("space")) : openPalette(itemScope("space"))),
      advance: () =>
        setPicked((last) =>
          last.key === pickKey
            ? { ...last, steps: last.steps + 1 }
            : { key: pickKey, id: "", steps: 1 },
        ),
      selectionAvailable: () => !!selectedResult && !selectedResult.item.accessories?.unavailable,
      commit: () => {
        if (selectedResult) choose(selectedResult);
      },
      dismiss: onOpenChange,
    },
  );
  const spacesHint = useShortcutHint("search-spaces");

  function change(next: boolean) {
    if (!next) onOpenChange();
  }

  function closeForNavigation() {
    forgetFocus(generation);
    onOpenChange();
  }

  /** In-palette keys on the selected row: Cmd+K opens its action panel, Cmd+Enter its alternate open, other chords their action. */
  function itemKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (actionTarget || !canRunShortcut(event.nativeEvent)) return;
    if (pressMatchesChord(actionPanelChord(platform), event)) {
      // Without a selected row Cmd+K does nothing, and it never closes the palette.
      event.preventDefault();
      if (selectedResult) search.showActions(selectedResult.id);
      return;
    }
    if (event.key === "Enter" && (platform === "macos" ? event.metaKey : event.ctrlKey)) {
      // Never falls back to the primary Command when the item has no alternate place.
      event.preventDefault();
      if (selectedResult && alternate) commands.runItem(alternate.id, selectedResult.item.ref);
      return;
    }
    if (!selectedResult) return;
    const chorded = itemActions(WORKBENCH_COMMANDS, commands.context, selectedResult.item).find(
      ({ bindings, availability }) =>
        availability.available &&
        bindings[platform].some(
          (chord) => !chord.endsWith("Enter") && pressMatchesChord(chord, event),
        ),
    );
    if (!chorded) return;
    event.preventDefault();
    commands.runItem(chorded.id, selectedResult.item.ref);
  }

  /** Action panel rows; a Command row's own Command has no subject, so the panel adds it as `Run`. */
  function panelActions(result: PaletteResult): ItemAction[] {
    const listed = itemActions(WORKBENCH_COMMANDS, commands.context, result.item);
    const { ref } = result.item;
    if (ref.kind !== "command") return listed;
    const action = actions.get(ref.commandId);
    const reason = result.item.accessories?.unavailable;
    if (!action) return listed;
    return [
      {
        id: action.id,
        title: "Run",
        bindings: { macos: ["Enter"], windows: ["Enter"], linux: ["Enter"] },
        availability: reason ? { available: false, reason } : { available: true },
      },
      ...listed,
    ];
  }

  /** Runs an action panel row; the registry checks availability again, and a Favorite toggle returns to the list. */
  function runAction(result: PaletteResult, id: string) {
    if (result.item.ref.kind === "command" && id === result.item.ref.commandId) {
      choose(result);
      return;
    }
    const outcome = commands.runItem(id, result.item.ref);
    // Opening closes the palette; anything else (such as a Favorite toggle) returns to the list.
    if (outcome.status === "executed" && !isNavigation(id)) closeActions();
  }

  function closeActions() {
    search.showActions("");
    focusSearch();
  }

  function focusSearch() {
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  /** Runs a row's primary Command; a typed query remembers which row it chose (Palette memory). */
  function choose(result: PaletteResult) {
    const { ref, primaryCommand } = result.item;
    if (account && query.trim() !== "")
      recordPaletteChoice(account, { query, scope: scopeKey(scope), ref });
    if (ref.kind === "command") {
      const action = actions.get(ref.commandId);
      if (action) chooseAction(action);
      return;
    }
    commands.runItem(primaryCommand, ref);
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
    if (row.id === "search-spaces") {
      search.enter(itemScope("space"));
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
            // Esc cancels an armed quick switch (closing the palette) before the key grammar runs.
            if (quickSwitch.escape()) {
              event.preventDefault();
              return;
            }
            // Esc leaves the action panel, then clears the query, then goes back one Scope, and only then closes (ADR-0065).
            const action = search.keyAction(event, !!actionTarget, selectedResult?.item);
            if (!action || !search.runKey(action)) return;
            event.preventDefault();
            if (action.kind === "close-actions") focusSearch();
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
              // cmdk selects rows on its own (first row, list changes); only a user move counts as a pick.
              if (!moved.current) return;
              setPicked({ key: pickKey, id, steps: 0 });
            }}
            onPointerMoveCapture={(event) => {
              const at = `${String(event.clientX)},${String(event.clientY)}`;
              if (at === pointer.current) {
                // The browser replays a pointer move when the list shifts under a still pointer; that is no pick.
                event.stopPropagation();
                return;
              }
              pointer.current = at;
              moved.current = true;
              // Pointing at the row that is already selected pins it too; cmdk reports no change for it.
              const row =
                event.target instanceof Element ? event.target.closest("[cmdk-item]") : null;
              const id = row?.getAttribute("data-value");
              // After quick switch presses the selection moved past the pick, so the pointer re-pins it.
              if (id && (id !== userPick || steps > 0)) setPicked({ key: pickKey, id, steps: 0 });
            }}
            onKeyDown={itemKeys}
            onKeyDownCapture={(event) => {
              // Single key entry for the palette: while an IME composes, every key belongs to the IME (ADR-0065).
              if (isComposingKey(event.nativeEvent)) {
                event.stopPropagation();
                return;
              }
              if (SELECTION_KEYS.has(event.key)) {
                moved.current = true;
                // A move key pins the selection even where cmdk cannot move (one row, list edge).
                if (selectedResult && (!userPick || steps > 0))
                  setPicked({ key: pickKey, id: selectedResult.id, steps: 0 });
              }
              if (event.key === "Enter" && !canRunShortcut(event.nativeEvent)) {
                event.stopPropagation();
                return;
              }
              // Esc reaches the dialog's onEscapeKeyDown first; Tab and Backspace go through the palette key grammar here.
              if (event.key === "Escape" || event.target !== inputRef.current) return;
              const action = search.keyAction(
                event.nativeEvent,
                !!actionTarget,
                selectedResult?.item,
              );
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
              placeholder={scope ? scopePlaceholder(scope, containerTitle) : searchPrompt}
              aria-label={searchPrompt}
              autoFocus
              leading={
                scope && (
                  <ScopeChip
                    label={scopeLabel(scope, containerTitle)}
                    inside={scope.kind === "inside"}
                    onRemove={() => {
                      search.back();
                      inputRef.current?.focus();
                    }}
                  />
                )
              }
            />
            <CommandList className={actionTarget ? "min-h-83" : undefined}>
              {!home && <CommandEmpty>No results found</CommandEmpty>}
              {home?.groups.map((group) => (
                <CommandGroup key={group.label} heading={group.label}>
                  {group.results.map((result) => (
                    <PaletteResultRow
                      key={result.id}
                      result={result}
                      bot={botOf(result, sources.bot)}
                      onSelect={() => choose(result)}
                    />
                  ))}
                </CommandGroup>
              ))}
              {inside?.map((group) => (
                <CommandGroup key={group.label} heading={group.label}>
                  {group.results.map((result, index) => (
                    <PaletteResultRow
                      key={result.id}
                      result={index === 0 ? withShortcut(result, group.shortcut) : result}
                      showKind={false}
                      onSelect={() => choose(result)}
                    />
                  ))}
                </CommandGroup>
              ))}
              {!home && !inside && results.length > 0 && (
                <CommandGroup
                  heading={scope ? scopeLabel(scope) : query.trim() ? "Results" : undefined}
                >
                  {results.map((result) => (
                    <PaletteResultRow
                      key={result.id}
                      result={result}
                      showKind={scope?.kind !== "items"}
                      switchHint={
                        quickSwitch.switching && result.id === selected ? spacesHint : undefined
                      }
                      bot={botOf(result, sources.bot)}
                      onSelect={() => choose(result)}
                    />
                  ))}
                </CommandGroup>
              )}
            </CommandList>
            <div
              data-slot="palette-footer"
              className="flex h-9.5 items-center gap-4 border-t border-line-hair px-5 text-caption text-fg-subtle"
            >
              {quickSwitch.switching ? (
                <>
                  <span>{spacesHint} Next</span>
                  <span>Release {platform === "macos" ? "⌘" : "Ctrl"} Open</span>
                </>
              ) : (
                <span>↑↓ Select</span>
              )}
              {quickSwitch.switching ? null : actionTarget ? (
                <span>↵ Choose</span>
              ) : (
                <>
                  {selectedResult && <span>↵ Open</span>}
                  {alternate && (
                    <span>
                      {chordLabel(alternate.bindings[platform][0] ?? "", platform)}{" "}
                      {alternate.title}
                    </span>
                  )}
                  {selectedResult && (
                    <span>{chordLabel(actionPanelChord(platform), platform)} Actions</span>
                  )}
                </>
              )}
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
              <span>
                {quickSwitch.switching
                  ? "esc Cancel"
                  : escapeHint({ query, stack: search.stack, actionsOpen: !!actionTarget })}
              </span>
            </div>
          </Command>
          {actionTarget && (
            <PaletteActionPanel
              title={actionTarget.item.title}
              actions={panelActions(actionTarget)}
              platform={platform}
              onRun={(id) => runAction(actionTarget, id)}
              onClose={closeActions}
            />
          )}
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

/** Scope chip left of the query (DeskPalette `spaces`, `inside`); removing it goes back one Scope. */
function ScopeChip({
  label,
  inside,
  onRemove,
}: {
  label: string;
  /** The chip names a Space the palette went inside: removing it leaves that Space. */
  inside: boolean;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={inside ? `Leave ${label}` : `Remove ${label} scope`}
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

/** The first row of a tab section shows the tab's shortcut (DeskPalette `inside`: `⌘1` on Tab 1). */
function withShortcut(
  result: PaletteResult,
  shortcut: readonly string[] | undefined,
): PaletteResult {
  if (!shortcut) return result;
  const { item } = result;
  return { ...result, item: { ...item, accessories: { ...item.accessories, shortcut } } };
}
