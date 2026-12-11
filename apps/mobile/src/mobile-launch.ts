import { readAddDeviceLink, type AddDeviceCode } from "@sigo/access/contract";

import { parseInboxLink } from "./inbox/inbox-link.ts";
import { parseWorkspaceJoinLink } from "./spaces/space-join-link.ts";
import { openTerminalLink, type TerminalLink } from "./terminal-link.ts";

export type MobileDestination =
  | { kind: "inbox" }
  | { kind: "pair"; code: AddDeviceCode }
  | { kind: "terminal"; link: TerminalLink }
  | { kind: "space_join"; token: string; source: "invitation" | "link"; service?: URL };

export function readMobileLink(
  input: string,
  service: URL | undefined,
): MobileDestination | undefined {
  if (parseInboxLink(input) !== null) return { kind: "inbox" };
  const spaceJoin = parseWorkspaceJoinLink(input);
  if (spaceJoin) {
    return {
      kind: "space_join",
      token: spaceJoin.token,
      source: spaceJoin.source,
      ...(spaceJoin.service !== undefined && { service: spaceJoin.service }),
    };
  }
  const code = readAddDeviceLink(input);
  if (code) return { kind: "pair", code };
  const link = openTerminalLink(input, service);
  if (link) return { kind: "terminal", link };
}

export function resolveMobileLaunch(
  url: string | null,
  notification: boolean,
  service: URL | undefined,
  lastTerminal: string | null,
): { destination: MobileDestination | undefined; fromLink: boolean } {
  if (url && !notification) {
    return { destination: readMobileLink(url, service), fromLink: true };
  }
  const link = lastTerminal ? openTerminalLink(lastTerminal, service) : undefined;
  return { destination: link ? { kind: "terminal", link } : undefined, fromLink: false };
}
