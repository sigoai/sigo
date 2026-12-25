import type { ChatCommandList } from "@sigo/conversations/client";
import type { ChatCommand } from "@sigo/daemon-protocol";
import { File, Folder } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import type * as React from "react";

import { OVERLAY_ITEM_BASE_CLASS } from "./lib/overlay-shell.ts";
import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";

// The lists that open above the message field while typing: files after `@` (decision 0090), and the agent's commands
// after `/` or `$`. The field keeps the focus and points at the selected row with `aria-activedescendant`.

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

/** The word up to the caret when it starts with a mark. */
const MARKED = /(?:^|\s)(@[^\s@]*|[/$]\S*)$/;
const SEARCH_DELAY_MS = 120;

export type ComposerMenuItem =
  | { readonly kind: "file"; readonly file: ChatFileMatch }
  | { readonly kind: "command"; readonly command: ChatCommand };

export interface ComposerMenu {
  readonly label: string;
  readonly items: readonly ComposerMenuItem[];
  readonly selected: number;
  /** Where the typed word starts in the draft. */
  readonly start: number;
  readonly move: (step: number) => void;
  readonly close: () => void;
}

/** What the draft asks for at its caret; undefined while there is nothing to offer. */
export function useComposerMenu({
  enabled,
  draft,
  caret,
  searchFiles,
  readCommands,
}: {
  readonly enabled: boolean;
  readonly draft: string;
  readonly caret: number;
  readonly searchFiles: SearchChatFiles | undefined;
  readonly readCommands: () => Promise<ChatCommandList>;
}): ComposerMenu | undefined {
  const word = enabled ? MARKED.exec(draft.slice(0, caret))?.[1] : undefined;
  const start = word === undefined ? -1 : caret - word.length;
  // Where the word that Esc closed the list for starts, so it stays closed while the person types on.
  const [closed, setClosed] = useState<number>();
  if (closed !== undefined && word === undefined) setClosed(undefined);
  const [choice, setChoice] = useState<{ word: string; row: number }>();
  const mark = word === undefined || closed === start ? undefined : word.charAt(0);
  const typed = word?.slice(1) ?? "";
  const query = mark === "@" && searchFiles ? typed : undefined;
  const files = useFiles(query, searchFiles);
  // A `/` means a command only at the very start, as in the agents' own fields.
  const commands = useCommands(mark === "$" || (mark === "/" && start === 0), readCommands);

  const items: readonly ComposerMenuItem[] =
    query === undefined
      ? matching(commands, mark, typed).map((command) => ({ kind: "command", command }))
      : files.map((file) => ({ kind: "file", file }));
  if (word === undefined || items.length === 0) return undefined;
  const row = choice?.word === word ? choice.row : 0;
  const name = mark === "@" ? "Files" : mark === "$" ? "Skills" : "Commands";
  return {
    label: typed ? `${name} matching ${typed}` : name,
    items,
    selected: row,
    start,
    move: (step) => setChoice({ word, row: (row + step + items.length) % items.length }),
    close: () => setClosed(start),
  };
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

/** Read each time the list opens, so a new command or skill shows up. */
function useCommands(
  open: boolean,
  readCommands: () => Promise<ChatCommandList>,
): readonly ChatCommand[] {
  const [commands, setCommands] = useState<readonly ChatCommand[]>([]);
  const read = useEffectEvent(readCommands);
  useEffect(() => {
    if (!open) return;
    let live = true;
    // Without a list there is no menu; typing goes on.
    void read().then((list) => {
      if (live && list.status === "listed") setCommands(list.commands);
    });
    return () => {
      live = false;
    };
  }, [open]);
  return open ? commands : [];
}

/** Commands with this mark whose name has what was typed, those that start with it first. */
function matching(commands: readonly ChatCommand[], mark: string | undefined, typed: string) {
  const text = typed.toLowerCase();
  const at = ({ name }: ChatCommand) => name.slice(1).toLowerCase().indexOf(text);
  const marked = commands.filter((command) => command.name.startsWith(mark ?? " "));
  return [
    ...marked.filter((command) => at(command) === 0),
    ...marked.filter((command) => at(command) > 0),
  ];
}

export function ComposerPicker({
  id,
  menu: { label, items, selected },
  onPick,
}: {
  readonly id: string;
  readonly menu: ComposerMenu;
  readonly onPick: (item: ComposerMenuItem) => void;
}) {
  const files = items[0]?.kind === "file";
  // Keyboard moves keep the selected row in sight.
  useLayoutEffect(() => {
    document.getElementById(`${id}-${selected}`)?.scrollIntoView({ block: "nearest" });
  }, [id, selected]);
  return (
    <div
      role="listbox"
      id={id}
      aria-label={label}
      {...thinScrollPointer}
      className={cn(
        "thin-scroll absolute bottom-full left-0 z-10 mb-1.5 box-border grid max-h-70 max-w-full auto-rows-min overflow-y-auto rounded-card border border-line-overlay bg-surface-popover p-1 shadow-overlay",
        // Names stand in one column, and what they do starts at the same place in every row.
        files ? "w-105 grid-cols-1" : "w-full grid-cols-[fit-content(45%)_minmax(0,1fr)]",
      )}
    >
      {items.map((item, index) => (
        <div
          key={item.kind === "file" ? item.file.mention : item.command.name}
          id={`${id}-${index}`}
          role="option"
          tabIndex={-1}
          aria-selected={index === selected}
          // On mouse down the field keeps the focus, so typing goes on after the choice.
          onMouseDown={(event) => {
            event.preventDefault();
            onPick(item);
          }}
          className={cn(
            OVERLAY_ITEM_BASE_CLASS,
            "py-1.25",
            files ? "flex" : "col-span-2 grid grid-cols-subgrid items-start",
            index === selected && "bg-fill-strong",
          )}
        >
          {item.kind === "file" ? (
            <FileRow file={item.file} />
          ) : (
            <CommandRow command={item.command} selected={index === selected} />
          )}
        </div>
      ))}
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

function CommandRow({
  command: { name, hint, description },
  selected,
}: {
  readonly command: ChatCommand;
  readonly selected: boolean;
}) {
  return (
    <>
      <span className="font-mono text-body-sm wrap-anywhere">
        {name}
        {hint && <span className="text-fg-subtle">{` ${hint}`}</span>}
      </span>
      <span className={cn("text-body-sm", selected ? "text-fg-muted" : "text-fg-subtle")}>
        {description}
      </span>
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
