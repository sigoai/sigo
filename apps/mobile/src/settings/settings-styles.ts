import { StyleSheet } from "react-native";

/** Layout values for the mobile Settings sheet and its subpages. */
export const settingsStyles = StyleSheet.create({
  screen: { flex: 1 },
  rowIcon: {
    width: 30,
    height: 30,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  accountBadge: {
    width: 30,
    height: 30,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  accountDot: { width: 12, height: 12, borderRadius: 999 },
  dotBox: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  dot: { width: 9, height: 9, borderRadius: 999 },
});
