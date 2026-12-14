// Live presence color tokens (decision 0077): one color per remote person in a live editor.
import {
  presence,
  same,
  type ColorToken,
  type PresenceColorTokenName,
} from "./semantic-helpers.ts";

export const PRESENCE_TOKENS: Readonly<Record<PresenceColorTokenName, ColorToken>> = {
  // -- Live presence (decision 0077): remote people's carets, selections, and avatar rings; assigned in join order and reused after four --
  "line-presence-1": presence("purple", "#C084FC", "#7E22CE"),
  "line-presence-2": presence("teal", "#2DD4BF", "#0F766E"),
  "line-presence-3": presence("pink", "#F472B6", "#BE185D"),
  "line-presence-4": presence("sky", "#38BDF8", "#0369A1"),
  "fg-on-presence": {
    usage: "Name tag text on a line-presence-* fill.",
    avoid: "Not on any fill other than line-presence-*.",
    values: same("#0B0B0D", "#FFFFFF"),
    contrast: {
      on: ["line-presence-1", "line-presence-2", "line-presence-3", "line-presence-4"],
      role: "text",
    },
  },
};
