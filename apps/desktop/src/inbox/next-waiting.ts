import { type InFrontVm, type NextStopVm, SigoInbox } from "sigo-native";

import { toast } from "../ui/index.ts";
import { showRequest } from "./request-card.ts";

/** Goes to the next thing that waits. The shell client knows which, and opens what has a page. */
export async function openNextWaiting(
  front: InFrontVm,
  openNext: (front: InFrontVm) => Promise<NextStopVm> = (now) => SigoInbox.openNext(now),
): Promise<void> {
  try {
    const stop = await openNext(front);
    if (stop.kind === "device") {
      showRequest({ kind: "device", environmentId: stop.environmentId, id: stop.deviceId });
    }
    if (stop.kind === "operation") {
      showRequest({ kind: "operation", environmentId: stop.environmentId, id: stop.requestId });
    }
  } catch (error) {
    toast({
      title: "Could not open what waits for you",
      description: error instanceof Error ? error.message : "Check its Computer and try again.",
      tone: "danger",
    });
  }
}
