import { ArrowUpRight, ChevronDown } from "lucide-react";
import { useState } from "react";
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
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip.tsx";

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

/** Switches a setting; resolves once the agent answered, its new settings arriving through `settings`. */
type SetChatSetting = (id: string, value: string) => Promise<void>;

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
  /** The agent is working: the selectors wait until it is idle (decision 0114). */
  busy?: boolean | undefined;
  /** Named in the tooltip of a waiting selector. */
  agentName: string;
  /** Back to the draft after a choice, so typing goes on. */
  onCloseAutoFocus: (event: Event) => void;
}) {
  // The setting the agent is taking a choice for; its selector waits meanwhile.
  const [switching, setSwitching] = useState<string>();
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
        if (busy) {
          return (
            <TooltipProvider key={setting.id}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={`${setting.name}: ${current}`}
                    aria-disabled="true"
                    className={cn(SELECTOR, "cursor-default text-fg-disabled")}
                  >
                    {shown}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" align="start" showArrow={false} className={HINT}>
                  Available when {agentName} is idle
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          );
        }
        // Full Access and other choices the agent marks as dangerous come last, after a rule.
        const safe = setting.choices.filter((choice) => !choice.danger);
        const danger = setting.choices.filter((choice) => choice.danger);
        return (
          <DropdownMenu key={setting.id}>
            <DropdownMenuTrigger
              aria-label={`${setting.name}: ${current}`}
              title={setting.name}
              disabled={switching === setting.id}
              className={cn(
                SELECTOR,
                "cursor-pointer hover:bg-fill-hover hover:text-fg disabled:cursor-default disabled:text-fg-subtle data-[state=open]:bg-fill-hover data-[state=open]:text-fg",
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
                  if (value === setting.value) return;
                  setSwitching(setting.id);
                  void onSetting(setting.id, value).finally(() => setSwitching(undefined));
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
              {setting.more && onMore && (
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
              {setting.note && (
                <>
                  <DropdownMenuSeparator className={RULE} />
                  <p className="m-0 px-2 pt-1 pb-1.5 text-caption text-fg-subtle">{setting.note}</p>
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
const HINT =
  "rounded-inner border-0 bg-surface-popover px-2 py-1 text-caption text-fg-on-popover shadow-overlay ring-[0.5px] ring-line-overlay";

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
