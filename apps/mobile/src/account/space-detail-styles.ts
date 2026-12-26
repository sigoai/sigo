import { StyleSheet } from "react-native";

/** Layout values for the Space detail screen (decision 0202). */
export const spaceDetailStyles = StyleSheet.create({
  barTitles: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  barTitleBox: { maxWidth: 240 },
  inlineHeader: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
    gap: 6,
  },
  inlineBack: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "flex-start",
  },
  inlineTitleGroup: { gap: 2, paddingHorizontal: 4 },
  notices: { paddingHorizontal: 16, paddingTop: 12, gap: 10 },
  padded: { paddingHorizontal: 16 },
  list: { paddingHorizontal: 16, paddingTop: 12 },
});
