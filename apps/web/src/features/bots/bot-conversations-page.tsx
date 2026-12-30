import type { BotConversationListView, BotConversationRow } from "@sigo/bots/contract";
import { ChevronRight, Plus } from "lucide-react";
import { use, useRef, useState } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  StatusDot,
  cn,
} from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import {
  BotConversationMenuItems,
  BotConversationNameField,
  type BotConversationActions,
} from "./bot-conversation-menu.tsx";
import { BotConversationUnreadMark } from "./bot-conversation-unread-mark.tsx";
import { BOT_HOME_BAR_TITLE_CLASS, BotHomeCardBar, BotHomeCardBody } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES } from "./bot-home-view.ts";
import { RevealConversationContext } from "./bot-page-layout.tsx";

const DAY = 86_400_000;
const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

/** `now`, `26m`, `2h`, `1d`, and from a week on the day: `Dec 18`. */
export function conversationTime(at: number, now: number): string {
  const ago = Math.max(0, now - at);
  if (ago < 60_000) return "now";
  if (ago < 3_600_000) return `${Math.floor(ago / 60_000)}m`;
  if (ago < DAY) return `${Math.floor(ago / 3_600_000)}h`;
  if (ago < 7 * DAY) return `${Math.floor(ago / DAY)}d`;
  return DATE.format(at);
}

const MARK_NAMES = { needs: "Needs you", working: "Working", unread: "Not read" } as const;

/** What a screen reader hears for a row: its name, how its newest message begins, and its one mark. */
function rowLabel({ name, preview, mark }: BotConversationRow, archived: boolean): string {
  const state = mark ? MARK_NAMES[mark] : archived ? "Archived" : undefined;
  return [name, preview, state].filter(Boolean).join(". ");
}

const MARK_CLASS = "h-3.5 w-2";
const ROW_CLASS =
  "flex min-h-13 w-full flex-none items-center gap-2.5 rounded-row border-0 px-2 py-1 text-left text-body text-fg";

function ConversationRow({
  row,
  archived = false,
  actions,
  onOpen,
}: {
  readonly row: BotConversationRow;
  readonly archived?: boolean;
  /** What the owner can do with this conversation now. The Main conversation has none of it. */
  readonly actions?: BotConversationActions | undefined;
  readonly onOpen: (row: BotConversationRow) => void;
}) {
  const now = useNow();
  // The keyboard that ended the field goes on from the row.
  const refocus = useRef(false);
  const { mark } = row;
  if (actions?.renaming?.id === row.id && actions.renaming.at === "row")
    return (
      // The row is the field alone (DeskBotChat board, `panel=conversationsRename`).
      <div
        data-slot="bot-conversation-name-row"
        className={cn(ROW_CLASS, row.open ? "bg-fill-selected" : "bg-fill-hover")}
      >
        <BotConversationNameField
          name={row.name}
          onDone={(value, byKey) => {
            refocus.current = byKey;
            actions.named(value);
          }}
          className="flex-1"
        />
      </div>
    );
  const button = (
    <button
      ref={(node) => {
        if (node && refocus.current) node.focus();
        refocus.current = false;
      }}
      type="button"
      data-slot="bot-conversation-row"
      data-mark={mark}
      aria-current={row.open ? "page" : undefined}
      aria-label={rowLabel(row, archived)}
      onClick={() => onOpen(row)}
      className={cn(
        ROW_CLASS,
        "cursor-pointer transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset",
        row.open
          ? "bg-fill-selected"
          : "bg-transparent hover:bg-fill-hover data-[state=open]:bg-fill-hover",
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        {/* Not read is a weight here, and the dot of Done at the end of the row (decision 0238). */}
        <span
          className={cn(
            "truncate",
            mark === "unread" && "font-semibold",
            archived && "text-fg-muted",
          )}
        >
          <bdi>{row.name}</bdi>
        </span>
        {row.preview && (
          <span
            className={cn("truncate text-label", mark === "needs" ? "text-fg" : "text-fg-muted")}
          >
            <bdi>{row.preview}</bdi>
          </span>
        )}
      </span>
      {mark === "needs" && <StatusDot status="attention" className={MARK_CLASS} />}
      {mark === "working" && <StatusDot status="active" spin className={MARK_CLASS} />}
      <BotConversationUnreadMark unread={mark === "unread"} />
      {!mark && row.lastActivityAt > 0 && (
        <time
          dateTime={new Date(row.lastActivityAt).toISOString()}
          className="flex-none text-fg-subtle"
        >
          {conversationTime(row.lastActivityAt, now)}
        </time>
      )}
    </button>
  );
  if (!actions || row.main) return button;
  return (
    // The menu opens with a right click, and no button stands under the pointer on a row (decision 0238).
    <ContextMenu>
      <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
      <ContextMenuContent
        aria-label={row.name}
        onCloseAutoFocus={(event) => {
          // The field or the question has the keyboard already.
          if (actions.renaming || actions.asked) event.preventDefault();
        }}
      >
        <BotConversationMenuItems
          item={ContextMenuItem}
          separator={ContextMenuSeparator}
          id={row.id}
          archived={archived}
          at="row"
          actions={actions}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * The conversations of the owner with a Bot (DeskBotChat board, `panel=conversations`, decision 0238): a page of Bot
 * home like `Tasks` and `Settings`. The Main conversation is on top, the others follow by their last message, and the
 * archived ones are folded into one line at the end. The open one lies on the selected fill.
 */
export function BotConversationsPage({
  botName,
  view,
  composing,
  changes,
  onOpen,
  onNew,
}: {
  readonly botName: string;
  readonly view: BotConversationListView;
  /** `New conversation` stands in the place of the conversation, with nothing sent yet. */
  readonly composing: boolean;
  /** What the owner can do with a Side conversation now; none while the computer is away. */
  readonly changes?: BotConversationActions | undefined;
  readonly onOpen: (row: BotConversationRow) => void;
  readonly onNew: () => void;
}) {
  const reveal = use(RevealConversationContext);
  // The row of the open conversation is always in view, also when it is an archived one.
  const [unfolded, setUnfolded] = useState(() => view.archived.some(({ open }) => open));
  const open = (row: BotConversationRow) => {
    onOpen(row);
    reveal();
  };
  return (
    <>
      <BotHomeCardBar>
        <h2 className={BOT_HOME_BAR_TITLE_CLASS}>{BOT_HOME_TITLES.conversations}</h2>
        <button
          type="button"
          data-slot="bot-new-conversation-button"
          aria-pressed={composing}
          onClick={() => {
            onNew();
            reveal();
          }}
          className={cn(
            "flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-row border-0 px-2 text-body text-fg transition-colors outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset",
            composing ? "bg-fill-selected" : "bg-transparent hover:bg-fill-hover",
          )}
        >
          <Plus aria-hidden="true" className="size-3.5 flex-none" />
          New conversation
        </button>
      </BotHomeCardBar>
      <BotHomeCardBody className="pt-0.5">
        {view.rows.map((row) => (
          <ConversationRow key={row.id} row={row} actions={changes} onOpen={open} />
        ))}
        {view.archived.length > 0 && (
          <button
            type="button"
            data-slot="bot-archived-conversations"
            aria-expanded={unfolded}
            onClick={() => setUnfolded(!unfolded)}
            className="mt-2 flex min-h-9.5 w-full flex-none cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent px-2 text-left text-body text-fg-subtle transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
          >
            <span className="flex-1">Archived</span>
            <span>{view.archived.length}</span>
            <ChevronRight
              aria-hidden="true"
              className={cn("size-3 flex-none transition-transform", unfolded && "rotate-90")}
            />
          </button>
        )}
        {unfolded &&
          view.archived.map((row) => (
            <ConversationRow key={row.id} row={row} archived actions={changes} onOpen={open} />
          ))}
        {view.rows.length === 1 && view.archived.length === 0 && (
          <p className="m-0 px-2 pt-2 text-label text-pretty text-fg-muted">
            A new conversation keeps a subject apart. {botName} still knows its rules and what it
            remembers.
          </p>
        )}
      </BotHomeCardBody>
    </>
  );
}
