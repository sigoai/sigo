import { buildPageAddress, type Page } from "../../packages/commands/src/index.ts";

/** The link to a page of the Web app at `site`. It names the Service, which is not the one of that site. */
export function pageUrl(site: string | URL, service: { readonly origin: URL }, page: Page): string {
  return new URL(buildPageAddress({ ...page, service: service.origin.origin }), site).href;
}

/** The last part of the path, where an address names a Task, a Document or a Project. */
export function pageReference(url: string): string {
  return decodeURIComponent(new URL(url).pathname.split("/").at(-1) ?? "");
}

/** The link to another Task of the Workspace at `payments`, on the site and Service of `current`. */
export function paymentsTaskUrl(current: string, taskId: string, comment?: string): string {
  const service = new URL(current).searchParams.get("service") ?? undefined;
  const page: Page = { kind: "task", address: "payments", taskId, comment, service };
  return new URL(buildPageAddress(page), current).href;
}
