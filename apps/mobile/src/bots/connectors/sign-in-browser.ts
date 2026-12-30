// The browser window of the system over the app (rule T16): it has the sign-ins of the browser and closes by itself.
import { MOBILE_SCHEME } from "@sigo/accounts/contract";
import { parseOAuthCallbackFragment } from "@sigo/connectors/client";
import type { ConnectorCatalogEntry } from "@sigo/connectors/contract";
import type {
  BotConnectionRow,
  BrowserSignInRequest,
  SignInAnswer,
  SignInBrowser,
} from "@sigo/connectors/headless";
import { dismissAuthSession, openAuthSessionAsync } from "expo-web-browser";
import { Linking, Platform } from "react-native";

import { openLink } from "../../platform/open-link.ts";

const RETURN_TO = `${MOBILE_SCHEME}://oauth/callback`;

/** The sign-ins that this app waits for, by the `state` that only it and the computer know. */
const waiting = new Map<string, (answer: SignInAnswer) => void>();

function deliver(url: string) {
  if (!url.startsWith(`${RETURN_TO}#`)) return;
  const answer = parseOAuthCallbackFragment(url.slice(RETURN_TO.length));
  if (answer) waiting.get(answer.state)?.(answer);
}

/** Shows a page of a service. What it answers goes to the sign-in that waits for it. */
export async function openServicePage(url: string): Promise<void> {
  try {
    const result = await openAuthSessionAsync(url, RETURN_TO);
    if (result.type === "success") deliver(result.url);
  } catch {
    // No such window, or the last one is still closing. The browser itself shows the page as well.
    await openLink(url);
  }
}

/** Closes the page once nothing is left to do there. Android has no way to; Sigo comes to the front. */
export function closeServicePage(): void {
  if (Platform.OS === "ios") dismissAuthSession();
}

/** A sign-in from a Bot proposal has a service but no account yet. */
export type SignInRow =
  | BotConnectionRow
  | {
      readonly entry: ConnectorCatalogEntry;
      readonly name: string;
      readonly connection?: undefined;
    };

/** What the page of a service is asked for. Undefined where the first way in is a code or a token. */
export function signInRequestOf(
  { entry, connection }: SignInRow,
  botId: string,
): BrowserSignInRequest | undefined {
  if (entry)
    return entry.signIn[0] === "oauth"
      ? { botId, connectorId: entry.id, reconnectConnectionId: connection?.id }
      : undefined;
  const serverUrl = connection?.serverUrl;
  return serverUrl === undefined ? undefined : { botId, serverUrl };
}

export const SYSTEM_BROWSER: SignInBrowser<BrowserSignInRequest> = {
  returnTo: RETURN_TO,
  open: () => ({ show: ({ authorizeUrl }) => void openServicePage(authorizeUrl) }),
  reopen: ({ authorizeUrl }) => void openServicePage(authorizeUrl),
  awaitAnswer(state, onAnswer) {
    // On Android the page outlives a switch to another app, and its answer comes as a link then.
    const links = Linking.addEventListener("url", ({ url }) => deliver(url));
    const stop = () => {
      waiting.delete(state);
      links.remove();
    };
    waiting.set(state, (answer) => {
      stop();
      onAnswer(answer);
    });
    return stop;
  },
};
