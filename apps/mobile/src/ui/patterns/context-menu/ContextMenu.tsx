import type { ReactElement } from "react";
// Long-press context menu (Android / non-iOS fallback): long press opens an action-list ChoiceSheet and closes on selection.
// Android has no preview, so `preview` is ignored; short press still triggers `onPress` if provided.
import { Pressable } from "react-native";

import { Sheet } from "../../infra/sheet/Sheet.tsx";
import { useSheet } from "../../infra/sheet/useSheet.ts";
import { ChoiceSheet, type ChoiceOption } from "../choice-sheet/ChoiceSheet.tsx";

export interface ContextMenuAction<K extends string> {
  readonly key: K;
  readonly label: string;
  /** Leading SF Symbol on iOS (Android sheet does not render icons). */
  readonly systemImage?: string;
  readonly tone?: ChoiceOption<K>["tone"];
}

export interface ContextMenuProps<K extends string> {
  readonly title: string;
  readonly actions: ReadonlyArray<ContextMenuAction<K>>;
  readonly onAction: (key: K) => void;
  readonly preview?: ReactElement;
  readonly onPress?: () => void;
  readonly onPressIn?: () => void;
  /** Name of the pressable content for screen readers, when it has no text of its own. */
  readonly accessibilityLabel?: string;
  readonly testID: string;
  readonly children: ReactElement;
}

export function ContextMenu<K extends string>({
  title,
  actions,
  onAction,
  onPress,
  onPressIn,
  accessibilityLabel,
  testID,
  children,
}: ContextMenuProps<K>) {
  const sheet = useSheet<K>();
  const open = async () => {
    const outcome = await sheet.present();
    if (outcome.status === "confirmed") onAction(outcome.value);
  };
  return (
    <>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
        onPressIn={onPressIn}
        onLongPress={() => void open()}
      >
        {children}
      </Pressable>
      <Sheet controller={sheet} testID={`${testID}-native-sheet`}>
        <ChoiceSheet
          title={title}
          options={actions.map((action) => ({
            value: action.key,
            label: action.label,
            ...(action.tone === undefined ? {} : { tone: action.tone }),
          }))}
          testID={testID}
          onSelect={sheet.confirm}
        />
      </Sheet>
    </>
  );
}
