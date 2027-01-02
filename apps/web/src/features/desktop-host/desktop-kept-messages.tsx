import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { accountEnvironmentsQuery } from "../account/account-session.ts";
import {
  computersWithKeptMessages,
  countKeptMessages,
  watchKeptMessages,
} from "../bots/bot-outgoing-storage.ts";
import { useKeptMessages } from "../bots/use-kept-messages.ts";
import { desktopEnvironmentSession } from "./desktop-environment-session.ts";
import type { DesktopHost } from "./desktop-host.ts";

const countOf = (service: URL | undefined) => (service ? countKeptMessages(service.origin) : 0);

/**
 * The messages that only this Mac has (decision 0277). They are sent whatever page is in front. Native has to know how
 * many there are: signing out in its menu deletes them, and they have it open this page at the next start.
 */
export function DesktopKeptMessages({ desktopHost }: { readonly desktopHost: DesktopHost }) {
  const { client, serviceOrigin: service } = desktopHost;
  const [count, setCount] = useState(() => countOf(service));
  useEffect(() => watchKeptMessages(() => setCount(countOf(service))), [service]);
  useEffect(() => client.reportKeptMessages(count), [client, count]);
  return service && count > 0 ? <Sender service={service} desktopHost={desktopHost} /> : null;
}

function Sender({
  service,
  desktopHost,
}: {
  readonly service: URL;
  readonly desktopHost: DesktopHost;
}) {
  const { data, refetch } = useQuery({
    ...accountEnvironmentsQuery(service, desktopHost),
    // The page is mostly behind the terminals, and has to notice there that a computer is back.
    refetchIntervalInBackground: true,
  });
  const { client } = desktopHost;
  useEffect(() => client.onSendKeptMessages(() => void refetch()), [client, refetch]);
  const listed = data?.environments ?? [];
  // This computer can be in no account. A try wakes nothing, and ends at once while its daemon is gone.
  const own = data
    ? computersWithKeptMessages(service.origin).filter((id) => !listed.some((it) => it.id === id))
    : [];
  useKeptMessages(desktopEnvironmentSession(service, listed[0]?.id ?? own[0] ?? ""), [
    ...listed,
    ...own.map((id) => ({ id, online: true })),
  ]);
  return null;
}
