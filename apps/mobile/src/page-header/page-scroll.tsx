import { ScrollView, useWindowDimensions, type ScrollViewProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useListEnd } from "../split/list-foot.ts";
import { usePageHeader } from "./page-header-slot.tsx";

/** The list of a tab page. Something that is alone in it can take `flex-1` and stand in the middle of what is seen. */
export function PageScroll(props: ScrollViewProps) {
  const ios = useMobilePlatform() === "ios";
  const { barInset } = usePageHeader(undefined);
  const { bottom } = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const paddingBottom = useListEnd();
  return (
    <ScrollView
      {...props}
      // iOS lays its bars over the list: content as high as the frame would stand too low, and scroll.
      contentContainerStyle={
        ios
          ? { minHeight: height - barInset - bottom, paddingBottom }
          : { flexGrow: 1, paddingBottom }
      }
    />
  );
}
