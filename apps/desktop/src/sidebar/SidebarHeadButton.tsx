import { IconButton, type IconName, Tooltip } from "../ui/index.ts";

/** The line over a list of the sidebar: its name, then one button. */
export const SIDEBAR_HEAD = "h-[26px] shrink-0 pl-[9px] pr-1 flex-row items-center";
export const SIDEBAR_HEAD_NAME = "text-(--text-label) font-semibold text-fg-muted select-none";

export function SidebarHeadButton(props: {
  readonly testID: string;
  readonly icon: IconName;
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <IconButton
      testID={props.testID}
      icon={props.icon}
      size="sm"
      iconSize="sm"
      tone="subtle"
      accessibilityLabel={props.label}
      tooltip={<Tooltip>{() => props.label}</Tooltip>}
      onPress={props.onPress}
    />
  );
}
