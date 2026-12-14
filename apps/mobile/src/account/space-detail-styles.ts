import { StyleSheet } from "react-native";

/** Layout values for the Space detail screen (decision 0061). */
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
  tabList: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 14,
  },
  tabChip: {
    height: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 14,
    borderRadius: 999,
  },
  addBlock: {
    paddingHorizontal: 16,
    paddingTop: 12,
    gap: 8,
  },
  addButton: {
    height: 52,
    borderRadius: 18,
    borderWidth: 1,
    borderStyle: "dashed",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  pressed: { opacity: 0.65 },
});
