import { ChevronDown } from "lucide-react";
import { useRef } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import {
  BotConversationMenuItems,
  BotConversationNameField,
  type BotConversationActions,
} from "./bot-conversation-menu.tsx";

const PLAIN_NAME_CLASS = "m-0 truncate text-body font-semibold text-fg";

/**
 * The name of the Side conversation in the title row (DeskBotChat board, `state=side`, `sideMenu` and `sideRename`).
 * It is a button with a small chevron that opens the menu of the conversation, and `Rename…` makes it a field in its
 * place. Without `actions` it is plain words: `New conversation`, or a conversation that cannot be changed now.
 */
export function BotConversationTitleName({
  id,
  name,
  archived = false,
  actions,
}: {
  /** Missing for `New conversation`, which nothing stores yet. */
  readonly id?: string | undefined;
  readonly name: string;
  readonly archived?: boolean;
  readonly actions?: BotConversationActions | undefined;
}) {
  // The keyboard that ended the field goes on from the name.
  const refocus = useRef(false);
  if (id === undefined || !actions) return <h1 className={PLAIN_NAME_CLASS}>{name}</h1>;
  const { renaming } = actions;
  if (renaming?.id === id && renaming.at === "title")
    return (
      <BotConversationNameField
        name={name}
        onDone={(value, byKey) => {
          refocus.current = byKey;
          actions.named(value);
        }}
        className="mr-0 w-70 shrink font-semibold"
      />
    );
  return (
    <h1 className="m-0 flex min-w-0 text-body">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            ref={(node) => {
              if (node && refocus.current) node.focus();
              refocus.current = false;
            }}
            type="button"
            data-slot="bot-conversation-name"
            className="-mx-1.5 flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded-row border-0 bg-transparent px-1.5 font-semibold text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset data-[state=open]:bg-fill-selected"
          >
            <span className="truncate">
              <bdi>{name}</bdi>
            </span>
            <ChevronDown
              aria-hidden="true"
              strokeWidth={2.2}
              className="size-3 flex-none text-fg-subtle"
            />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          aria-label={name}
          onCloseAutoFocus={(event) => {
            // The field or the question has the keyboard already.
            if (actions.renaming || actions.asked) event.preventDefault();
          }}
        >
          <BotConversationMenuItems
            item={DropdownMenuItem}
            separator={DropdownMenuSeparator}
            id={id}
            archived={archived}
            at="title"
            actions={actions}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </h1>
  );
}
