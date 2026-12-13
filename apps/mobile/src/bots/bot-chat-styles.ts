import { StyleSheet } from "react-native";

/** Layout values for the Bot chat screen, timeline rows, and composer (IOSBotChat). */
export const botChatStyles = StyleSheet.create({
  nameCapsule: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 10,
    paddingRight: 14,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
  },
  inputPill: {
    minHeight: 44,
    borderRadius: 22,
  },
  recordingBar: {
    flex: 1,
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    borderRadius: 22,
    borderWidth: 2,
  },
  waveBar: {
    width: 3,
    borderRadius: 2,
  },
  roundButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  tabletHomeColumn: {
    width: 320,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  separatorLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
  starterPill: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 18,
  },
});
