import { useEffect, useEffectEvent, useLayoutEffect } from "react";

import { useBrowserAccountSession } from "../account/account-session.ts";
import { useAccountScope } from "../account/account-transport.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { recordLastLocation, type LastLocation } from "./last-location.ts";

/** Only a resolved destination becomes the next starting point. Names and aliases can change. */
export function usePageLocation(title: string | undefined, location?: LastLocation) {
  const { service } = useAccountScope();
  const desktop = useDesktopHost();
  const accountId = useBrowserAccountSession(desktop ? undefined : service).data?.user.id;
  const origin = service?.origin;
  useLayoutEffect(() => {
    if (desktop || !title) return;
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [desktop, title]);
  const identity = JSON.stringify(location);
  const save = useEffectEvent(() => {
    if (!origin || !accountId || !location) return;
    recordLastLocation({ origin, accountId }, location);
  });
  useEffect(() => save(), [origin, accountId, identity]);
}
