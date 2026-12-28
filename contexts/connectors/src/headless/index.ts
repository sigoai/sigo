import {
  CONNECTION_GRANT_LEVELS,
  type ConnectionGrantLevel,
  type ConnectionKind,
} from "../contract.ts";

export * from "../contract.ts";

/** The levels a Bot can have on a connection. Every tool of an added server asks each time. */
export function grantLevelsOf(kind: ConnectionKind): readonly ConnectionGrantLevel[] {
  return kind === "owner_added" ? ["off", "write"] : CONNECTION_GRANT_LEVELS;
}

/** What a Bot may do with a connection, as the owner reads it (decision 0218). */
export function formatGrantLevelLabel(level: ConnectionGrantLevel): string {
  switch (level) {
    case "off":
      return "Off";
    case "read":
      return "Read only";
    case "write":
      return "Read and write";
  }
}

export * from "./browser-sign-in.ts";
export * from "./catalog-list.ts";
export * from "./connection-list.ts";
export * from "./device-sign-in.ts";
export * from "./disconnect.ts";
export { ChangeUnconfirmed, completeSignIn } from "./lost-replies.ts";
export * from "./queries.ts";
export * from "./server-review.ts";
export * from "./server-tools.ts";
export * from "./tool-reading.ts";
export * from "./words.ts";
