import { ArrowUpRight, ChevronDown } from "lucide-react";
import type * as React from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";
import { cn } from "./lib/utils.ts";

// The agent's settings in the row under the Chat composer (decisions 0109, 0114, 0119): one selector per setting the
// agent supplies (model, effort, permissions...), named and listed by the agent; Sigo names none itself.

/** A setting the agent supplies and its choices; `value` is the current one. */
interface ChatSetting {
  id: string;
  name: string;
  value: string;
  /** What the selector shows when it says more than the choice's name (`Opus 5.5` for Opus). */
  label?: string | undefined;
  /** The menu's last line, such as `For this session only`. */
  note?: string | undefined;
  /** A last item that runs the agent's own command in the terminal, for choices the menu does not list. */
  more?: { name: string; command: string } | undefined;
  choices: readonly {
    value: string;
    name: string;
    description?: string | undefined;
    /** Comes last, after a rule, with its name in `danger` (Codex's Full Access). */
    danger?: true | undefined;
  }[];
}

/** Switches a setting; the owner shows the choice in `settings` at once (decision 0120), so nothing waits here. */
type SetChatSetting = (id: string, value: string) => void;

const SELECTOR =
  "flex h-7 max-w-40 min-w-0 flex-none items-center gap-1 rounded-capsule border-0 bg-transparent px-2 text-label text-fg-muted outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

function ChatSettingMenus({
  settings,
  onSetting,
  onMore,
  busy,
  agentName,
  onCloseAutoFocus,
}: {
  settings: readonly ChatSetting[];
  onSetting: SetChatSetting;
  /** Runs a setting's `more` command in the terminal. */
  onMore?: ((command: string) => void) | undefined;
  /**
   * The agent is working: a choice still goes in, and the menu says it switches once the agent is idle, as the agents
   * refuse or hold a switch mid-turn (decision 0120); the terminal's own picker waits too.
   */
  busy?: boolean | undefined;
  /** Named in the group and in a working agent's menu. */
  agentName: string;
  /** Back to the draft after a choice, so typing goes on. */
  onCloseAutoFocus: (event: Event) => void;
}) {
  if (settings.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={`${agentName} settings`}
      className="flex min-w-0 shrink items-center gap-0.5 overflow-hidden"
    >
      {settings.map((setting) => {
        const current =
          setting.label ??
          setting.choices.find((choice) => choice.value === setting.value)?.name ??
          setting.value;
        const shown = (
          <>
            <span className="truncate">{current}</span>
            <ChevronDown aria-hidden="true" className="size-3 flex-none" strokeWidth={1.6} />
          </>
        );
        // Full Access and other choices the agent marks as dangerous come last, after a rule.
        const safe = setting.choices.filter((choice) => !choice.danger);
        const danger = setting.choices.filter((choice) => choice.danger);
        return (
          <DropdownMenu key={setting.id}>
            <DropdownMenuTrigger
              aria-label={`${setting.name}: ${current}`}
              title={setting.name}
              className={cn(
                SELECTOR,
                "cursor-pointer hover:bg-fill-hover hover:text-fg data-[state=open]:bg-fill-hover data-[state=open]:text-fg",
              )}
            >
              {shown}
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              side="top"
              onCloseAutoFocus={onCloseAutoFocus}
              className="w-80 max-w-[calc(100vw-1.5rem)]"
            >
              <DropdownMenuLabel className="px-2 pt-1.5 pb-1 text-caption font-medium text-fg-subtle">
                {setting.name}
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={setting.value}
                onValueChange={(value) => {
                  if (value !== setting.value) onSetting(setting.id, value);
                }}
              >
                {safe.map((choice) => (
                  <Choice key={choice.value} choice={choice} />
                ))}
                {danger.length > 0 && <DropdownMenuSeparator className={RULE} />}
                {danger.map((choice) => (
                  <Choice key={choice.value} choice={choice} />
                ))}
              </DropdownMenuRadioGroup>
              {setting.more && onMore && !busy && (
                <>
                  <DropdownMenuSeparator className={RULE} />
                  <DropdownMenuItem
                    onSelect={() => setting.more && onMore(setting.more.command)}
                    className="h-8 px-2 text-body font-normal text-fg"
                  >
                    <span className="flex-1">{setting.more.name}</span>
                    <ArrowUpRight aria-hidden="true" className="size-3 text-fg-subtle" />
                  </DropdownMenuItem>
                </>
              )}
              {(busy || setting.note) && (
                <>
                  <DropdownMenuSeparator className={RULE} />
                  {busy && <p className={NOTE}>Switches when {agentName} is idle</p>}
                  {setting.note && <p className={NOTE}>{setting.note}</p>}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      })}
    </div>
  );
}

const RULE = "mx-2 my-1 h-[0.5px] bg-line-hair";
const NOTE = "m-0 px-2 pt-1 pb-1.5 text-caption text-fg-subtle";

/** One choice: its name, and under it the agent's description of it; the current one carries the check. */
function Choice({ choice }: { choice: ChatSetting["choices"][number] }): React.ReactNode {
  return (
    <DropdownMenuRadioItem
      value={choice.value}
      className="items-start px-2 py-1.5 font-normal text-fg data-[state=checked]:bg-fill-selected data-[state=checked]:font-normal data-[state=checked]:text-fg"
    >
      <span className="flex min-w-0 flex-col">
        <span className={cn("text-body", choice.danger && "text-danger")}>{choice.name}</span>
        {choice.description && (
          <span className="text-label text-fg-subtle">{choice.description}</span>
        )}
      </span>
    </DropdownMenuRadioItem>
  );
}

export { ChatSettingMenus };
export type { ChatSetting, SetChatSetting };
