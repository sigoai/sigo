import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { onlineManager } from "@tanstack/react-query";

import type { MessageWait } from "../contract.ts";

const COMPUTER: MessageWait = { kind: "computer" };
const CONNECTION: MessageWait = { kind: "connection" };
const CLOUD_TIME: MessageWait = { kind: "cloud_time" };

/** A browser that opened the page while it was offline gets no event for it. A phone has no `onLine`. */
const isOnline = () =>
  onlineManager.isOnline() &&
  (typeof navigator === "undefined" || !("onLine" in navigator) || navigator.onLine);

const deviceOnline = createStore(isOnline);
onlineManager.subscribe(() => deviceOnline.setState(isOnline(), true));

/** What keeps a message on this device while the computer of the Bot cannot be reached. */
export function useMessageWait(cloudTimeUsedUp: boolean): MessageWait {
  const online = useStore(deviceOnline, (value) => value);
  if (!online) return CONNECTION;
  return cloudTimeUsedUp ? CLOUD_TIME : COMPUTER;
}
