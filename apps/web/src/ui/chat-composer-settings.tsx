import { ChevronDown } from "lucide-react";
import { useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx";

// The agent's settings in the Chat composer's toolbar (decision 0107): one selector per setting a Chat bridge's agent
// reports (model, thinking, mode...), named and listed by the agent; Sigo names none itself.

/** A setting the agent reports and its choices; `value` is the current one. */
interface ChatSetting {
  id: string;
  name: string;
  value: string;
  choices: readonly { value: string; name: string; description?: string | undefined }[];
}

/** Switches a setting; resolves once the agent answered, its new settings arriving through `settings`. */
type SetChatSetting = (id: string, value: string) => Promise<void>;

function ChatSettingMenus({
  settings,
  onSetting,
  onCloseAutoFocus,
}: {
  settings: readonly ChatSetting[];
  onSetting: SetChatSetting;
  /** Back to the draft after a choice, so typing goes on. */
  onCloseAutoFocus: (event: Event) => void;
}) {
  // The setting the agent is taking a choice for; its selector waits meanwhile.
  const [switching, setSwitching] = useState<string>();
  if (settings.length === 0) return null;
  return (
    <div className="flex min-w-0 shrink items-center gap-0.5 overflow-hidden">
      {settings.map((setting) => {
        const current =
          setting.choices.find((choice) => choice.value === setting.value)?.name ?? setting.value;
        return (
          <DropdownMenu key={setting.id}>
            <DropdownMenuTrigger
              aria-label={`${setting.name}: ${current}`}
              title={setting.name}
              disabled={switching === setting.id}
              className="flex h-7 max-w-40 min-w-0 cursor-pointer items-center gap-1 rounded-capsule border-0 bg-transparent px-2 text-caption text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default disabled:text-fg-subtle data-[state=open]:bg-fill-hover"
            >
              <span className="truncate">{current}</span>
              <ChevronDown aria-hidden="true" className="size-3 flex-none" strokeWidth={1.6} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" onCloseAutoFocus={onCloseAutoFocus}>
              <DropdownMenuLabel>{setting.name}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={setting.value}
                onValueChange={(value) => {
                  if (value === setting.value) return;
                  setSwitching(setting.id);
                  void onSetting(setting.id, value).finally(() => setSwitching(undefined));
                }}
              >
                {setting.choices.map((choice) => (
                  <DropdownMenuRadioItem
                    key={choice.value}
                    value={choice.value}
                    className="items-start"
                  >
                    <span className="flex flex-col">
                      {choice.name}
                      {choice.description && (
                        <span className="text-caption text-fg-subtle">{choice.description}</span>
                      )}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        );
      })}
    </div>
  );
}

export { ChatSettingMenus };
export type { ChatSetting, SetChatSetting };
