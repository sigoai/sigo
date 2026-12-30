import { StyleSheet } from "react-native";

/** Layout values for the new-Bot sheet and modal. */
export const newBotSheetStyles = StyleSheet.create({
  fill: { flex: 1 },
  grabberRow: { alignItems: "center", paddingTop: 8, paddingBottom: 2 },
  grabber: { width: 36, height: 5, borderRadius: 999 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 8,
  },
  closeButton: {
    width: 30,
    height: 30,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  body: { gap: 20, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 24 },
  avatarWrap: { position: "relative", flexShrink: 0 },
  avatarSwapButton: {
    position: "absolute",
    right: -4,
    bottom: -4,
    width: 24,
    height: 24,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  runtimeCard: { gap: 3, borderRadius: 16 },
  runtimeCardSelected: { borderWidth: 2, paddingHorizontal: 14, paddingVertical: 12 },
  runtimeCardUnselected: { borderWidth: 0, paddingHorizontal: 16, paddingVertical: 14 },
  footer: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 20 },
});
