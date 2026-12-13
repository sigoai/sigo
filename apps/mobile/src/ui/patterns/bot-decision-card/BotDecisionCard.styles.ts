import { StyleSheet } from "react-native";

import { MIN_HIT_TARGET } from "../../foundation/hitTarget.ts";

/** Layout values for the Bot DecisionCard and its evidence and action rows. */
export const botDecisionCardStyles = StyleSheet.create({
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
  optionButton: {
    minHeight: MIN_HIT_TARGET,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  fileRow: {
    minHeight: 40,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  linkButton: {
    minHeight: 36,
    justifyContent: "center",
    alignSelf: "flex-start",
  },
  centerAction: {
    minHeight: MIN_HIT_TARGET,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  dimmed: { opacity: 0.55 },
  quote: { borderLeftWidth: 2, paddingLeft: 12, paddingVertical: 2 },
});
