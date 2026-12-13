import { StyleSheet } from "react-native";

/** Layout values for the Spaces list rows and cards (IOSSpaces). */
export const spaceListStyles = StyleSheet.create({
  sectionBody: { gap: 10 },
  cardStack: { gap: 10 },
  primaryRow: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
  },
  primaryText: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
  },
  nestedRow: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingLeft: 24,
    paddingRight: 16,
  },
  nestedText: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 7,
  },
  pressed: { opacity: 0.65 },
});
