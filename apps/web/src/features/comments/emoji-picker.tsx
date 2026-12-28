import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import { Button, cn } from "../../ui/index.ts";
import { isComposingKey } from "../../ui/lib/composing-key.ts";
import { loadEmojiGroups, searchEmoji, type EmojiEntry, type EmojiGroup } from "./emoji-list.ts";

const COLUMNS = 8;

/** The emoji that an arrow key leads to. Every group starts a new row. */
function nextEmoji(
  groups: readonly EmojiGroup[],
  active: EmojiEntry | undefined,
  key: string,
): EmojiEntry | undefined {
  const rows = groups.flatMap(({ entries }) =>
    Array.from({ length: Math.ceil(entries.length / COLUMNS) }, (_, row) =>
      entries.slice(row * COLUMNS, (row + 1) * COLUMNS),
    ),
  );
  const all = rows.flat();
  if (!active) return all[0];
  const step = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
  if (step !== 0) return all[all.indexOf(active) + step] ?? active;
  const at = rows.findIndex((row) => row.includes(active));
  const row = rows[at + (key === "ArrowDown" ? 1 : -1)];
  return row?.[Math.min(rows[at]?.indexOf(active) ?? 0, row.length - 1)] ?? active;
}

/** Every emoji, with a search. The focus stays in the search, and the arrow keys move in the list. */
export function EmojiPicker({
  isChosen,
  onPick,
}: {
  readonly isChosen: (emoji: string) => boolean;
  readonly onPick: (emoji: string) => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [moved, setMoved] = useState<EmojiEntry>();
  const {
    data: all = [],
    isError,
    refetch,
  } = useQuery({
    queryKey: ["emoji-list"],
    queryFn: loadEmojiGroups,
    staleTime: Infinity,
    // The list is a part of the app that the device may have already.
    networkMode: "always",
    retry: false,
  });
  const found = query.trim() ? searchEmoji(all, query) : undefined;
  const groups = found ? [{ name: "Search results", entries: found }] : all;
  const active = moved ?? groups[0]?.entries[0];
  const optionId = ({ emoji }: EmojiEntry) => `${id}-${emoji}`;

  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [moved]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (isComposingKey(event)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (active) onPick(active.emoji);
    } else if (event.key.startsWith("Arrow") && !event.metaKey && !event.altKey) {
      event.preventDefault();
      setMoved(nextEmoji(groups, active, event.key));
    }
  }

  return (
    <div className="flex w-73 flex-col">
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-label="Search emoji"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-controls={`${id}-list`}
        aria-activedescendant={active && optionId(active)}
        placeholder="Search emoji"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setMoved(undefined);
          list.current?.scrollTo({ top: 0 });
        }}
        onKeyDown={onKeyDown}
        className="h-9 flex-none border-0 border-b border-line bg-transparent px-3 text-body text-fg-on-popover outline-none placeholder:text-fg-subtle"
      />
      <div
        ref={list}
        id={`${id}-list`}
        role="listbox"
        aria-label="Emoji"
        className="h-64 scroll-py-1 overflow-y-auto overscroll-contain p-1"
      >
        {groups.map(
          (group) =>
            group.entries.length > 0 && (
              <EmojiGroupGrid
                key={group.name}
                group={group}
                active={active && group.entries.includes(active) ? active : undefined}
                isChosen={isChosen}
                optionId={optionId}
                onPick={onPick}
              />
            ),
        )}
      </div>
      {isError ? (
        <div role="alert" className="flex items-center justify-between gap-2 px-3 pb-2 text-label">
          Could not load the emoji.
          <Button size="small" variant="ghost" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        found?.length === 0 && (
          <p role="status" className="m-0 px-3 pb-2 text-label text-fg-subtle">
            No emoji found
          </p>
        )
      )}
    </div>
  );
}

function EmojiGroupGrid({
  group,
  active,
  isChosen,
  optionId,
  onPick,
}: {
  readonly group: EmojiGroup;
  readonly active: EmojiEntry | undefined;
  readonly isChosen: (emoji: string) => boolean;
  readonly optionId: (entry: EmojiEntry) => string;
  readonly onPick: (emoji: string) => void;
}) {
  const rows = Math.ceil(group.entries.length / COLUMNS);
  return (
    // Only the groups on the screen are laid out. The others keep the height of their rows.
    <div
      role="group"
      aria-label={group.name}
      className="[content-visibility:auto]"
      style={{ containIntrinsicBlockSize: `auto ${String(rows * 2.125 + 1.5)}rem` }}
    >
      <div aria-hidden="true" className="px-2 pt-1.5 pb-0.5 text-label font-medium text-fg-subtle">
        {group.name}
      </div>
      <div role="presentation" className="grid grid-cols-8 gap-0.5">
        {group.entries.map((entry) => (
          <button
            key={entry.emoji}
            id={optionId(entry)}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={entry === active}
            aria-label={isChosen(entry.emoji) ? `${entry.name}, added by you` : entry.name}
            title={entry.name}
            data-chosen={isChosen(entry.emoji) || undefined}
            // The focus stays in the search.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(entry.emoji)}
            className={cn(EMOJI_BUTTON_CLASS, "hover:bg-fill-hover aria-selected:bg-fill-strong")}
          >
            {entry.emoji}
          </button>
        ))}
      </div>
    </div>
  );
}

/** An emoji to choose, 32px. One that the person has added already has a line around it, as its chip has. */
export const EMOJI_BUTTON_CLASS =
  "grid size-8 cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-title leading-none outline-none ring-inset data-chosen:ring-1 data-chosen:ring-line-control";
