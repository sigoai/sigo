import { BOT_CONVERSATION_NAME_LENGTH } from "@sigo/bots/contract";
import { Archive, Pencil, Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, type ComponentType, type ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { isComposingKey } from "../keyboard/terminal-keyboard-scope.ts";

/** Where the name of a conversation becomes a field: in its row of the list, or in the title row. */
export type BotConversationNamePlace = "row" | "title";

/**
 * What the owner does with a Side conversation (decision 0238): a name, the archive, a delete. The Main conversation
 * takes none of them, so nothing here is shown for it.
 */
export interface BotConversationActions {
  /** The conversation whose name is a field now, and where the field stands. */
  readonly renaming: { readonly id: string; readonly at: BotConversationNamePlace } | undefined;
  readonly rename: (id: string, at: BotConversationNamePlace) => void;
  /** Ends the field. No name, a blank one and the old one change nothing. */
  readonly named: (name?: string) => void;
  /** Asks nothing: the next message brings the conversation back. */
  readonly archive: (id: string) => void;
  /** The conversation that the owner is asked about before it is deleted. */
  readonly asked:
    | { readonly id: string; readonly name: string; readonly answering: boolean }
    | undefined;
  readonly ask: (id: string) => void;
  readonly answer: (sure: boolean) => void;
  readonly deleting: boolean;
  /** Why the conversation that was asked about is still there. */
  readonly problem: string | undefined;
}

interface MenuItem {
  readonly variant?: "default" | "destructive";
  readonly onSelect?: (event: Event) => void;
  readonly children?: ReactNode;
}

/**
 * For a menu that closed: leaves the keyboard to the field or the question that its item opened. They have it by now,
 * and the menu may be gone before it learns of them, so the page itself is asked.
 */
export function keepFocusOfOpened(event: Event) {
  if (document.activeElement !== document.body) event.preventDefault();
}

/**
 * The one menu of a Side conversation, from its row and from its name in the title row (DeskBotChat board,
 * `panel=conversationsMenu` and `state=sideMenu`). `Delete…` cannot be taken back, so it is last, after a line.
 */
export function BotConversationMenuItems({
  item: Item,
  separator: Separator,
  id,
  archived,
  at,
  actions,
}: {
  readonly item: ComponentType<MenuItem>;
  readonly separator: ComponentType;
  readonly id: string;
  /** An archived conversation is not archived again. */
  readonly archived: boolean;
  readonly at: BotConversationNamePlace;
  readonly actions: BotConversationActions;
}) {
  return (
    <>
      <Item onSelect={() => actions.rename(id, at)}>
        <Pencil aria-hidden="true" />
        Rename…
      </Item>
      {!archived && (
        <Item onSelect={() => actions.archive(id)}>
          <Archive aria-hidden="true" />
          Archive
        </Item>
      )}
      <Separator />
      <Item variant="destructive" onSelect={() => actions.ask(id)}>
        <Trash2 aria-hidden="true" />
        Delete…
      </Item>
    </>
  );
}

/**
 * The name of a conversation as a field, in the place of the name (DeskBotChat board, `state=sideRename`). All of it is
 * selected. Return keeps what is written; Esc keeps the old name, and so does a blank field.
 */
export function BotConversationNameField({
  name,
  onDone,
  className,
}: {
  readonly name: string;
  /** `byKey` says that the keyboard ended it, so the keyboard goes on from where the name stands. */
  readonly onDone: (name: string | undefined, byKey: boolean) => void;
  readonly className?: string;
}) {
  const field = useRef<HTMLInputElement>(null);
  // Return takes the field away, and a browser may tell the field that it lost the keyboard after that.
  const ended = useRef(false);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const end = (value: string | undefined, byKey: boolean) => {
    if (ended.current) return;
    ended.current = true;
    onDone(value, byKey);
  };
  return (
    <input
      ref={field}
      data-slot="bot-conversation-name-field"
      aria-label="Name of this conversation"
      defaultValue={name}
      maxLength={BOT_CONVERSATION_NAME_LENGTH}
      onBlur={({ currentTarget }) => end(currentTarget.value, false)}
      onKeyDown={(event) => {
        event.stopPropagation();
        // The input method owns the Return that chooses a candidate.
        if (isComposingKey(event.nativeEvent)) return;
        if (event.key !== "Enter" && event.key !== "Escape") return;
        // The name gets the keyboard back now, and its button would take the rest of this key as a press.
        event.preventDefault();
        end(event.key === "Enter" ? event.currentTarget.value : undefined, true);
      }}
      className={cn(
        "-mx-1.5 box-border h-7 min-w-0 rounded-row border-0 bg-fill-faint px-2 text-body text-fg ring-2 ring-line-focus outline-none ring-inset",
        className,
      )}
    />
  );
}
