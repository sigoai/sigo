import { type Accessor, Text, View } from "nsh";

import { KeyCaps } from "../ui/index.ts";
import type { PaletteHintVm } from "./palette-types.ts";

/**
 * What can be done now, over the end of the list (`DeskPalette.dc.html`): first what Return does,
 * in words that name it, then the rest. Moving and leaving need no words.
 */
export function PaletteFoot(props: {
  readonly hints: Accessor<readonly PaletteHintVm[]>;
  readonly onAction: (action: NonNullable<PaletteHintVm["action"]>) => void;
}) {
  return (
    <If when={props.hints().length > 0}>
      <View
        testID="command-palette-foot"
        class="absolute right-2 bottom-2 h-[36px] p-1 flex-row items-center gap-0.5 rounded-(--radius-capsule) bg-fill-regular border-[0.5px] border-line select-none"
      >
        <Each of={props.hints()} key={(hint) => hint.keys.join("")}>
          {(hint, index) => {
            const words = () => (
              <>
                <Text
                  class={`text-(--text-label) font-medium ${index() === 0 ? "text-fg" : "text-fg-muted"}`}
                >
                  {hint().label}
                </Text>
                <KeyCaps keys={hint().keys} />
              </>
            );
            return (
              <If
                when={hint().action}
                else={
                  <View class="h-[28px] pl-3 pr-1.5 flex-row items-center gap-2">{words()}</View>
                }
              >
                {(action) => (
                  <View
                    testID={`palette-foot-${action()}`}
                    role="button"
                    accessibilityLabel={hint().label}
                    // The keyboard stays in the search field.
                    focusable={false}
                    class="h-[28px] pl-3 pr-1.5 flex-row items-center gap-2 rounded-(--radius-capsule) hover:bg-fill-hover active:bg-fill-selected cursor-default"
                    onPress={() => props.onAction(action())}
                  >
                    {words()}
                  </View>
                )}
              </If>
            );
          }}
        </Each>
      </View>
    </If>
  );
}
