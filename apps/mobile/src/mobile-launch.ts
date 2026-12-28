import { readAddDeviceLink, type AddDeviceCode } from "@sigo/access/contract";
import { MOBILE_SCHEME } from "@sigo/accounts/contract";
import { readDecisionLink } from "@sigo/bots/contract";
import { z } from "zod";

import { parseInboxLink } from "./inbox/inbox-link.ts";
import { openTerminalLink, type TerminalLink } from "./terminal-link.ts";
import { parseWorkspaceJoinLink } from "./workspaces/workspace-join-link.ts";

export interface MobileExplainerTarget {
  readonly id: string;
  readonly workspaceId?: string | undefined;
  readonly match?: string | undefined;
  readonly review?: true | undefined;
}

const explainerId = z.uuid();

function readExplainerLink(
  input: string,
  service: URL | undefined,
): MobileExplainerTarget | undefined {
  if (!service) return;
  let link: URL;
  try {
    link = new URL(input);
  } catch {
    return;
  }
  const appLink =
    link.protocol === "https:" &&
    link.pathname === "/" &&
    (link.origin === "https://app.sigo.sh" || link.origin === "https://sigo.sh");
  if (!appLink && !(link.protocol === "sigo:" && link.hostname === "explainers")) return;
  const origins = link.searchParams.getAll("service");
  if (origins.length > 0 && (origins.length !== 1 || origins[0] !== service.origin)) return;
  const shared = link.searchParams.get("sharedExplainer");
  const parsed = explainerId.safeParse(shared ?? link.searchParams.get("explainers"));
  if (!parsed.success) return;
  if (shared === null) return { id: parsed.data };
  const workspaceId = link.searchParams.get("workspaces");
  if (workspaceId && workspaceId.length <= 256) return { id: parsed.data, workspaceId };
}

export type MobileDestination =
  | ({ kind: "decision" } & NonNullable<ReturnType<typeof readDecisionLink>>)
  | { kind: "inbox" }
  | { kind: "explainer"; target: MobileExplainerTarget }
  | { kind: "pair"; code: AddDeviceCode }
  | { kind: "terminal"; link: TerminalLink }
  /** Sigo was closed while the page of a service was open, so nobody waits for its answer. */
  | { kind: "lost_connector_sign_in" }
  | { kind: "workspace_join"; token: string; source: "invitation" | "link"; service?: URL };

export function readMobileLink(
  input: string,
  service: URL | undefined,
): MobileDestination | undefined {
  const decision = readDecisionLink(input);
  if (decision) return { kind: "decision", ...decision };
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
  const link = openTerminalLink(input, service);
  if (link) return { kind: "terminal", link };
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
