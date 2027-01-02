import { useEffect, useSyncExternalStore } from "react";

import { countKeptMessages, watchKeptMessages } from "../bots/bot-outgoing-storage.ts";
import type { DesktopHost } from "./desktop-host.ts";

/**
 * What native has to know of the messages that only this page keeps: signing out in its menu deletes them (decision
 * 0272).
 */
export function DesktopKeptMessages({ desktopHost }: { readonly desktopHost: DesktopHost }) {
  const origin = desktopHost.serviceOrigin?.origin;
  const count = useSyncExternalStore(watchKeptMessages, () =>
    origin === undefined ? 0 : countKeptMessages(origin),
  );
  useEffect(() => desktopHost.reportKeptMessages(count), [desktopHost, count]);
  return null;
}
