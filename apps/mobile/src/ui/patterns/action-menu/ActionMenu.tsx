// Action pull-down menu (Android / non-iOS fallback): tapping the trigger opens an action list ChoiceSheet,
// with no selected value and no icons; onAction fires after native dismissal finishes.
import type { ReactElement } from "react";
import { Pressable } from "react-native";

import { Sheet } from "../../infra/sheet/Sheet.tsx";
import { useSheet } from "../../infra/sheet/useSheet.ts";
import { ChoiceSheet } from "../choice-sheet/ChoiceSheet.tsx";

export interface ActionMenuAction<K extends string> {
  readonly key: K;
  readonly label: string;
  /** Leading SF Symbol on iOS (not rendered in Android sheet); public Sigo API accepts string names. */
  readonly systemImage?: string;
  /** `destructive` = destructive action. */
  readonly tone?: "destructive";
}

export interface ActionMenuProps<K extends string> {
  readonly title: string;
  readonly actions: ReadonlyArray<ActionMenuAction<K>>;
  readonly onAction: (key: K) => void;
  readonly testID: string;
  readonly accessibilityLabel?: string;
  readonly children: ReactElement;
}

export function ActionMenu<K extends string>({
  title,
  actions,
  onAction,
  testID,
  accessibilityLabel,
  children,
}: ActionMenuProps<K>) {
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
        onPress={() => void open()}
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
