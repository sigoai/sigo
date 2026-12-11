import { readAddDeviceLink, type AddDeviceCode } from "@sigo/access/contract";

import { parseInboxLink } from "./inbox/inbox-link.ts";
import { openTerminalLink, type TerminalLink } from "./terminal-link.ts";
import { parseWorkspaceJoinLink } from "./workspaces/workspace-join-link.ts";

export type MobileDestination =
  | { kind: "inbox" }
  | { kind: "pair"; code: AddDeviceCode }
  | { kind: "terminal"; link: TerminalLink }
  | { kind: "workspace_join"; token: string; source: "invitation" | "link"; service?: URL };

export function readMobileLink(
  input: string,
  service: URL | undefined,
): MobileDestination | undefined {
  if (parseInboxLink(input) !== null) return { kind: "inbox" };
  const workspaceJoin = parseWorkspaceJoinLink(input);
  if (workspaceJoin) {
    return {
      kind: "workspace_join",
      token: workspaceJoin.token,
      source: workspaceJoin.source,
      ...(workspaceJoin.service !== undefined && { service: workspaceJoin.service }),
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
