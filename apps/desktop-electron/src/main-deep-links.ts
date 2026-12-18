import { DESKTOP_PROTOCOL } from "@sigo/accounts/contract";

// Deep links (sign-in callbacks) and second launches are handed to the running instance; macOS open-url may arrive before ready, so queue them.
const deepLinks: string[] = [];
let deliverDeepLink: ((url: string) => void) | undefined;

export function receiveDeepLink(url: string) {
  if (deliverDeepLink) deliverDeepLink(url);
  else deepLinks.push(url);
}

export function findDeepLink(argv: readonly string[]) {
  return argv.find((arg) => arg.startsWith(DESKTOP_PROTOCOL + ":"));
}

export function setDeepLinkHandler(handler: (url: string) => void): void {
  deliverDeepLink = handler;
  for (const url of deepLinks.splice(0)) handler(url);
}

export function queueDeepLink(url: string | undefined): void {
  if (url) deepLinks.push(url);
}
