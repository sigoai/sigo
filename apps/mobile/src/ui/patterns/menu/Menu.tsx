// Pull-down menu (Android / non-iOS fallback): tapping the trigger opens ChoiceSheet and closes on selection;
// onSelect fires only after the native sheet finishes dismissing (so callbacks can safely open another sheet).
// Keep the trigger purely visual; do not nest another Pressable inside it.
import type { ReactElement } from "react";
import { Pressable } from "react-native";

import { Sheet } from "../../infra/sheet/Sheet.tsx";
import { useSheet } from "../../infra/sheet/useSheet.ts";
import { ChoiceSheet, type ChoiceOption } from "../choice-sheet/ChoiceSheet.tsx";

/** Menu item: label only -- system menu rows cannot fit ChoiceSheet-style descriptions. */
export type MenuOption<T extends string> = Pick<ChoiceOption<T>, "value" | "label" | "testID">;

export interface MenuProps<T extends string> {
  readonly title: string;
  readonly options: ReadonlyArray<MenuOption<T>>;
  /** Selected value; omit for a command menu (no checkmark). */
  readonly value?: T;
  readonly onSelect: (value: T) => void;
  readonly testID: string;
  readonly accessibilityLabel?: string;
  readonly children: ReactElement;
}

export function Menu<T extends string>({
  title,
  options,
  value,
  onSelect,
  testID,
  accessibilityLabel,
  children,
}: MenuProps<T>) {
  const sheet = useSheet<T>();
  const open = async () => {
    const outcome = await sheet.present();
    if (outcome.status === "confirmed") onSelect(outcome.value);
  };
  return (
    <>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPress={() => void open()}
      >
        {children}
      </Pressable>
      <Sheet controller={sheet} testID={`${testID}-native-sheet`}>
        <ChoiceSheet
          title={title}
          options={options}
          {...(value !== undefined && { value })}
          testID={testID}
          onSelect={sheet.confirm}
        />
      </Sheet>
    </>
  );
}
