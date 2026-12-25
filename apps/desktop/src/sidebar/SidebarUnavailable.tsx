import { type Accessor, Text, View } from "nsh";
import type { SidebarBotsSliceVm } from "sigo-native";

import { CapsuleButton } from "../ui/index.ts";

export interface SidebarUnavailableProps {
  readonly testID: string;
  readonly feature: string;
  readonly problem: Accessor<SidebarBotsSliceVm["problem"] | undefined>;
  readonly onRetry: () => void;
  /** Settings of this computer list what does not fit and copy the command that fixes it. */
  readonly onOpenSettings: () => void;
}

/**
 * A feature of this computer does not work while its terminals do (ADR-0095): says so where the
 * feature is, with the one step to take from here.
 */
export function SidebarUnavailable(props: SidebarUnavailableProps) {
  return () => {
    const problem = props.problem();
    if (!problem) return null;
    const needsFix = problem === "needsFix";
    return (
      <View
        testID={props.testID}
        role="status"
        accessibilityLabel={`${props.feature} unavailable`}
        class="shrink-0 flex-col pl-[9px] pr-1 pt-0.5 pb-1"
      >
        <View class="min-h-[28px] flex-row items-center gap-2">
          <Text class="flex-1 min-w-0 text-(--text-body-sm) text-fg-muted select-none truncate">
            {`${props.feature} unavailable`}
          </Text>
          <CapsuleButton
            testID={`${props.testID}-action`}
            tone="filled"
            label={needsFix ? "Open Settings" : "Try again"}
            onPress={needsFix ? props.onOpenSettings : props.onRetry}
          />
        </View>
        {problem === "needsUpdate" ? (
          <Text class="text-(--text-label) text-fg-muted">
            Update Sigo on this computer to use them.
          </Text>
        ) : null}
      </View>
    );
  };
}
