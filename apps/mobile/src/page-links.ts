import { officialWebOriginForService } from "@sigo/accounts/contract";
import { buildPageAddress, dropForeignQuery, parsePageAddress, type Page } from "@sigo/commands";

export const WORKBENCH = "sigo://workbench";

/** A link to a page that opens in a browser at `site`. It names the Service unless that is the one of the site. */
export function pageUrl(site: string, service: URL, page: Page): string {
  const own = officialWebOriginForService(service.origin) === site ? service.origin : undefined;
  return site + buildPageAddress({ ...page, service: service.origin }, own);
}

/** A scheme and a host have no case. */
export function isWorkbenchLink(input: string): boolean {
  return input.trim().slice(0, WORKBENCH.length).toLowerCase() === WORKBENCH;
}

/** The page that a link names on `service`. A link to another Service names none. */
export function readServicePage(input: string, service: URL): Page | undefined {
  const raw = input.trim();
  if (isWorkbenchLink(raw)) {
    const page = parsePageAddress(raw.slice(WORKBENCH.length));
    return page.kind !== "unknown" && (page.service ?? service.origin) === service.origin
      ? page
      : undefined;
  }
  let link: URL;
  try {
    link = new URL(raw);
  } catch {
    return;
  }
  // The association of the app also covers the former host of the site.
  const origin = link.origin === "https://app.sigo.sh" ? "https://sigo.sh" : link.origin;
  const own = origin === (officialWebOriginForService(service.origin) ?? service.origin);
  if (!own && origin !== "https://sigo.sh") return;
  const page = parsePageAddress(dropForeignQuery(link.pathname + link.search));
  if (page.kind === "unknown") return;
  // Without a Service, a link means the one of its site.
  return (page.service === undefined ? own : page.service === service.origin) ? page : undefined;
}
