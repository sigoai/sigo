import { readLarkInput } from "@sigo/workspaces/contract";

import { pageOrigin } from "./page-location.ts";
import { isOfficial, officialService } from "./service-choice.ts";

// The sign-in link ends in the Workspace address set in General, as in `sigo.sh/lark/acme`.

const PATH = "/lark/";

export const larkUrlProblem =
  "Check the Workspace URL in Workspace settings > General or ask the Owner for the sign-in link.";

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

export function readLarkUrl(service: URL, input: string) {
  return readLarkInput(input, service, pageOrigin(), officialService);
}
