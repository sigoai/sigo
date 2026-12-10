// The agent's settings above the Chat composer (decision 0107): one system pull-down per setting a Chat bridge's agent
// reports (model, thinking, mode...), named and listed by the agent. Presentation only: the thread passes them in and
// the screen switches them.
import type { ConversationConfigOption } from "@sigo/conversations/contract";
import { ScrollView } from "react-native";

import { DropButton } from "../../primitives/drop-button/DropButton.tsx";
import { Menu } from "../menu/Menu.tsx";

export function ChatSettings({
  settings,
  onSetting,
}: {
  readonly settings: readonly ConversationConfigOption[];
  readonly onSetting: (id: string, value: string) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-[8px] px-[12px]"
    >
      {settings.map((setting) => {
        const current =
          setting.choices.find((choice) => choice.value === setting.value)?.name ?? setting.value;
        return (
          <Menu
            key={setting.id}
            title={setting.name}
            // A system menu row has no room for a choice's description.
            options={setting.choices.map((choice) => ({ value: choice.value, label: choice.name }))}
            value={setting.value}
            onSelect={(value) => {
              if (value !== setting.value) onSetting(setting.id, value);
            }}
            testID={`chat-setting-${setting.id}`}
            accessibilityLabel={`${setting.name}: ${current}`}
          >
            <DropButton label={current} />
          </Menu>
        );
      })}
    </ScrollView>
  );
}
