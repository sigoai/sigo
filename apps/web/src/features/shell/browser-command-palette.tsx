import type { BotSummary } from "@sigo/bots/contract";
import {
  authorizeOwners,
  itemRefKey,
  itemsInScope,
  mergePaletteItems,
  rankPaletteItems,
  scopeKey,
  scopeLabel,
  type ItemRefOf,
  type PaletteItem,
  type PaletteResult,
  type Scope,
} from "@sigo/commands";
import { useStore } from "@sigo/state/react";
import { useNavigate } from "@tanstack/react-router";
import { createContext, use, useEffect, useState, type KeyboardEvent } from "react";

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
import { useNow } from "../../ui/lib/clock.tsx";
import { useAccessTokensAvailable } from "../access-tokens/use-access-tokens.ts";
import { botLink } from "../bots/bot-links.ts";
import { useBotsSidebarHidden } from "../bots/bots-api.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { useDocumentSearchSource } from "../documents/index.ts";
import { useExplainerAccess } from "../explainers/explainer-availability.ts";
import { useExplainerSearch } from "../explainers/explainer-discovery.tsx";
import { explainerMatchLink } from "../explainers/explainer-links.ts";
import { usePaletteAccount } from "../preferences/palette-account.ts";
import { usePaletteMemory } from "../preferences/palette-memory-storage.ts";
import {
  settingsLink,
  settingsPaletteItems,
  settingsSectionSchema,
  settingsSections,
} from "../settings/settings-links.ts";
import {
  useTaskLabelPaletteSource,
  useTaskPaletteSource,
  useTaskSearchSource,
} from "../tasks/index.ts";
import { activeTaskParentCommands, isTaskParentCommand } from "../tasks/task-move-commands.ts";
import { isAppleTaskKeyboard, isTaskComposingKey } from "../tasks/task-undo-stack.ts";
import { useWorkspacePaletteItems } from "../workspaces/workspace-palette-items.ts";
import { useCachedWorkspaceMembershipList } from "../workspaces/workspaces-api.ts";
import {
  documentLink,
  projectLink,
  taskLink,
  workspaceLabelTasksLink,
  workspacesLink,
} from "../workspaces/workspaces-links.ts";
import {
  botPaletteItems,
  BrowserPaletteResultRow,
  buildCommandItems,
  searchCommandsEntry,
} from "./browser-palette-row.tsx";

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
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialScope?: Scope | undefined;
  readonly bots?: readonly BotSummary[] | undefined;
  readonly onNewBot?: (() => void) | undefined;
}

/**
 * Group A Browser Command Palette (ADR-0065 / ADR-0087 §6):
 * Searches Workspaces, Tasks, Task Labels, Projects, Documents, Explainers, Bots, Settings,
 * and active Group A Commands. Never mounted in embedded Desktop Web surfaces (`host: "desktop"`).
 */
export function BrowserCommandPalette({
  open,
  onOpenChange,
  initialScope,
  bots = EMPTY_BOTS,
  onNewBot,
}: BrowserCommandPaletteProps) {
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || isTaskComposingKey(event) || event.altKey) return;
      const wantsPalette = isAppleTaskKeyboard
        ? event.metaKey && !event.ctrlKey && !event.shiftKey
        : event.ctrlKey && !event.metaKey;
      if (!wantsPalette || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      onOpenChange(!open);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  if (!open) return null;
  return (
    <BrowserCommandPaletteBody
      onOpenChange={onOpenChange}
      initialScope={initialScope}
      bots={bots}
      onNewBot={onNewBot}
    />
  );
}

function BrowserCommandPaletteBody({
  onOpenChange,
  initialScope,
  bots,
  onNewBot,
}: {
  readonly onOpenChange: (open: boolean) => void;
  readonly initialScope?: Scope | undefined;
  readonly bots: readonly BotSummary[];
  readonly onNewBot?: (() => void) | undefined;
}) {
  const open = true;
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope | undefined>(initialScope);
  const [selectedId, setSelectedId] = useState("");
  const navigate = useNavigate();
  const paletteAccount = usePaletteAccount();
  const accountId = paletteAccount?.accountId;
  const memory = usePaletteMemory(paletteAccount);
  const now = useNow(true);
  const desktopHost = useDesktopHost();
  const tokens = useAccessTokensAvailable();
  const memberships = useCachedWorkspaceMembershipList();
  const taskParentCommands = useStore(activeTaskParentCommands, (state) => state.commands);
  const { hidden: botsHidden, show: showBots } = useBotsSidebarHidden();

  const tasks = useTaskPaletteSource(open);
  const workspaceItems = useWorkspacePaletteItems();
  const labelSearch = useTaskLabelPaletteSource({ open, query, scope, accountId });
  const taskSearch = useTaskSearchSource({ open, query, scope, accountId, memory });
  const documentSearch = useDocumentSearchSource({ open, query, scope, accountId, memory });
  const explainerAccess = useExplainerAccess();
  const explainerAccount = explainerAccess.enabled ? explainerAccess.accountId : undefined;
  const explainerScope = !scope || (scope.kind === "items" && scope.itemKind === "explainer");
  const explainerSearch = useExplainerSearch(explainerAccess, open && explainerScope ? query : "");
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

  const commandItems = buildCommandItems({
    taskParentCommands,
    onNewBot,
    onShowBots: botsHidden ? showBots : undefined,
  });
  const allItems = open
    ? mergePaletteItems(
        [
          ...(scope === undefined ? [searchCommandsEntry()] : []),
          ...commandItems,
          ...botPaletteItems(bots),
          ...tasks.items,
          ...labelSearch.items,
          ...baseWorkspaceItems,
          ...documentSearch.items,
          ...explainers,
          ...(desktopHost ? [] : settingsPaletteItems(settingsSections({ local: false, tokens }))),
        ],
        taskSearch.items,
      )
    : [];

  const vouchedWorkspaceIds = [
    ...new Set([
      ...taskSearch.workspaceIds,
      ...labelSearch.workspaceIds,
      ...documentSearch.workspaceIds,
    ]),
  ];
  const isOwnerAuthorized = authorizeOwners({
    environmentIds: [...new Set(bots.map((bot) => bot.environmentId))],
    workspaceIds: [
      ...new Set([
        ...(memberships ?? []),
        ...(tasks.workspaceId ? [tasks.workspaceId] : []),
        ...vouchedWorkspaceIds,
      ]),
    ],
    ...(explainerAccount && { explainerAccountId: explainerAccount }),
  });

  const scopedItems = scope ? itemsInScope(allItems, scope) : allItems;
  const results = open
    ? rankPaletteItems(scopedItems, {
        query,
        now,
        isOwnerAuthorized,
        ...(scope && { scope: scopeKey(scope) }),
        ...(tasks.workspaceId && { boostWorkspaceId: tasks.workspaceId }),
        ...(memory && { memory }),
      })
    : [];

  const botsById = new Map(bots.map((bot) => [bot.id, bot]));

  function explainerLinkFor(ref: ItemRefOf<"explainer">) {
    const hit = explainerSearch.hits.find((item) => item.id === ref.explainerId);
    return hit ? explainerMatchLink(hit, explainerAccess) : undefined;
  }

  function handleSelect(result: PaletteResult) {
    const { ref } = result.item;
    if (ref.kind === "command") {
      if (ref.commandId === "search-commands") {
        setScope(COMMANDS_SCOPE);
        setQuery("");
        return;
      }
      if (ref.commandId === "new-bot") {
        onOpenChange(false);
        onNewBot?.();
        return;
      }
      if (ref.commandId === "show-bots") {
        onOpenChange(false);
        showBots();
        return;
      }
      if (isTaskParentCommand(ref.commandId)) {
        const run = taskParentCommands?.[ref.commandId];
        onOpenChange(false);
        run?.();
        return;
      }
      return;
    }

    onOpenChange(false);
    switch (ref.kind) {
      case "workspace":
        void navigate(workspacesLink(ref.workspaceId));
        return;
      case "project":
        void navigate(projectLink(ref.workspaceId, ref.projectId));
        return;
      case "document":
        void navigate(documentLink(ref.workspaceId, ref.documentId));
        return;
      case "task": {
        const key = tasks.routeKey(ref.taskId) ?? taskSearch.routeKey(ref.taskId) ?? ref.taskId;
        void navigate(taskLink(ref.workspaceId, key));
        return;
      }
      case "label":
        void navigate(workspaceLabelTasksLink(ref.workspaceId, ref.labelId));
        return;
      case "explainer": {
        const link = explainerLinkFor(ref);
        if (link) void navigate(link);
        return;
      }
      case "bot":
        void navigate(botLink(ref.environmentId, ref.botId));
        return;
      case "settings-page": {
        const parsed = settingsSectionSchema.safeParse(ref.pageId);
        if (parsed.success) void navigate(settingsLink(parsed.data));
        return;
      }
      default:
        return;
    }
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
    : "Search Workspaces, Tasks, Explainers, or Commands…";

  const selectedResult = results.find((item) => item.id === selectedId) ?? results[0];
  const primaryActionLabel =
    selectedResult?.item.ref.kind === "label" ? "Open filtered All tasks" : "Open";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        anchor="top"
        size="palette"
        showCloseButton={false}
        data-command-palette=""
        className="gap-0 overflow-hidden p-0 sm:top-32"
        onEscapeKeyDown={(event) => {
          if (isTaskComposingKey(event) || query.length > 0 || scope !== undefined) {
            event.preventDefault();
          }
        }}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>Command palette</DialogTitle>
          <DialogDescription>Search Workspaces, Tasks, Explainers, and Commands.</DialogDescription>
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
            {results.length > 0 && (
              <CommandGroup
                heading={scope ? scopeLabel(scope) : query.trim() ? "Results" : undefined}
              >
                {results.map((result) => (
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
            )}
          </CommandList>
          <div
            data-slot="palette-footer"
            className="flex h-9.5 items-center gap-4 border-t border-line-hair px-5 text-caption text-fg-subtle"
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
