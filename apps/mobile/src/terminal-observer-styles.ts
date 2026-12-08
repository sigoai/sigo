import { StyleSheet } from "react-native";

// Layout styles for the terminal screen (extracted from terminal-observer.tsx; imported only by the component).
export const terminalObserverStyles = StyleSheet.create({
  observer: { flex: 1 },
  /** Terminal canvas fills remaining height between header, notice, and input bar; oversized terminals scroll internally without pushing the input bar off-screen. */
  terminalFrame: { flex: 1 },
  terminalPane: { flex: 1 },
  /** Preserve last frame on disconnect: dim the last screen while keeping real terminal content. */
  frameScrim: { opacity: 0.55 },
  /** Disconnected: draft stays visible, composer is dimmed and sending is disabled. */
  dimmedComposer: { opacity: 0.6 },
  emptyFrame: { justifyContent: "center" },
  /** Landscape + keyboard: show only "More" so the title area takes no vertical space. */
  compactHeader: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: 16,
  },
  alertRow: { paddingHorizontal: 16, paddingVertical: 4 },
  hint: { paddingHorizontal: 16, paddingBottom: 4 },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  textPanel: { paddingTop: 8 },
  textContent: { padding: 16 },
});
