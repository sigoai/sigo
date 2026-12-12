import type { BotSummary } from "@sigo/bots/contract";
import { isNavigationShortcut, type ShortcutId } from "@sigo/keymap";
import type { InboxEntry } from "@sigo/terminals/contract";
import { useQueries } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Command as CommandIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  BotAvatar,
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  InitialTile,
  StatusDot,
} from "../../ui/index.ts";
import { botLink } from "../bots/bot-links.ts";
import { AddPhoneDialog } from "../devices/desktop-add-phone.tsx";
import { computerClient } from "../environment/environment-api.ts";
import { useEnvironmentProjections } from "../environment/environment-projection.ts";
import { useOpenWorkbenchTerminal } from "../inbox/use-inbox-navigation.ts";
import {
  TaskCommandSearchSections,
  WorkspacePaletteScopeBadge,
  useTaskSearchPalette,
} from "../tasks/index.ts";
import {
  ProjectCommandSearchSection,
  useProjectSearchPalette,
} from "../workspaces/projects/project-command-search.tsx";
import { projectLink } from "../workspaces/workspaces-links.ts";
import { taskLink } from "../workspaces/workspaces-links.ts";
import {
  filterPaletteRows,
  highlightMatch,
  newSpaceTarget,
  spacePaletteRows,
  terminalPaletteRows,
  type PaletteSpace,
  type PaletteTerminal,
} from "./command-palette.ts";
import { computerSpaces } from "./computer-spaces.ts";
import type { Computer } from "./computers.ts";
import { useCreateSpaceAction } from "./create-space.ts";
import { focusedTerminalCwd, useFocusedTerminal } from "./focused-terminal.ts";
import { layoutQuery } from "./layout-api.ts";
import { layoutReadable } from "./layout-status.ts";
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
// Cmd+K command palette (MainCards board F3 / DeskPalette): shared by the sidebar search trigger and Cmd+K.
// Searches terminals (Inbox entries plus regular live terminals) and Spaces on visible computers, plus actions like New terminal, New Space, Settings, and Add phone.
// "Visible computers" follows the sidebar's "All computers" filter (SIGO-112); the pill on the right of the input shows the current scope.
// "New tab" directly creates a login-shell tab in the current Space (same as Cmd+T); "New terminal" opens DeskNewTerminal.
// Pressing Cmd+Enter (Ctrl+Enter on Windows/Linux) on a terminal row opens it to the right of the main area's focused pane (split-pane), limited to the main area's core.
import { useActionPresentation, type PresentedAction } from "./use-action-presentation.ts";
import { useOpenScene } from "./use-open-scene.ts";
import { useWorkbench } from "./workbench-context.ts";
import { useWorkbenchOverlays } from "./workbench-overlays.tsx";
import { useWorkbenchStores } from "./workbench-stores.tsx";

const EMPTY_SPACE_NAMES: ReadonlyMap<string, string> = new Map();
const EMPTY_BOTS: readonly BotSummary[] = [];

/** Selected-row return hint (DeskPalette board). */
function SelectedReturnHint() {
  return (
    <CommandShortcut
      aria-hidden="true"
      className="ml-0 hidden group-data-[selected=true]:inline-flex"
    >
      ↵
    </CommandShortcut>
  );
}

/** Highlight matched substring in row title with accent color (DeskPalette board). */
function Highlighted({ text, query }: { text: string; query: string }): ReactNode {
  const { pre, hit, post } = highlightMatch(text, query);
  if (!hit) return text;
  return (
    <>
      {pre}
      <mark data-slot="palette-hit" className="bg-transparent text-accent">
        {hit}
      </mark>
      {post}
    </>
  );
}

function PaletteActionItem({
  action,
  query,
  onSelect,
}: {
  action: PresentedAction;
  query: string;
  onSelect: () => void;
}) {
  return (
    <CommandItem
      value={action.id}
      disabled={!!action.unavailable || action.local}
      onSelect={onSelect}
      className="min-h-10 gap-3 px-3 py-1.5 data-[disabled=true]:opacity-100"
    >
      <span
        aria-hidden="true"
        className="grid size-5.5 flex-none place-items-center rounded-tile bg-fill-regular text-fg-muted"
      >
        <CommandIcon className="size-3.5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium">
          <Highlighted text={action.label} query={query} />
        </span>
        <span className="text-label text-fg-subtle group-data-[selected=true]:text-fg-muted">
          {action.scope} · {action.target} ·{" "}
          {action.unavailable ? `Unavailable · ${action.unavailable}` : action.condition}
          {action.unavailable && action.unavailable !== action.condition
            ? ` · ${action.condition}`
            : ""}
          {action.local && !action.unavailable ? " · Runs in terminal" : ""}
        </span>
      </span>
      <span className="ml-auto flex max-w-48 flex-none flex-wrap justify-end gap-1">
        {action.bindings.length > 0 ? (
          action.bindings.map((binding, index) => (
            <CommandShortcut key={binding} className="ml-0">
              {index > 0 ? `Alias ${binding}` : binding}
            </CommandShortcut>
          ))
        ) : (
          <CommandShortcut className="ml-0">Unbound</CommandShortcut>
        )}
        {action.mode && <CommandShortcut className="ml-0">{action.mode}</CommandShortcut>}
      </span>
    </CommandItem>
  );
}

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
  onOpenChange,
  computers,
  scope,
  filtered,
  entries,
  bots = EMPTY_BOTS,
  botsHidden = false,
  onNewBot,
  onShowBots,
  spaceNames = EMPTY_SPACE_NAMES,
  selectedSpace,
}: {
  open: boolean;
  generation: number;
  onOpenChange: () => void;
  /** Computers visible under the active filter; computers without a readable directory only expose actions. */
  computers: readonly Computer[];
  /** Search scope: "All computers" or the filtered computer's name. */
  scope: string;
  /** Sidebar is filtered to one computer: New Space targets that computer; otherwise targets the local computer. */
  filtered: boolean;
  /** Combined Inbox entries across visible computers (shared with the sidebar). */
  entries: readonly InboxEntry[];
  /** Visible Bots across account computers for quick jump from Cmd+K. */
  bots?: readonly BotSummary[];
  /** Whether the sidebar Bots section is currently hidden. */
  botsHidden?: boolean;
  /** Opens the single-screen New Bot dialog. */
  onNewBot?: (() => void) | undefined;
  /** Restores the hidden Bots section in the sidebar. */
  onShowBots?: (() => void) | undefined;
  /** Terminal -> Space name map (F4), shared with the sidebar Inbox. */
  spaceNames?: ReadonlyMap<string, string>;
  /** Selected Space in the sidebar: Cmd+K New Space shares placement rules with the group header `+` (SIGO-195 review A2). */
  selectedSpace?: { environmentId: string; coreId: string } | undefined;
}) {
  const [query, setQuery] = useState("");
  // Row currently selected by cmdk; Cmd+Enter acts on it.
  const [selected, setSelected] = useState("");
  // Clear query when closing. Remount the focus trap by open generation so reopening during exit animation still focuses the search input.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) setQuery("");
  }
  const [addingPhone, setAddingPhone] = useState<number>();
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
  const baseShown = computers.flatMap(({ directory, name, status }) =>
    directory ? [{ directory, name, status }] : [],
  );
  // Subscribe to live per-terminal titles only while the Command Palette is open so background title updates do not wake the closed palette.
  const liveProjections = useEnvironmentProjections(
    open
      ? baseShown.map(({ directory, status }) => ({
          client: computerClient(workbench, directory.environmentId),
          host: workbench.host,
          enabled: status === "online",
        }))
      : [],
  );
  const shown = baseShown.map((entry, index) => ({
    directory: liveProjections[index]?.projection?.directory ?? entry.directory,
    name: entry.name,
    status: entry.status,
  }));
  // Share the same layout queries with the sidebar Spaces section via React Query cache without extra requests;
  // do not poll offline computers or disconnected machines (SIGO-195 review A5).
  const cores = shown.flatMap(({ directory, status }) =>
    directory.cores.map((core) => ({
      environmentId: directory.environmentId,
      core,
      enabled: layoutReadable(status, core.machine),
    })),
  );
  const layouts = useQueries({
    queries: cores.map(({ environmentId, core, enabled }) =>
      layoutQuery(computerClient(workbench, environmentId), core.coreId, enabled),
    ),
  });
  const layoutOf = new Map(
    cores.map(({ environmentId, core }, index) => [
      `${environmentId}\n${core.coreId}`,
      layouts[index]?.data,
    ]),
  );
  const perComputer = shown.map(({ directory, name }) => ({
    directory,
    name,
    spaces: computerSpaces(
      directory.cores,
      directory.cores.map(({ coreId }) => layoutOf.get(`${directory.environmentId}\n${coreId}`)),
    ),
  }));
  const terminals = perComputer.flatMap(({ directory, name }) =>
    terminalPaletteRows({
      environmentId: directory.environmentId,
      computer: name,
      cores: directory.cores,
      entries,
      spaceNames,
    }),
  );
  // New Space targets the filtered computer, or the local computer under "All computers"; within a computer, prefer the focused terminal's core.
  const stores = useWorkbenchStores();
  const focus = useFocusedTerminal();
  const spaceHome = newSpaceTarget(computers, filtered, focus, selectedSpace);
  const splitBeside = useSplitBeside();
  useShortcut("new-space", createSpaceNow, {
    available: !!spaceHome && !createSpace.isPending,
    ...(spaceHome && {
      target: JSON.stringify([spaceHome.directory.environmentId, spaceHome.coreId]),
    }),
    ...(spaceHome
      ? { targetLabel: spaceHome.directory.name || "This computer" }
      : { unavailableReason: "No available core" }),
  });
  const actions = useActionPresentation({
    canCreateBot: Boolean(onNewBot),
    botsHidden,
  });
  const botRows = filterPaletteRows(
    bots.map((bot) => ({
      id: `bot:${bot.environmentId}:${bot.id}`,
      bot,
      searchText: `${bot.name} ${bot.lastMessagePreview} ${bot.responsibility}`.toLowerCase(),
    })),
    query,
  );
  const terminalRows = filterPaletteRows(terminals, query);
  const spaceRows = filterPaletteRows(
    perComputer.flatMap(({ directory, name, spaces: rows }) =>
      spacePaletteRows(rows, name, directory.environmentId),
    ),
    query,
  );
  const actionRows = filterPaletteRows(actions, query);
  const taskSearchPalette = useTaskSearchPalette(query);
  const projectSearchPalette = useProjectSearchPalette(open ? query : null);
  const hasWorkspaceTaskSearch = taskSearchPalette !== null;
  const searchPrompt = hasWorkspaceTaskSearch
    ? "Search Tasks, terminals, Spaces, or commands"
    : "Search terminals, Spaces, or commands";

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
    const row = terminalRows.find(({ id }) => id === selected);
    if (
      !row ||
      row.reference.environmentId !== splitBeside.environmentId ||
      row.reference.coreId !== splitBeside.coreId
    )
      return;
    event.preventDefault();
    closeForNavigation();
    splitBeside.split(row.reference.address);
  }

  function chooseTerminal(row: PaletteTerminal) {
    closeForNavigation();
    void openTerminal(row.reference);
  }

  function chooseSpace(row: PaletteSpace) {
    closeForNavigation();
    openScene({
      kind: "workbench",
      environmentId: row.environmentId,
      coreId: row.coreId,
      spaceId: row.spaceId,
    });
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

  function chooseAction(row: PresentedAction) {
    if (row.unavailable || row.local) return;
    if (row.id === "add-phone") {
      closeAction.current = { generation };
      setAddingPhone(generation);
      onOpenChange();
      return;
    }
    if (row.id === "new-bot") {
      closeAction.current = { generation };
      onOpenChange();
      onNewBot?.();
      return;
    }
    if (row.id === "show-bots") {
      closeAction.current = { generation };
      onOpenChange();
      onShowBots?.();
      return;
    }
    chooseShortcut(row.id);
  }

  function chooseBot(bot: BotSummary) {
    closeForNavigation();
    void navigate(botLink(bot.environmentId, bot.id));
  }

  function chooseTask(workspaceId: string, taskKey: string) {
    closeForNavigation();
    void navigate(taskLink(workspaceId, taskKey));
  }

  function chooseCreateTask(title: string) {
    if (!taskSearchPalette) return;
    closeAction.current = { generation };
    onOpenChange();
    taskSearchPalette.openNewTask(title);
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
            if (isComposingKey(event)) event.preventDefault();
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
            onValueChange={setSelected}
            onKeyDown={splitSelected}
            onKeyDownCapture={(event) => {
              if (event.key === "Enter" && !canRunShortcut(event.nativeEvent))
                event.stopPropagation();
            }}
          >
            <CommandInput
              value={query}
              onValueChange={setQuery}
              placeholder={searchPrompt}
              aria-label={searchPrompt}
              autoFocus
              trailing={
                taskSearchPalette ? (
                  <WorkspacePaletteScopeBadge
                    name={taskSearchPalette.workspaceName}
                    color={taskSearchPalette.workspaceColor}
                  />
                ) : (
                  <span
                    data-slot="palette-scope"
                    className="flex h-6 flex-none items-center rounded-capsule bg-fill-regular px-2.5 text-label whitespace-nowrap text-fg-muted"
                  >
                    {scope}
                  </span>
                )
              }
            />
            <CommandList>
              {!hasWorkspaceTaskSearch && <CommandEmpty>No results found</CommandEmpty>}
              {taskSearchPalette && (
                <TaskCommandSearchSections
                  palette={taskSearchPalette}
                  query={query}
                  onSelectTask={chooseTask}
                  onCreateTask={chooseCreateTask}
                  showNoTaskMatch={!projectSearchPalette?.matches.length}
                />
              )}
              {projectSearchPalette && (
                <ProjectCommandSearchSection
                  palette={projectSearchPalette}
                  query={query}
                  onSelect={(workspaceId, project) => {
                    closeForNavigation();
                    void navigate(projectLink(workspaceId, project));
                  }}
                />
              )}
              {botRows.length > 0 && (
                <CommandGroup heading="Bots">
                  {botRows.map(({ id, bot }) => (
                    <CommandItem
                      key={id}
                      value={id}
                      onSelect={() => chooseBot(bot)}
                      className="gap-3 px-3 py-0"
                    >
                      <BotAvatar
                        seed={bot.avatar.seed}
                        tone={bot.avatar.tone}
                        size="sm"
                        muted={bot.status === "paused"}
                      />
                      <span className="flex min-w-0 flex-1 items-baseline gap-2">
                        <span className="truncate font-medium">
                          <Highlighted text={bot.name} query={query} />
                        </span>
                        {bot.lastMessagePreview && (
                          <span className="min-w-0 truncate text-label text-fg-subtle group-data-[selected=true]:text-fg-muted">
                            {bot.lastMessagePreview}
                          </span>
                        )}
                      </span>
                      <SelectedReturnHint />
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {terminalRows.length > 0 && (
                <CommandGroup heading="Terminals">
                  {terminalRows.map((row) => (
                    <CommandItem
                      key={row.id}
                      value={row.id}
                      onSelect={() => chooseTerminal(row)}
                      className="gap-3 px-3 py-0"
                    >
                      <InitialTile name={row.tile} />
                      <span className="flex min-w-0 flex-1 items-baseline gap-2">
                        <span className="truncate font-medium">
                          <Highlighted text={row.title} query={query} />
                        </span>
                        <span className="min-w-0 truncate text-label text-fg-subtle group-data-[selected=true]:text-fg-muted">
                          {row.meta}
                        </span>
                      </span>
                      {row.status && <StatusDot status={row.status} variant="dot" />}
                      <SelectedReturnHint />
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {spaceRows.length > 0 && (
                <CommandGroup heading="Spaces">
                  {spaceRows.map((row) => (
                    <CommandItem
                      key={row.id}
                      value={row.id}
                      onSelect={() => chooseSpace(row)}
                      className="gap-3 px-3 py-0"
                    >
                      <InitialTile name={row.name} />
                      <span className="flex min-w-0 flex-1 items-baseline gap-2">
                        <span className="truncate font-medium">
                          <Highlighted text={row.name} query={query} />
                        </span>
                        <span className="min-w-0 truncate text-label text-fg-subtle group-data-[selected=true]:text-fg-muted">
                          {row.meta}
                        </span>
                      </span>
                      <SelectedReturnHint />
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {actionRows.length > 0 && (
                <CommandGroup heading="Commands">
                  {actionRows.map((row) => (
                    <PaletteActionItem
                      key={row.id}
                      action={row}
                      query={query}
                      onSelect={() => chooseAction(row)}
                    />
                  ))}
                </CommandGroup>
              )}
            </CommandList>
            <div className="flex h-9.5 items-center gap-4 border-t border-line-hair px-5 text-caption text-fg-subtle">
              <span>↑↓ Select</span>
              <span>↵ Open</span>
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
              <span>esc Close</span>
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
