import type { UndoToastVm } from "sigo-native";

/** No notice of a close. */
export const HIDDEN_NOTICE: UndoToastVm = {
  visible: false,
  seq: 0,
  variant: "info",
  text: "",
  detail: "",
  canUndo: false,
  terminalIds: [],
};
