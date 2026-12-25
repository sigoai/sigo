import type { ChatTerminal } from "@sigo/conversations/client";
import type { ChatChoice, ChatRefusal, ChatSetting } from "@sigo/daemon-protocol";
import { ChevronDown } from "lucide-react";
import { useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuFooter,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";

/**
 * One of the agent's settings under the card (ChatComposer board): what it uses now, and on a click the agent's own
 * choices, read when the menu opens. A choice shows at once; a refusal is said in the row. An agent that Sigo did not
 * start may not say what it uses: then the button has the setting's name.
 */
export function ChatSettingMenu({
  chat,
  setting,
  working,
  agentName,
  onCommand,
  onRefused,
  onCloseAutoFocus,
}: {
  readonly chat: ChatTerminal;
  readonly setting: ChatSetting;
  readonly working: boolean;
  readonly agentName: string;
  /** Runs the agent's own command, which lists what this menu does not. */
  readonly onCommand: (command: string) => void;
  readonly onRefused: (refusal: ChatRefusal | undefined) => void;
  /** Back to the message field, so typing goes on. */
  readonly onCloseAutoFocus: (event: Event) => void;
}) {
  const [read, setRead] = useState<Awaited<ReturnType<ChatTerminal["readChoices"]>>>();
  const [chosen, setChosen] = useState<string>();
  const { id, name } = setting;
  const value = chosen ?? (setting.waiting || setting.value);

  function onOpenChange(open: boolean) {
    if (!open) return;
    setRead(undefined);
    void chat.readChoices(id).then(setRead);
  }
  function choose(choice: ChatChoice | undefined) {
    if (!choice) return;
    onRefused(undefined);
    setChosen(choice.label);
    void chat.set(id, choice.id).then((refusal) => {
      setChosen(undefined);
      if (refusal) onRefused(refusal);
    });
  }

  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        aria-label={value ? `${name}: ${value}` : name}
        title={name}
        className="flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded-capsule border-0 bg-transparent px-2 text-label text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-regular data-[state=open]:text-fg"
      >
        <span className="truncate">{value || name}</span>
        <ChevronDown aria-hidden="true" className="size-2.75 flex-none" strokeWidth={2} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        sideOffset={6}
        onCloseAutoFocus={onCloseAutoFocus}
        className="w-110 max-w-[calc(100vw-1.5rem)]"
      >
        <DropdownMenuLabel>{name}</DropdownMenuLabel>
        {!read && (
          <p role="status" className="m-0 px-2 py-1.25 text-body">
            <span className="chat-light">Loading</span>
          </p>
        )}
        {read?.refusal && (
          <p role="status" className="m-0 px-2 py-1.25 text-body text-danger">
            {read.refusal.text}
          </p>
        )}
        {read && read.choices.length > 0 && (
          <DropdownMenuRadioGroup
            value={read.choices.find(({ current }) => current)?.id ?? ""}
            onValueChange={(picked) => choose(read.choices.find((choice) => choice.id === picked))}
          >
            {read.choices.map((choice) => (
              <DropdownMenuRadioItem key={choice.id} value={choice.id} className="py-1.25">
                <span className="flex min-w-0 flex-col">
                  <span>{choice.label}</span>
                  {choice.description && (
                    <span className="text-label text-fg-subtle">{choice.description}</span>
                  )}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        )}
        {read?.moreCommand && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onCommand(read.moreCommand)}>
              More models…
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuFooter>
          {working
            ? `Only for this conversation. Changes when ${agentName} is done with this turn.`
            : "Only for this conversation."}
        </DropdownMenuFooter>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
