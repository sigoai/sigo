import { StyleSheet } from "react-native";

export const quickReplyStyles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1, paddingTop: 36, paddingHorizontal: 12, paddingBottom: 24, gap: 12 },
  /** Right-pane inline layout: centered width-capped card followed by menu and close button. */
  inline: {
    width: "100%",
    maxWidth: 640,
    alignSelf: "center",
    paddingTop: 24,
    paddingHorizontal: 20,
    paddingBottom: 24,
    gap: 12,
  },
  card: { borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  header: { flexDirection: "row", alignItems: "center", gap: 10, padding: 16, paddingBottom: 10 },
  dot: { width: 8, height: 8, borderRadius: 999 },
  heading: { flex: 1, minWidth: 0 },
  inset: { paddingHorizontal: 12, paddingBottom: 12 },
  tail: {
    marginHorizontal: 12,
    marginBottom: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    overflow: "hidden",
  },
  menu: {
    width: 272,
    maxWidth: "100%",
    paddingVertical: 6,
    borderRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  separator: { height: StyleSheet.hairlineWidth, marginVertical: 6, marginHorizontal: 18 },
  menuRow: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 12,
    paddingHorizontal: 18,
  },
  menuRowAndroid: { minHeight: 48 },
});
