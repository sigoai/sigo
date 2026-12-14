import {
  alternateOpenAction,
  escapeHint,
  itemActions,
  itemRefKey,
  itemScope,
  itemsInScope,
  orderSpacesScope,
  paletteHome,
  paletteSections,
  rankPaletteItems,
  scopeKey,
  scopeLabel,
  scopePlaceholder,
  spacesScopePreselected,
  type PaletteResult,
  type Scope,
} from "@sigo/commands";
import { isNavigationShortcut, isShortcutId, type ShortcutId } from "@sigo/keymap";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import {
  Command,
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
import { visibleComputers, type Computer } from "./computers.ts";
import { usePaletteAccount } from "./palette-account.ts";
import { PaletteActionPanel } from "./palette-action-panel.tsx";
import { usePaletteFavorites } from "./palette-favorites.ts";
import { withTabShortcuts } from "./palette-inside.ts";
import { isNavigation, usePaletteItemHandlers } from "./palette-item-handlers.ts";
import { commandPaletteItems } from "./palette-items.ts";
import { guardPaletteKeys, isPaletteComposing, itemKeyIntent } from "./palette-keys.ts";
import { recordPaletteChoice, usePaletteMemory } from "./palette-memory-storage.ts";
import { useCurrentDestination } from "./palette-memory-sync.tsx";
import { panelActions } from "./palette-panel-actions.ts";
import { PaletteFooter, PaletteResultGroups, ScopeChip } from "./palette-results.tsx";
import {
  canRunShortcut,
  captureTargetedShortcut,
  runShortcut,
  shortcutAvailableNow,
  useShortcutHint,
} from "./shortcuts.ts";
import { useWorkbenchCommands, type PresentedAction } from "./use-action-presentation.ts";
import { useNow } from "./use-now.ts";
import { usePaletteClose } from "./use-palette-close.ts";
import { usePaletteNewSpace } from "./use-palette-new-space.ts";
import { usePaletteSearch } from "./use-palette-search.ts";
import { NO_SELECTION, usePaletteSelection } from "./use-palette-selection.ts";
import { usePaletteSources } from "./use-palette-sources.ts";
import { useSpacesQuickSwitch } from "./use-spaces-quick-switch.ts";
import { WORKBENCH_COMMANDS } from "./workbench-commands.ts";
import { useWorkbench } from "./workbench-context.ts";
import { useWorkbenchOverlays } from "./workbench-overlays.tsx";
import { useWorkbenchStores } from "./workbench-stores.tsx";

// Command palette (ADR-0065, DeskPalette, decision 0130), shared by the sidebar Search trigger and its shortcut.
// Typing shows one Results list ranked across kinds; each row ends with its kind. Items come from `usePaletteSources`
// (projections owned by their contexts), so a new item kind needs no change here; the sidebar computer filter only
// lifts that computer's items. Opening the palette starts no request.
// Rows run their item's Commands from the registry: Enter the primary Command, Cmd+Enter (Ctrl+Enter on Windows/Linux)
// the alternate open only while it has a place, and Cmd+K (Ctrl+K) opens the selected item's action panel (SIGO-741).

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
  const [addingPhone, setAddingPhone] = useState<number>();
  // Ranking clock for decayed Palette memory (minute precision is plenty for a three-day half-life).
  const now = useNow(open);
  const account = usePaletteAccount();
  const memory = usePaletteMemory(account);
  const { favorites } = usePaletteFavorites();
  const current = useCurrentDestination();
  const workbench = useWorkbench();
  const { restoreFocus, openPalette } = useWorkbenchOverlays();
  const { closeFor, closeThen, closeForNavigation, onCloseAutoFocus } = usePaletteClose(
    generation,
    onOpenChange,
  );
  const visible = visibleComputers(computers, filter);
  const filtered = visible.length !== computers.length;
  // Items of every kind come from their owning contexts' projections; the palette knows no item kind (ADR-0065).
  const sources = usePaletteSources({
    open,
    computers,
    query,
    scope,
    accountId: account?.accountId,
    memory,
  });
  const stores = useWorkbenchStores();
  usePaletteNewSpace({ visible, filtered, selectedSpace });
  // Command rows come from the Workbench Command registry (ADR-0065, SIGO-735).
  const commands = useWorkbenchCommands({
    botsHidden,
    palette: {
      addPhone: () => {
        setAddingPhone(generation);
        closeFor();
      },
      newBot: onNewBot && closeThen(onNewBot),
      showBots: onShowBots && closeThen(onShowBots),
    },
    items: usePaletteItemHandlers({
      closeForNavigation,
      routeKey: sources.routeKey,
    }),
  });
  const actions = new Map<string, PresentedAction>(
    commands.actions.map((action) => [action.id, action]),
  );
  const items = open ? [...sources.items, ...commandPaletteItems(commands.actions)] : [];
  const { isOwnerAuthorized } = sources;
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
    boostWorkspaceId: sources.boostWorkspaceId,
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
  const selection = usePaletteSelection({
    generation,
    searchKey: search.searchKey,
    results,
    fallback: home
      ? (home.preselected ?? NO_SELECTION)
      : inSpaces
        ? (spacesScopePreselected(results) ?? NO_SELECTION)
        : (results[0]?.id ?? ""),
  });
  const { selected, selectedResult } = selection;
  const focusRef = selectedResult?.item.ref;
  const selectedComputer =
    focusRef?.kind === "computer"
      ? computers.find((computer) => computer.environmentId === focusRef.environmentId)
      : undefined;
  const focusedClient =
    open && selectedComputer?.status === "online"
      ? computerClient(workbench, selectedComputer.environmentId)
      : undefined;
  useEffect(() => {
    focusedClient?.prewarm?.("focus");
  }, [focusedClient]);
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
  // Elsewhere the `search-spaces` key (no default there) only opens the Spaces Scope.
  const quickSwitch = useSpacesQuickSwitch(
    { open, inSpaces, quickSwitch: workbench.host && platform === "macos" },
    {
      openSpaces: () => (open ? search.enter(itemScope("space")) : openPalette(itemScope("space"))),
      advance: selection.advance,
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

  /** In-palette chords on the selected row (`itemKeyIntent`): the action panel, and Commands bound to the press. */
  function itemKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (actionTarget) return;
    const listed = selectedResult
      ? itemActions(WORKBENCH_COMMANDS, commands.context, selectedResult.item)
      : [];
    const intent = itemKeyIntent(event.nativeEvent, platform, listed);
    if (!intent) return;
    // Without a selected row these chords do nothing, and they never close the palette.
    event.preventDefault();
    if (!selectedResult) return;
    if (intent.kind === "action-panel") search.showActions(selectedResult.id);
    else if (intent.kind === "run") commands.runItem(intent.id, selectedResult.item.ref);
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
      if (run) closeFor(run);
      return;
    }
    if (id === "toggle-scratch") {
      // Tear down the palette focus trap before toggling Scratch so opening focuses Scratch and closing returns focus to the prior pane.
      if (shortcutAvailableNow(id)) closeFor(() => runShortcut(id, stores));
      return;
    }
    if (!runShortcut(id, stores)) return;
    // Settings moves focus into its own dialog.
    if (id === "settings" || id === "keyboard-settings") closeFor();
    else onOpenChange();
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
          onCloseAutoFocus={onCloseAutoFocus}
          onKeyDownCapture={guardPaletteKeys}
          onEscapeKeyDown={(event) => {
            // Radix listens for Esc on the document, before the dialog's key entry: same IME rule.
            if (isPaletteComposing(event)) {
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
            onValueChange={selection.onValueChange}
            onPointerMoveCapture={selection.onPointerMoveCapture}
            onKeyDown={itemKeys}
            onKeyDownCapture={(event) => {
              // The dialog's key entry already gave IME composition to the IME (`guardPaletteKeys`).
              selection.onKey(event.key);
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
                selection.onQueryChange();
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
              <PaletteResultGroups
                home={home}
                inside={inside}
                results={results}
                scope={scope}
                query={query}
                selected={selected}
                switchHint={quickSwitch.switching ? spacesHint : undefined}
                bot={sources.bot}
                onChoose={choose}
                onPointerIntent={(result) => {
                  const ref = result.item.ref;
                  if (ref.kind !== "computer") return;
                  const computer = computers.find(
                    ({ environmentId }) => environmentId === ref.environmentId,
                  );
                  if (computer?.status === "online")
                    computerClient(workbench, ref.environmentId).prewarm?.("pointer");
                }}
              />
            </CommandList>
            <PaletteFooter
              platform={platform}
              switching={quickSwitch.switching}
              spacesHint={spacesHint}
              actionsOpen={!!actionTarget}
              hasSelection={!!selectedResult}
              alternate={alternate}
              escape={escapeHint({ query, stack: search.stack, actionsOpen: !!actionTarget })}
              onKeyboardShortcuts={() => chooseShortcut("keyboard-settings")}
            />
          </Command>
          {actionTarget && (
            <PaletteActionPanel
              title={actionTarget.item.title}
              actions={panelActions(
                actionTarget,
                itemActions(WORKBENCH_COMMANDS, commands.context, actionTarget.item),
                actionTarget.item.ref.kind === "command"
                  ? actions.get(actionTarget.item.ref.commandId)
                  : undefined,
              )}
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
