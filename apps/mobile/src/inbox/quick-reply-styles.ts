import { StyleSheet } from "react-native";

export const quickReplyStyles = StyleSheet.create({
  fill: { flex: 1 },
  /** The menu is in the middle of the page; what is around it closes it. */
  scroll: {
    flexGrow: 1,
    justifyContent: "center",
    gap: 10,
    width: "100%",
    maxWidth: 480,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingVertical: 34,
  },
  menu: { alignSelf: "flex-start", width: 272, maxWidth: "100%" },
  menuWide: { width: "100%" },
});
