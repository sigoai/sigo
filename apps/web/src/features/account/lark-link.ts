import { pageOrigin } from "./page-location.ts";
import { isOfficial } from "./service-choice.ts";

// The sign-in link of a Workspace: `sigo.sh/lark/acme`. People know it as the Workspace name after a fixed
// start. Code calls that last part the Workspace address.

const PATH = "/lark/";

/** The fixed start of every sign-in link on this site, without the scheme. */
export function larkLinkStart(): string {
  return new URL(pageOrigin()).host + PATH;
}

export function larkLink(service: URL, address: string): string {
  const url = new URL(PATH + address, pageOrigin());
  if (!isOfficial(service)) url.searchParams.set("service", service.origin);
  return url.href;
}

/** The link as the homepage of the company's own app: these parameters make Lark open the system browser. */
export function larkWorkplaceLink(service: URL, address: string): string {
  const url = new URL(larkLink(service, address));
  url.searchParams.set("lk_jump_to_browser", "true");
  url.searchParams.set("lk_mobile_jump_to_browser", "true");
  return url.href;
}

/** What someone types or pastes, in the form it has in the link. Other scripts stay visible as typed. */
export function typedLarkName(text: string): string {
  const name = /\/lark\/([^/?#\s]+)/.exec(text)?.[1] ?? text;
  return name.trimStart().toLowerCase().replaceAll(/\s+/g, "-");
}
