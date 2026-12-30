// The button in the place of Back beside the list (rule T12): it hides the list, or brings it back.
import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { Platform, Pressable, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { accountInboxesStore } from "../inbox/account-inboxes-store.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { waitingBesides } from "../terminal-next.tsx";

const SIZE = Platform.OS === "android" ? 48 : 44;
/** The bar of iOS keeps 16 free before its first view; the button has its own room around the picture. */
const PULL = Platform.OS === "android" ? 0 : -12;

export function ListButton({
  listHidden,
  current,
  onPress,
}: {
  readonly listHidden: boolean;
  /** The terminal that is open: the person already sees that one wait. */
  readonly current: TerminalReference | undefined;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  const waiting = useStore(
    accountInboxesStore,
    (inboxes) => waitingBesides(inboxes, current).length,
  );
  const calls = listHidden && waiting > 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        listHidden ? `Show the list${calls ? `, ${waiting} more need you` : ""}` : "Hide the list"
      }
      onPress={onPress}
      className="items-center justify-center rounded-full active:opacity-60"
      style={{ width: SIZE, height: SIZE, marginLeft: PULL }}
      testID="split-list-button"
    >
      <Svg accessible={false} width={22} height={22} viewBox="0 0 24 24" fill="none">
        <Path
          d="M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9.5 5v14"
          stroke={colors.fg}
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
      {calls && (
        <View className="absolute right-[7px] top-[8px] h-[9px] w-[9px] rounded-full bg-status-attention" />
      )}
    </Pressable>
  );
}
