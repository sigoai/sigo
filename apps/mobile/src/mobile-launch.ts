import { readAddDeviceLink, type AddDeviceCode } from "@sigo/access/contract";
import { MOBILE_SCHEME } from "@sigo/accounts/contract";
import { readBotPlaceLink } from "@sigo/bots/contract";
import { z } from "zod";

import { parseInboxLink } from "./inbox/inbox-link.ts";
import { readServicePage } from "./page-links.ts";
import { readWorkbenchLink, type TerminalLink } from "./terminal-link.ts";
import { parseWorkspaceJoinLink } from "./workspaces/workspace-join-link.ts";

export interface MobileExplainerTarget {
  readonly id: string;
  readonly workspaceId?: string | undefined;
  readonly match?: string | undefined;
  readonly review?: true | undefined;
}

/** An Explainer that a link names by the address of its Workspace. The reader finds the Workspace. */
export interface MobileExplainerLink {
  readonly id: string;
  readonly address: string;
}

export type MobileExplainerPlace = MobileExplainerTarget | MobileExplainerLink;

const explainerId = z.uuid();

function readExplainerLink(
  input: string,
  service: URL | undefined,
): MobileExplainerPlace | undefined {
  const page = service && readServicePage(input, service);
  if (page?.kind !== "explainer" && page?.kind !== "sharedExplainer") return;
  const id = explainerId.safeParse(page.explainerId).data;
  if (!id) return;
  return page.kind === "explainer" ? { id } : { id, address: page.address };
}

export type MobileDestination =
  | ({ kind: "bot" } & NonNullable<ReturnType<typeof readBotPlaceLink>>)
  | { kind: "inbox" }
  | { kind: "explainer"; target: MobileExplainerPlace }
  | { kind: "pair"; code: AddDeviceCode }
  | { kind: "terminal"; link: TerminalLink }
  | { kind: "computer"; environmentId: string }
  /** Sigo was closed while the page of a service was open, so nobody waits for its answer. */
  | { kind: "lost_connector_sign_in" }
  | { kind: "workspace_join"; token: string; source: "invitation" | "link"; service?: URL };

export function readMobileLink(
  input: string,
  service: URL | undefined,
): MobileDestination | undefined {
  const bot = readBotPlaceLink(input);
  if (bot) return { kind: "bot", ...bot };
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
  const explainer = readExplainerLink(input, service);
  if (explainer) return { kind: "explainer", target: explainer };
  const code = readAddDeviceLink(input);
  if (code) return { kind: "pair", code };
  return readWorkbenchLink(input, service);
}

export function resolveMobileLaunch(
  url: string | null,
  notification: boolean,
  service: URL | undefined,
): { destination: MobileDestination | undefined; fromLink: boolean } {
  if (url && !notification) {
    // While Sigo runs, the sign-in itself takes this address.
    if (url.startsWith(`${MOBILE_SCHEME}://oauth/callback`))
      return { destination: { kind: "lost_connector_sign_in" }, fromLink: true };
    return { destination: readMobileLink(url, service), fromLink: true };
  }
  return { destination: undefined, fromLink: false };
}
