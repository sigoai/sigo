import type { TaskCommentReaction } from "@sigo/tasks/contract";
import { Plus, Smile } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { cn, Popover, PopoverContent, PopoverTrigger } from "../../ui/index.ts";
import { EMOJI_BUTTON_CLASS, EmojiPicker } from "../comments/emoji-picker.tsx";
import { TASK_COMMENT_TOOL_CLASS } from "./task-comment-menu.tsx";

/** What people answer with most, offered before the whole list (decision 0215). */
const COMMON_REACTIONS = [
  { emoji: "👍", name: "Thumbs up" },
  { emoji: "🎉", name: "Party" },
  { emoji: "👀", name: "Eyes" },
  { emoji: "✅", name: "Check" },
  { emoji: "❤️", name: "Heart" },
  { emoji: "😄", name: "Smile" },
] as const;

/** The reactions under a comment, one button for each emoji, with the names of the people. */
export function TaskCommentReactions({
  reactions,
  myAccountId,
  nameOf,
  onReact,
}: {
  /** Oldest first. */
  readonly reactions: readonly TaskCommentReaction[];
  readonly myAccountId: string | null;
  readonly nameOf: (reaction: TaskCommentReaction) => string;
  readonly onReact: ((emoji: string, reacted: boolean) => void) | undefined;
}) {
  if (reactions.length === 0) return null;
  const chips = new Map<string, { count: number; mine: boolean; others: string[] }>();
  for (const reaction of reactions) {
    const chip = chips.get(reaction.emoji) ?? { count: 0, mine: false, others: [] };
    chip.count += 1;
    if (reaction.accountId === myAccountId) chip.mine = true;
    else chip.others.push(nameOf(reaction));
    chips.set(reaction.emoji, chip);
  }
  return (
    <div role="group" aria-label="Reactions" className="mt-1.5 flex flex-wrap gap-1.5">
      {[...chips].map(([emoji, { count, mine, others }]) => {
        const people = [...others, ...(mine ? ["You"] : [])].join(", ");
        return (
          <button
            key={emoji}
            type="button"
            data-slot="task-comment-reaction"
            aria-pressed={mine}
            aria-label={`${emoji} ${String(count)}: ${people}`}
            aria-disabled={onReact === undefined || undefined}
            title={people}
            onClick={() => onReact?.(emoji, !mine)}
            className={cn(
              "flex h-6.5 cursor-pointer items-center gap-1.5 rounded-capsule border-0 px-2.25 text-body text-fg ring-1 outline-none ring-inset focus-visible:ring-2 focus-visible:ring-line-focus aria-disabled:cursor-default",
              mine
                ? "bg-fill-selected ring-line-control"
                : "bg-fill-faint ring-line-well hover:bg-fill-hover",
            )}
          >
            {emoji}
            <span className="text-label tabular-nums">{count}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The button that offers the common emoji, and then all of them. Choosing one's own again takes it back. */
export function ReactToTaskComment({
  author,
  mine,
  onReact,
}: {
  readonly author: string;
  /** The emoji that the reader has added. */
  readonly mine: ReadonlySet<string>;
  readonly onReact: (emoji: string, reacted: boolean) => void;
}) {
  const [offered, setOffered] = useState<"nothing" | "common" | "all">("nothing");
  const all = offered === "all";

  function pick(emoji: string) {
    setOffered("nothing");
    onReact(emoji, !mine.has(emoji));
  }

  return (
    <Popover
      open={offered !== "nothing"}
      onOpenChange={(open) => setOffered(open ? "common" : "nothing")}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="task-comment-react"
          data-comment-tool=""
          aria-label={`React to the comment by ${author}`}
          title="React"
          className={TASK_COMMENT_TOOL_CLASS}
        >
          <Smile aria-hidden="true" className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        role={all ? "dialog" : "menu"}
        aria-label="React"
        variant={all ? "bare" : "menu"}
      >
        {all ? (
          <EmojiPicker isChosen={(emoji) => mine.has(emoji)} onPick={pick} />
        ) : (
          <CommonReactions mine={mine} onPick={pick} onShowAll={() => setOffered("all")} />
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Moves the focus along a row of menu items. */
function moveInRow(event: KeyboardEvent<HTMLElement>) {
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
  const at = items.findIndex((item) => item === document.activeElement);
  const to = {
    ArrowRight: (at + 1) % items.length,
    ArrowLeft: (at - 1 + items.length) % items.length,
    Home: 0,
    End: items.length - 1,
  }[event.key];
  if (to === undefined) return;
  event.preventDefault();
  items[to]?.focus();
}

function CommonReactions({
  mine,
  onPick,
  onShowAll,
}: {
  readonly mine: ReadonlySet<string>;
  readonly onPick: (emoji: string) => void;
  readonly onShowAll: () => void;
}) {
  return (
    <div role="presentation" onKeyDown={moveInRow} className="flex gap-0.5">
      {COMMON_REACTIONS.map(({ emoji, name }) => (
        <button
          key={emoji}
          type="button"
          role="menuitemcheckbox"
          aria-checked={mine.has(emoji)}
          aria-label={name}
          title={name}
          data-chosen={mine.has(emoji) || undefined}
          // One item is lit, as in every menu.
          onPointerMove={(event) => event.currentTarget.focus()}
          onClick={() => onPick(emoji)}
          className={cn(EMOJI_BUTTON_CLASS, "focus:bg-fill-strong")}
        >
          {emoji}
        </button>
      ))}
      <button
        type="button"
        role="menuitem"
        aria-label="All emoji"
        title="All emoji"
        onPointerMove={(event) => event.currentTarget.focus()}
        onClick={onShowAll}
        className="grid size-8 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-subtle outline-none focus:bg-fill-strong"
      >
        <Plus aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  );
}
