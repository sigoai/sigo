import { File, Folder, SquareTerminal } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";

// The lists that open above the Chat composer while typing: `@` files (decision 0090) and `/` commands. The draft
// keeps focus; it points at the selected row through `aria-activedescendant`.

/**
 * A file or folder the `@` picker offers: `mention` is the text inserted after `@` (a folder's ends in `/`), `matches`
 * mark the typed part of `name`.
 */
interface ChatFileMatch {
  mention: string;
  folder?: true | undefined;
  name: string;
  dir: string;
  matches?: readonly (readonly [number, number])[] | undefined;
}

/** Files matching what follows `@`, best first; an empty query or one ending in `/` lists that folder. */
type SearchChatFiles = (query: string, signal: AbortSignal) => Promise<readonly ChatFileMatch[]>;

/**
 * A slash command the agent takes; `terminal` ones open a dialog in the terminal, so Chat switches to it. `hint` says
 * what to type after it.
 */
interface ChatCommand {
  name: string;
  description: string;
  terminal?: true | undefined;
  hint?: string | undefined;
}

/** The agent's slash commands, built-ins first. */
type ListChatCommands = () => Promise<readonly ChatCommand[]>;

/**
 * The `/` menu's commands: shown while the draft is one `/word` up to the caret, as Claude Code reads a command only at
 * the start. The list is fetched each time the menu opens, so new commands and skills show up; names starting with
 * what was typed come first.
 */
function useCommandMenu(list: ListChatCommands | undefined, draft: string, caret: number) {
  const [commands, setCommands] = useState<readonly ChatCommand[]>([]);
  // Esc closes the menu until the draft stops being a command.
  const [closed, setClosed] = useState(false);
  const typed = list ? /^\/(\S*)$/.exec(draft.slice(0, caret))?.[1]?.toLowerCase() : undefined;
  const showing = typed !== undefined;
  const load = useEffectEvent(() => list?.());
  useEffect(() => {
    if (!showing) return;
    let live = true;
    // A list that fails to load just leaves the menu empty; typing goes on.
    load()?.then(
      (listed) => live && setCommands(listed),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [showing]);
  const name = (command: ChatCommand) => command.name.toLowerCase();
  const matches =
    typed === undefined || closed
      ? []
      : [
          ...commands.filter((command) => name(command).startsWith(typed)),
          ...commands.filter(
            (command) => !name(command).startsWith(typed) && name(command).includes(typed),
          ),
        ];
  return { matches, close: () => setClosed(true), reset: () => setClosed(false) };
}

/** The shell both lists share: rows above the composer, a key hint below them. */
function ComposerPicker<T>({
  id,
  label,
  hint,
  items,
  itemKey,
  selected,
  wide = false,
  onPick,
  children,
}: {
  id: string;
  label: string;
  hint: string;
  items: readonly T[];
  itemKey: (item: T) => string;
  selected: number;
  wide?: boolean;
  onPick: (item: T) => void;
  children: (item: T) => React.ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  // Keyboard moves keep the selected row in sight when the list scrolls.
  useLayoutEffect(() => {
    list.current?.ownerDocument
      .getElementById(`${id}-${selected}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [id, selected]);
  return (
    <div
      className={cn(
        "absolute bottom-full left-1 z-10 mb-0.5 box-border max-w-full rounded-card bg-surface-popover p-1 shadow-overlay ring-[0.5px] ring-line-hair",
        wide ? "right-1" : "w-95",
      )}
    >
      <div
        ref={list}
        role="listbox"
        id={id}
        aria-label={label}
        {...thinScrollPointer}
        className="thin-scroll flex max-h-68 flex-col overflow-y-auto"
      >
        {items.map((item, index) => (
          <div
            key={itemKey(item)}
            id={`${id}-${index}`}
            role="option"
            tabIndex={-1}
            aria-selected={index === selected}
            // Mouse down keeps focus in the draft, so typing goes on after the pick.
            onMouseDown={(event) => {
              event.preventDefault();
              onPick(item);
            }}
            className={cn(
              "flex h-8 flex-none cursor-pointer items-center gap-2 rounded-row px-2",
              index === selected && "bg-fill-selected",
            )}
          >
            {children(item)}
          </div>
        ))}
      </div>
      <div className="mt-1 flex h-6 items-center px-2 text-caption text-fg-subtle shadow-[inset_0_1px_0_var(--line-hair)]">
        {hint}
      </div>
    </div>
  );
}

/** The `@` picker: icon, name with the typed part emphasised, its folder on the right. */
function FilePicker({
  id,
  query,
  files,
  selected,
  onPick,
}: {
  id: string;
  query: string;
  files: readonly ChatFileMatch[];
  selected: number;
  onPick: (file: ChatFileMatch) => void;
}) {
  return (
    <ComposerPicker
      id={id}
      label={query ? `Files matching ${query}` : "Files"}
      hint="↑↓ Select · ⏎ Insert · esc Close"
      items={files}
      itemKey={(file) => file.mention}
      selected={selected}
      onPick={onPick}
    >
      {(file) => {
        const FileIcon = file.folder ? Folder : File;
        return (
          <>
            <FileIcon
              aria-hidden="true"
              className="size-3.25 flex-none text-fg-muted"
              strokeWidth={1.4}
            />
            <span className="max-w-3/5 flex-none truncate font-mono text-body-sm text-fg-muted">
              <MatchedName name={file.name} matches={file.matches} />
            </span>
            <span className="min-w-0 flex-1 truncate text-right text-caption text-fg-subtle">
              {file.dir}
            </span>
          </>
        );
      }}
    </ComposerPicker>
  );
}

/** The `/` menu: the command and what to type after it, what it does, and a terminal mark on the ones that open there. */
function CommandPicker({
  id,
  commands,
  selected,
  onPick,
}: {
  id: string;
  commands: readonly ChatCommand[];
  selected: number;
  onPick: (command: ChatCommand) => void;
}) {
  return (
    <ComposerPicker
      id={id}
      label="Commands"
      hint="↑↓ Select · ⏎ Run · ⇥ Complete · esc Close"
      items={commands}
      itemKey={(command) => command.name}
      selected={selected}
      wide
      onPick={onPick}
    >
      {(command) => (
        <>
          <span className="flex-none font-mono text-body-sm text-fg">
            /{command.name}
            {command.hint && <span className="text-fg-subtle"> {command.hint}</span>}
          </span>
          <span className="min-w-0 flex-1 truncate text-caption text-fg-subtle">
            {command.description}
          </span>
          {command.terminal && (
            <span title="Opens in Terminal" className="flex-none text-fg-subtle">
              <SquareTerminal aria-hidden="true" className="size-3.25" strokeWidth={1.4} />
              <span className="sr-only">, opens in Terminal</span>
            </span>
          )}
        </>
      )}
    </ComposerPicker>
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

export { CommandPicker, FilePicker, useCommandMenu };
export type { ChatCommand, ChatFileMatch, ListChatCommands, SearchChatFiles };
