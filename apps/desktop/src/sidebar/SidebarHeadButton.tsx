import { View } from "nsh";

import { AttentionDot, IconButton, type IconName, Tooltip } from "../ui/index.ts";

/**
 * The line over a list of the sidebar: its name, then one button. The list starts farther below it
 * than rows are from each other (decision 0254).
 */
export const SIDEBAR_HEAD = "h-[26px] mb-[5px] shrink-0 pl-[9px] pr-1 flex-row items-center";
export const SIDEBAR_HEAD_NAME = "text-(--text-label) font-semibold text-fg-muted select-none";

export function SidebarHeadButton(props: {
  readonly testID: string;
  readonly icon: IconName;
  readonly label: string;
  /** What the red dot on the button says; empty without one. */
  readonly dot?: string;
  readonly onPress: () => void;
}) {
  const says = () => [props.label, props.dot].filter(Boolean).join(", ");
  return (
    <View class="relative shrink-0">
      <IconButton
        testID={props.testID}
        icon={props.icon}
        size="sm"
        iconSize="sm"
        tone="subtle"
        accessibilityLabel={says()}
        tooltip={<Tooltip>{says}</Tooltip>}
        onPress={props.onPress}
      />
      {() =>
        props.dot ? (
          <AttentionDot
            testID={`${props.testID}-dot`}
            accessibilityLabel={props.dot}
            class="absolute top-0.5 right-0.5"
          />
        ) : null
      }
    </View>
  );
}
