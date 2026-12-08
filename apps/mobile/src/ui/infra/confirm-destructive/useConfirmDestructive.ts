// Destructive action confirmation gate: iOS system action sheet (message + destructive button + separate cancel); Android system Alert.
// Invokes the callback only on confirmation; cancel / backdrop tap never triggers it. All irreversible delete actions must use this.
import { ActionSheetIOS, Alert, Platform } from "react-native";

import { useResolvedTheme } from "../../../platform/theme/themeState.ts";

export interface ConfirmDestructiveRequest {
  /** Explanation sentence: what it does, what else gets deleted, and whether it can be undone. */
  readonly message: string;
  /** Optional title (bold header line in iOS action sheet). */
  readonly title?: string;
  /** Destructive confirm button label (verb + object). */
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
  /** Optional second destructive option placed after confirm and before cancel, also styled destructive. */
  readonly alternative?: { readonly label: string; readonly onPress: () => void };
  /** Cancel button label, defaults to "Cancel". */
  readonly cancelLabel?: string;
}

export function useConfirmDestructive(): (request: ConfirmDestructiveRequest) => void {
  const theme = useResolvedTheme();
  return ({ message, title, confirmLabel, onConfirm, alternative, cancelLabel = "Cancel" }) => {
    if (Platform.OS === "ios") {
      const options =
        alternative === undefined
          ? [confirmLabel, cancelLabel]
          : [confirmLabel, alternative.label, cancelLabel];
      ActionSheetIOS.showActionSheetWithOptions(
        {
          ...(title === undefined ? {} : { title }),
          message,
          options,
          destructiveButtonIndex: alternative === undefined ? 0 : [0, 1],
          cancelButtonIndex: options.length - 1,
          userInterfaceStyle: theme,
        },
        (index) => {
          if (index === 0) onConfirm();
          else if (index === 1 && alternative !== undefined) alternative.onPress();
        },
      );
      return;
    }
    Alert.alert(title ?? confirmLabel, message, [
      { text: cancelLabel, style: "cancel" },
      { text: confirmLabel, style: "destructive", onPress: onConfirm },
      ...(alternative === undefined
        ? []
        : [
            {
              text: alternative.label,
              style: "destructive" as const,
              onPress: alternative.onPress,
            },
          ]),
    ]);
  };
}
