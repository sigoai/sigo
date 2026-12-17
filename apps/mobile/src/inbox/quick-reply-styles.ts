import { StyleSheet } from "react-native";

import { MIN_HIT_TARGET } from "../ui/index.ts";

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
  inset: { paddingHorizontal: 12 },
  tail: {
    marginHorizontal: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    overflow: "hidden",
  },
  keys: { paddingTop: 12, paddingHorizontal: 12 },
  keyRow: { flexDirection: "row", gap: 8 },
  key: {
    flex: 1,
    minWidth: MIN_HIT_TARGET,
    minHeight: MIN_HIT_TARGET,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  dim: { opacity: 0.5 },
  compose: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 46,
    marginTop: 10,
    marginHorizontal: 12,
    paddingLeft: 14,
    paddingRight: 4,
    borderRadius: 23,
  },
  send: {
    width: 38,
    height: 38,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  input: { flex: 1, minWidth: 0, paddingVertical: 8 },
  note: { marginTop: 8, marginHorizontal: 16, marginBottom: 14 },
  menu: { width: 250, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  menuRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
  },
});
