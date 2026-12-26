import { useMobilePlatform } from "../../../platform/theme/themeState.ts";

/** What the two platforms draw differently in Chat: Material's sizes and weights on Android (IOSChat, `platform`). */
const LOOK = {
  ios: {
    strong: "font-semibold",
    heavy: "font-bold",
    /** The conversation's own text. */
    reading: "text-title leading-[25px]",
    /** The least height of a row or button. */
    tap: "min-h-[50px]",
    radius: "rounded-[26px]",
    bottomCard: "rounded-[26px]",
    /** The field's one line, and the circle Send and Stop draw in it. */
    field: 50,
    fieldInset: 0,
    circle: 36,
    /** `Try again` beside the line of the commands. */
    commandRetry: "h-[44px]",
  },
  android: {
    strong: "font-medium",
    heavy: "font-normal",
    reading: "text-title",
    tap: "min-h-[48px]",
    radius: "rounded-[24px]",
    bottomCard: "rounded-[28px]",
    field: 56,
    fieldInset: 4,
    circle: 40,
    commandRetry: "h-[48px]",
  },
} as const;

type ChatLook = (typeof LOOK)[keyof typeof LOOK];

export function useChatLook(): ChatLook {
  return LOOK[useMobilePlatform()];
}
