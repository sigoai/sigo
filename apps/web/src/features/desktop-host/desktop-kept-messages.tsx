import { useEffect, useState } from "react";

import { countKeptMessages, watchKeptMessages } from "../bots/bot-outgoing-storage.ts";
import type { DesktopHost } from "./desktop-host.ts";

const countOf = (service: URL | undefined) => (service ? countKeptMessages(service.origin) : 0);

/**
 * What native has to know of the messages that only this page keeps: signing out in its menu deletes them (decision
 * 0272).
 */
export function DesktopKeptMessages({ desktopHost }: { readonly desktopHost: DesktopHost }) {
  const { client, serviceOrigin: service } = desktopHost;
  const [count, setCount] = useState(() => countOf(service));
  useEffect(() => watchKeptMessages(() => setCount(countOf(service))), [service]);
  useEffect(() => client.reportKeptMessages(count), [client, count]);
  return null;
}
