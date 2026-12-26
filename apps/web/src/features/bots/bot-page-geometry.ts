import { BOT_HOME_MAX_WIDTH, BOT_HOME_MIN_WIDTH, BOT_PAGE_GAP } from "./bot-panel-store.ts";

/** The conversation is never narrower than this beside Bot home (decision 0203). */
export const MIN_CONVERSATION_WIDTH = 480;
/** From the edge of the page to Bot home while it lies over the conversation. */
const OVER_INSET = BOT_PAGE_GAP * 2;

export type BotPanelPlacement = "beside" | "over";

export interface BotPanelGeometry {
  readonly placement: BotPanelPlacement;
  readonly width: number;
  /** From the right edge of the page to Bot home. */
  readonly inset: number;
  /** The widest that Bot home can be dragged in this placement. */
  readonly maxWidth: number;
}

/** What a page of this width leaves for Bot home beside the conversation. */
function roomBeside(pageWidth: number): number {
  return pageWidth - MIN_CONVERSATION_WIDTH - 3 * BOT_PAGE_GAP;
}

/** Where Bot home goes in a page of this width. A page that was not measured yet has room for both. */
export function botPanelGeometry(
  pageWidth: number | undefined,
  wanted: number,
  /** Keeps the placement while the edge is dragged. */
  held?: BotPanelPlacement,
): BotPanelGeometry {
  const beside = pageWidth === undefined ? Number.POSITIVE_INFINITY : roomBeside(pageWidth);
  const placement = held ?? (wanted <= beside ? "beside" : "over");
  const room =
    placement === "beside" ? beside : (pageWidth ?? Number.POSITIVE_INFINITY) - 2 * OVER_INSET;
  const maxWidth = Math.min(BOT_HOME_MAX_WIDTH, room);
  return {
    placement,
    width: Math.min(wanted, maxWidth),
    inset: placement === "beside" ? BOT_PAGE_GAP : OVER_INSET,
    maxWidth,
  };
}

export function clampBotHomeWidth(width: number, maxWidth: number): number {
  return Math.round(Math.max(BOT_HOME_MIN_WIDTH, Math.min(width, maxWidth)));
}
