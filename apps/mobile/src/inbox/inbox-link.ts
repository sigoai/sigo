// Deep links to open Inbox: used when tapping a lock-screen Live Activity (Widget's widgetURL). Matches
// inboxURL and inboxNeedsYouURL in plugins/live-activity/SigoLiveActivityWidget.swift.
export const INBOX_LINK = "sigo://inbox";
export const INBOX_NEEDS_YOU_LINK = "sigo://inbox?group=attention";

export interface ParsedInboxLink {
  readonly group?: "attention" | undefined;
}

/** Parse a `sigo://inbox` or `sigo://inbox?group=attention` deep link; returns null for all other URLs. */
export function parseInboxLink(input: string): ParsedInboxLink | null {
  try {
    const url = new URL(input);
    if (url.protocol !== "sigo:" || url.host !== "inbox") return null;
    if (url.pathname !== "" && url.pathname !== "/") return null;
    if (!url.search) return {};
    const keys = [...url.searchParams.keys()];
    if (keys.length === 1 && url.searchParams.get("group") === "attention") {
      return { group: "attention" };
    }
    return null;
  } catch {
    return null;
  }
}

export function isInboxLink(input: string): boolean {
  const parsed = parseInboxLink(input);
  return parsed !== null && parsed.group === undefined;
}

export function isInboxNeedsYouLink(input: string): boolean {
  return parseInboxLink(input)?.group === "attention";
}
