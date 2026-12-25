import {
  agentCommandSource,
  agentCommandTrigger,
  chosenAgentCommand,
  nextRow,
} from "@sigo/commands/agent";
import type { ChatTerminal } from "@sigo/conversations/client";
import { useChatCommandMenu, type ChatCommandMenu } from "@sigo/conversations/headless";
import type { ChatCommand } from "@sigo/daemon-protocol";
import { File, Folder } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { OVERLAY_ITEM_BASE_CLASS } from "./lib/overlay-shell.ts";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";

// The lists that open above the message field while typing: files after `@` (decision 0090), and the agent's commands
// and skills after `/` or `$` (decision 0203). The field keeps the focus and points at the selected row with `aria-activedescendant`.

/**
 * A file or folder the `@` picker offers: `mention` is the text inserted after `@` (a folder's ends in `/`), `matches`
 * mark the typed part of `name`.
 */
export interface ChatFileMatch {
  mention: string;
  folder?: true | undefined;
  name: string;
  dir: string;
  matches?: readonly (readonly [number, number])[] | undefined;
}

/** Files matching what follows `@`, best first; an empty query or one ending in `/` lists that folder. */
export type SearchChatFiles = (
  query: string,
  signal: AbortSignal,
) => Promise<readonly ChatFileMatch[]>;

/** The word up to the caret when it asks for a file. */
const MENTION = /(?:^|\s)@([^\s@]*)$/;
const SEARCH_DELAY_MS = 120;

export type ComposerMenuItem =
  | { readonly kind: "file"; readonly file: ChatFileMatch }
  | { readonly kind: "command"; readonly command: ChatCommand };

export interface ComposerMenuGroup {
  readonly name: string | undefined;
  readonly items: readonly ComposerMenuItem[];
}

export interface ComposerMenu {
  readonly label: string;
  /** What was typed; another word starts the list from its top. */
  readonly word: string;
  readonly groups: readonly ComposerMenuGroup[];
  /** Stands in place of the list; the field then works as if there were no menu. */
  readonly status: ChatCommandMenu["status"];
  /** The row that Enter and Tab take; undefined when none is highlighted. */
  readonly chosen: ComposerMenuItem | undefined;
  /** Where the typed word starts in the draft. */
  readonly start: number;
  readonly move: (step: 1 | -1) => void;
  readonly close: () => void;
}

const textOf = (item: ComposerMenuItem) =>
  item.kind === "file" ? item.file.mention : item.command.name;

/** What the draft asks for at its caret; undefined while there is nothing to offer. */
export function useComposerMenu({
  chat,
  enabled,
  draft,
  caret,
  searchFiles,
  commandsOf,
}: {
  readonly chat: ChatTerminal;
  readonly enabled: boolean;
  readonly draft: string;
  readonly caret: number;
  readonly searchFiles: SearchChatFiles | undefined;
  /** The agent and the folder whose commands and skills these are. */
  readonly commandsOf: string;
}): ComposerMenu | undefined {
  const before = enabled ? draft.slice(0, caret) : "";
  const trigger = agentCommandTrigger(before);
  const mention = searchFiles && MENTION.exec(before)?.[1];
  const start = trigger?.start ?? (mention === undefined ? undefined : caret - mention.length - 1);
  // Where the word that Esc closed the list for starts, so it stays closed while the person types on.
  const [closed, setClosed] = useState<number>();
  const [choice, setChoice] = useState<{ word: string; name: string; row: number }>();
  if (start === undefined && closed !== undefined) setClosed(undefined);
  if (start === undefined && choice) setChoice(undefined);
  const open = start !== undefined && closed !== start;
  const files = useFiles(open ? mention : undefined, searchFiles);
  const commands = useChatCommandMenu(chat, commandsOf, open ? trigger : undefined);

  const word = before.slice(start);
  const groups: readonly ComposerMenuGroup[] = commands
    ? commands.groups.map(({ name, commands: rows }) => ({
        name,
        items: rows.map((command) => ({ kind: "command", command })),
      }))
    : [{ name: undefined, items: files.map((file) => ({ kind: "file", file })) }];
  const items = groups.flatMap((group) => group.items);
  const mine = choice?.word === word ? choice : undefined;
  // A newer list keeps the chosen row, wherever that stands now.
  const row =
    commands && trigger
      ? chosenAgentCommand(
          commands.groups.flatMap((group) => group.commands),
          trigger,
          mine,
        )
      : fileRow(items, mine);
  const chosen = items[row];
  // So does the first row, which nobody chose: Return takes what the person sees. Files are still being found.
  if (commands && chosen && (mine?.name !== textOf(chosen) || mine.row !== row))
    setChoice({ word, name: textOf(chosen), row });

  if (!open || (!chosen && !commands)) return undefined;
  return {
    label: commands?.label ?? (mention ? `Files matching ${mention}` : "Files"),
    word,
    groups,
    status: commands?.status,
    chosen,
    start,
    move(step) {
      const at = nextRow(row, step, items.length);
      const next = items[at];
      if (next) setChoice({ word, name: textOf(next), row: at });
    },
    close: () => setClosed(start),
  };
}

/** The row that the person moved to, the one in its place when it is gone, or the first. */
function fileRow(
  items: readonly ComposerMenuItem[],
  kept: { readonly name: string; readonly row: number } | undefined,
): number {
  if (!kept) return 0;
  const same = items.findIndex((item) => textOf(item) === kept.name);
  return same < 0 ? Math.min(kept.row, items.length - 1) : same;
}

function useFiles(
  query: string | undefined,
  searchFiles: SearchChatFiles | undefined,
): readonly ChatFileMatch[] {
  const [found, setFound] = useState<{ query: string; files: readonly ChatFileMatch[] }>();
  const search = useEffectEvent((text: string, signal: AbortSignal) => searchFiles?.(text, signal));
  useEffect(() => {
    if (query === undefined) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      search(query, controller.signal)?.then(
        (files) => {
          if (!controller.signal.aborted) setFound({ query, files });
        },
        // A search that fails offers nothing; typing goes on.
        () => undefined,
      );
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);
  if (query === undefined || !found) return [];
  // Earlier results stay while a longer query is on its way, so the list does not blink per key; what a folder holds
  // shows only for that folder.
  const longer = found.query !== "" && !found.query.endsWith("/") && query.startsWith(found.query);
  return query === found.query || longer ? found.files : [];
}

const SHELL_CLASS =
  "absolute bottom-full left-0 z-10 mb-1.5 box-border max-w-full rounded-card border border-line-overlay bg-surface-popover p-1 text-fg-on-popover shadow-overlay";

/** The id of a row, for the field that points at it. Each has its own, or a screen reader would miss the moves. */
export const composerRowId = (listId: string, item: ComposerMenuItem) =>
  `${listId}-${encodeURIComponent(textOf(item))}`;

export function ComposerPicker({
  id,
  menu: { label, word, groups, status, chosen },
  onPick,
  onRetry,
}: {
  readonly id: string;
  readonly menu: ComposerMenu;
  readonly onPick: (item: ComposerMenuItem) => void;
  /** `Try again` was pressed, and goes away. */
  readonly onRetry: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const chosenId = chosen && composerRowId(id, chosen);
  const first = groups[0]?.items[0];
  const atTop = chosen === undefined || chosen === first;
  // Keyboard moves and a newer list keep the chosen row in sight, the first one with the name of its group.
  useLayoutEffect(() => {
    if (atTop) list.current?.scrollTo?.({ top: 0 });
    else if (chosenId) document.getElementById(chosenId)?.scrollIntoView({ block: "nearest" });
  }, [word, chosenId, atTop]);
  if (status) return <StatusLine status={status} onRetry={onRetry} />;
  return (
    <div
      ref={list}
      role="listbox"
      id={id}
      aria-label={label}
      {...thinScrollPointer}
      className={cn(
        SHELL_CLASS,
        "thin-scroll max-h-70 overflow-y-auto",
        first?.kind === "file" ? "w-105" : "w-full",
      )}
    >
      {groups.map(({ name, items }, at) => (
        <div
          key={name ?? ""}
          role="group"
          aria-label={name ?? "Matches"}
          className={cn(at > 0 && "mt-1")}
        >
          {name && (
            <div
              aria-hidden="true"
              className="px-2 pt-1.5 pb-1 text-label font-medium text-fg-subtle"
            >
              {name}
            </div>
          )}
          {items.map((item) => {
            const selected = item === chosen;
            return (
              <div
                key={textOf(item)}
                id={composerRowId(id, item)}
                role="option"
                tabIndex={-1}
                aria-selected={selected}
                // The row cuts a long text, so a pointer shows it whole.
                title={item.kind === "command" ? item.command.description : undefined}
                // On mouse down the field keeps the focus, so typing goes on after the choice.
                onMouseDown={(event) => {
                  event.preventDefault();
                  onPick(item);
                }}
                className={cn(OVERLAY_ITEM_BASE_CLASS, selected && "bg-fill-strong")}
              >
                {item.kind === "file" ? (
                  <FileRow file={item.file} />
                ) : (
                  <CommandRow command={item.command} selected={selected} />
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** Loading, nothing matches, or it did not load: one line of words. */
function StatusLine({
  status: { text, busy, retry },
  onRetry,
}: {
  readonly status: NonNullable<ChatCommandMenu["status"]>;
  readonly onRetry: () => void;
}) {
  return (
    <div
      data-slot="chat-composer-menu-status"
      className={cn(
        SHELL_CLASS,
        "flex min-h-9 w-full items-center gap-2 px-3 py-2.25 text-body leading-4.5 text-fg-muted",
      )}
    >
      <span role="status" className={cn("min-w-0 wrap-anywhere", busy && "chat-light")}>
        {text}
      </span>
      {retry && (
        <button
          type="button"
          onClick={() => {
            retry();
            onRetry();
          }}
          className="h-6 flex-none cursor-pointer rounded-capsule border-0 bg-fill-regular px-2.5 text-label text-fg hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        >
          Try again
        </button>
      )}
    </div>
  );
}

function FileRow({ file: { name, dir, folder, matches } }: { readonly file: ChatFileMatch }) {
  const Icon = folder ? Folder : File;
  return (
    <>
      <Icon aria-hidden="true" strokeWidth={1.5} />
      <span className="max-w-3/5 flex-none truncate text-fg-muted">
        <MatchedName name={name} matches={matches} />
      </span>
      <span className="min-w-0 truncate text-label text-fg-subtle">{dir}</span>
    </>
  );
}

/** Read out as it stands: the name and what it takes, where it comes from, then what it does. */
function CommandRow({
  command,
  selected,
}: {
  readonly command: ChatCommand;
  readonly selected: boolean;
}) {
  const { name, hint, description } = command;
  const source = agentCommandSource(command);
  const quiet = selected ? "text-fg-muted" : "text-fg-subtle";
  return (
    <>
      <span className="max-w-3/5 min-w-49 flex-none truncate font-mono text-body-sm">
        {name}
        {hint && <span className={quiet}>{` ${hint}`}</span>}
      </span>{" "}
      {source && <span className={cn("w-14 flex-none text-label", quiet)}>{source}</span>}{" "}
      <span className={cn("min-w-0 flex-1 truncate text-label", quiet)}>{description}</span>
    </>
  );
}

function MatchedName({ name, matches }: Pick<ChatFileMatch, "name" | "matches">) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const [from, to] of matches ?? []) {
    if (from < at || to > name.length) continue;
    if (from > at) parts.push(name.slice(at, from));
    parts.push(
      <span key={from} className="font-medium text-fg">
        {name.slice(from, to)}
      </span>,
    );
    at = to;
  }
  parts.push(name.slice(at));
  return <>{parts}</>;
}
