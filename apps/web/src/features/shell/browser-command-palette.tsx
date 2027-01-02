import type { BotSummary } from "@sigo/bots/contract";
import {
  authorizeOwners,
  itemRefKey,
  mergePaletteItems,
  scopeKey,
  scopeLabel,
  type ItemRef,
  type ItemRefOf,
  type PaletteItem,
  type PaletteResult,
  type Scope,
} from "@sigo/commands";
import { isShortcutId } from "@sigo/keymap";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { useStore } from "@sigo/state/react";
import { useNavigate } from "@tanstack/react-router";
import { createContext, use, useRef, useState, type KeyboardEvent } from "react";

import {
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
import { KeyboardReturn } from "../../ui/keyboard-return.tsx";
import { useNow } from "../../ui/lib/clock.tsx";
import { useAccountSignIn } from "../account/account-transport.ts";
import { useBotsSidebarHidden } from "../bots/bots-api.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { useDocumentSearchSource } from "../documents/index.ts";
import { useExplainerAccess } from "../explainers/explainer-availability.ts";
import { useExplainerSearch } from "../explainers/explainer-discovery.tsx";
import { explainerLink, explainerMatchLink } from "../explainers/explainer-links.ts";
import { executeShortcut } from "../keyboard/shortcut-registry.ts";
import { useShortcut } from "../keyboard/shortcuts.ts";
import { usePaletteAccount } from "../preferences/palette-account.ts";
import {
  recordPaletteChoice,
  recordPaletteVisit,
  usePaletteMemory,
} from "../preferences/palette-memory-storage.ts";
import { settingsPaletteItems, settingsSections } from "../settings/settings-links.ts";
import {
  useTaskLabelPaletteSource,
  useTaskPaletteSource,
  useTaskSearchSource,
} from "../tasks/index.ts";
import { activeTaskParentCommands, isTaskParentCommand } from "../tasks/task-move-commands.ts";
import { isTaskComposingKey } from "../tasks/task-undo-stack.ts";
import { useWorkspacePaletteItems } from "../workspaces/workspace-palette-items.ts";
import { useCachedWorkspaceList } from "../workspaces/workspaces-api.ts";
import {
  botPaletteItems,
  BrowserPaletteResultRow,
  buildCommandItems,
  searchCommandsEntry,
} from "./browser-palette-row.tsx";
import { paletteGroups } from "./palette-groups.ts";
import { paletteLink } from "./palette-links.ts";
import { usePalettePlaces } from "./palette-places.ts";
import { useShortcutPaletteItems } from "./palette-shortcut-commands.ts";

const COMMANDS_SCOPE: Scope = { kind: "items", itemKind: "command" };
const EMPTY_BOTS: readonly BotSummary[] = [];

export interface BrowserPaletteController {
  open(this: void, initialScope?: Scope): void;
}

export const BrowserPaletteContext = createContext<BrowserPaletteController | null>(null);

export function useBrowserPalette(): BrowserPaletteController | null {
  return use(BrowserPaletteContext);
}

interface BrowserCommandPaletteProps {
  readonly service: URL;
  readonly computers: AccountEnvironments["environments"] | undefined;
  /** The open computer and those that trust this browser. */
  readonly readable: readonly string[];
  /** What shows now, which is not worth going to. */
  readonly current: readonly ItemRef[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialScope?: Scope | undefined;
  /** What had the keyboard when the palette opened. It gets it back, and Commands act on it. */
  readonly returnFocus: HTMLElement | null;
  readonly bots?: readonly BotSummary[] | undefined;
  readonly onNewBot?: (() => void) | undefined;
}

/**
 * Browser Command Palette (ADR-0065 / ADR-0087 §6):
 * Searches computers, Spaces, terminals, Workspaces, Tasks, Task Labels, Projects, Documents,
 * Explainers, Bots, Settings, and the Commands that run on this page. Never mounted in embedded Desktop Web surfaces (`host: "desktop"`).
 */
export function BrowserCommandPalette({
  open,
  onOpenChange,
  onOpen,
  ...props
}: BrowserCommandPaletteProps & { readonly onOpen: BrowserPaletteController["open"] }) {
  // Both keep working while the palette is open: the same key closes it, the other one narrows it.
  useShortcut("command-palette", () => (open ? onOpenChange(false) : onOpen()));
  useShortcut("search-commands", () => onOpen(COMMANDS_SCOPE));
  if (!open) return null;
  return (
    <BrowserCommandPaletteBody
      key={props.initialScope && scopeKey(props.initialScope)}
      onOpenChange={onOpenChange}
      {...props}
    />
  );
}

function BrowserCommandPaletteBody({
  service,
  computers,
  readable,
  current,
  onOpenChange,
  initialScope,
  returnFocus,
  bots = EMPTY_BOTS,
  onNewBot,
}: Omit<BrowserCommandPaletteProps, "open">) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope | undefined>(initialScope);
  const [selectedId, setSelectedId] = useState("");
  const afterClose = useRef<() => void>(undefined);
  const navigate = useNavigate();
  const paletteAccount = usePaletteAccount();
  const accountId = paletteAccount?.accountId;
  const memory = usePaletteMemory(paletteAccount);
  const now = useNow(true);
  const desktopHost = useDesktopHost();
  const signedIn = useAccountSignIn().kind !== "signed_out";
  const workspaces = useCachedWorkspaceList();
  const memberships = workspaces?.map(({ id }) => id);
  const addressOf = (id: string | undefined) => workspaces?.find((item) => item.id === id)?.address;
  const taskParentCommands = useStore(activeTaskParentCommands, (state) => state.commands);
  const { hidden: botsHidden, show: showBots } = useBotsSidebarHidden();

  const tasks = useTaskPaletteSource(true);
  const workspaceItems = useWorkspacePaletteItems();
  const labelSearch = useTaskLabelPaletteSource({ open: true, query, scope, accountId });
  const taskSearch = useTaskSearchSource({ open: true, query, scope, accountId, memory });
  const documentSearch = useDocumentSearchSource({ open: true, query, scope, accountId, memory });
  const explainerAccess = useExplainerAccess();
  const explainerAccount = explainerAccess.enabled ? explainerAccess.accountId : undefined;
  const explainerScope = !scope || (scope.kind === "items" && scope.itemKind === "explainer");
  const explainerSearch = useExplainerSearch(explainerAccess, explainerScope ? query : "");
  const explainers: PaletteItem[] = explainerAccount
    ? explainerSearch.hits.map((hit, position) => ({
        ref: { kind: "explainer", accountId: explainerAccount, explainerId: hit.id },
        title: hit.title,
        ...(hit.matchedIn === "body" && {
          subtitleTerms: [hit.before + hit.match + hit.after],
        }),
        searchTerms: [],
        fallbackMatch: { tier: "fuzzy", score: 1 / (position + 1) },
        primaryCommand: "open-explainer",
        enterable: false,
      }))
    : [];

  const baseWorkspaceItems =
    documentSearch.matchedKeys.size > 0
      ? workspaceItems.filter((item) => !documentSearch.matchedKeys.has(itemRefKey(item.ref)))
      : workspaceItems;

  const places = usePalettePlaces(service, computers, readable);
  const shortcutItems = useShortcutPaletteItems(returnFocus);
  const commandItems = buildCommandItems({
    taskParentCommands,
    onNewBot,
    onShowBots: botsHidden ? showBots : undefined,
  });
  const allItems = mergePaletteItems(
    [
      ...(scope === undefined ? [searchCommandsEntry()] : []),
      ...places,
      ...shortcutItems,
      ...commandItems,
      ...(explainerAccount
        ? [
            {
              ref: { kind: "command" as const, commandId: "open-explainers" },
              title: "Explainers",
              searchTerms: ["Explainers"],
              primaryCommand: "open-explainers",
              enterable: false,
            },
          ]
        : []),
      ...botPaletteItems(bots),
      ...tasks.items,
      ...labelSearch.items,
      ...baseWorkspaceItems,
      ...documentSearch.items,
      ...explainers,
      ...(desktopHost ? [] : settingsPaletteItems(settingsSections({ local: false, signedIn }))),
    ],
    taskSearch.items,
  );

  const vouchedWorkspaceIds = [
    ...new Set([
      ...taskSearch.workspaceIds,
      ...labelSearch.workspaceIds,
      ...documentSearch.workspaceIds,
    ]),
  ];
  const isOwnerAuthorized = authorizeOwners({
    environmentIds: [...new Set([...readable, ...bots.map((bot) => bot.environmentId)])],
    workspaceIds: [
      ...new Set([
        ...(memberships ?? []),
        ...(tasks.workspaceId ? [tasks.workspaceId] : []),
        ...vouchedWorkspaceIds,
      ]),
    ],
    ...(explainerAccount && { explainerAccountId: explainerAccount }),
  });

  const groups = paletteGroups({
    items: allItems,
    query,
    scope,
    memory,
    now,
    isOwnerAuthorized,
    current: current.map(itemRefKey),
    ...(tasks.workspaceId && { boostWorkspaceId: tasks.workspaceId }),
  });
  const results = groups.flatMap((group) => group.results);

  const botsById = new Map(bots.map((bot) => [bot.id, bot]));

  function explainerLinkFor(ref: ItemRefOf<"explainer">) {
    const hit = explainerSearch.hits.find((item) => item.id === ref.explainerId);
    return hit ? explainerMatchLink(hit, explainerAccess, addressOf(hit.workspaceId)) : undefined;
  }

  /** Closes the palette, and goes on where the keyboard was. */
  function closeAnd(run: () => void) {
    afterClose.current = run;
    onOpenChange(false);
  }

  function commandRun(commandId: string): (() => void) | undefined {
    if (commandId === "open-explainers") return () => void navigate(explainerLink());
    if (commandId === "new-bot") return onNewBot;
    if (commandId === "show-bots") return showBots;
    if (isTaskParentCommand(commandId)) return taskParentCommands?.[commandId];
    if (isShortcutId(commandId)) return () => void executeShortcut(commandId);
    return undefined;
  }

  function handleSelect({ item: { ref } }: PaletteResult) {
    if (ref.kind === "command" && ref.commandId === "search-commands") {
      setScope(COMMANDS_SCOPE);
      setQuery("");
      return;
    }
    if (paletteAccount) {
      recordPaletteVisit(paletteAccount, ref);
      recordPaletteChoice(paletteAccount, {
        query,
        scope: scope ? scopeKey(scope) : "root",
        ref,
      });
    }
    closeAnd(() => {
      if (ref.kind === "command") {
        commandRun(ref.commandId)?.();
        return;
      }
      const link =
        ref.kind === "explainer"
          ? explainerLinkFor(ref)
          : paletteLink(
              ref,
              (id) => tasks.routeKey(id) ?? taskSearch.routeKey(id),
              "workspaceId" in ref ? addressOf(ref.workspaceId) : undefined,
            );
      if (link) void navigate(link);
    });
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Enter" && isTaskComposingKey(event.nativeEvent)) {
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      if (isTaskComposingKey(event.nativeEvent)) {
        event.preventDefault();
        return;
      }
      if (query.length > 0) {
        event.preventDefault();
        setQuery("");
        return;
      }
      if (scope !== undefined) {
        event.preventDefault();
        setScope(undefined);
        return;
      }
    }
  }

  const placeholder = scope
    ? scope.kind === "items" && scope.itemKind === "command"
      ? "Search Commands"
      : `Search ${scopeLabel(scope)}`
    : "Search terminals, computers, Workspaces, or Commands…";

  const selectedResult = results.find((item) => item.id === selectedId) ?? results[0];
  const primaryActionLabel =
    selectedResult?.item.ref.kind === "label" ? "Open filtered All tasks" : "Open";

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        anchor="top"
        size="palette"
        showCloseButton={false}
        data-command-palette=""
        className="gap-0 overflow-hidden p-0 sm:top-32"
        // `KeyboardReturn` has done it by then.
        onCloseAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (isTaskComposingKey(event) || query.length > 0 || scope !== undefined) {
            event.preventDefault();
          }
        }}
      >
        <KeyboardReturn
          to={() => {
            if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
            afterClose.current?.();
          }}
        />
        <DialogHeader className="sr-only">
          <DialogTitle>Command palette</DialogTitle>
          <DialogDescription>
            Search terminals, computers, Workspaces, and Commands.
          </DialogDescription>
        </DialogHeader>
        <Command
          shouldFilter={false}
          value={selectedId}
          onValueChange={setSelectedId}
          label="Command palette"
          onKeyDownCapture={handleKeyDown}
        >
          <CommandInput
            value={query}
            onValueChange={setQuery}
            aria-label={placeholder}
            placeholder={placeholder}
          />
          <CommandList>
            <CommandEmpty>No results found</CommandEmpty>
            {groups.map((group) => (
              <CommandGroup key={group.label ?? ""} heading={group.label}>
                {group.results.map((result) => (
                  <BrowserPaletteResultRow
                    key={result.id}
                    result={result}
                    showKind={scope?.kind !== "items"}
                    bot={
                      result.item.ref.kind === "bot"
                        ? botsById.get(result.item.ref.botId)
                        : undefined
                    }
                    onSelect={() => handleSelect(result)}
                  />
                ))}
              </CommandGroup>
            ))}
          </CommandList>
          <div
            data-slot="palette-footer"
            className="flex h-9.5 items-center gap-4 border-t border-line-hair px-5 text-label text-fg-subtle"
          >
            <span>↑↓ Select</span>
            {selectedResult && (
              <span>
                ↵ <span>{primaryActionLabel}</span>
              </span>
            )}
            <span>Esc {query.length > 0 ? "Clear" : scope ? "Back" : "Close"}</span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
