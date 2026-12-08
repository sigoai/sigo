// Actions shown in the message context menu (`retry` lives in the status row below the bubble instead).
import type { ChatAction } from "./chatTypes.ts";

export const CHAT_MENU_ACTIONS: readonly ChatAction[] = [
  "copy",
  "reply",
  "react",
  "edit",
  "remove",
  "report",
  "report-author",
  "discard",
  "pin",
  "moderate",
  "save-skill",
];

export function hasMenuActions(actions: readonly ChatAction[]): boolean {
  return actions.some((action) => CHAT_MENU_ACTIONS.includes(action));
}
