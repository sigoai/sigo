import {
  type InFrontVm,
  type NextStopVm,
  SigoInbox,
  type WaitingSliceVm,
  type WaitingThingVm,
} from "sigo-native";

import { openSettings } from "../settings/index.ts";
import { requestTargetedCommand } from "../shortcuts/index.ts";
import { toast } from "../ui/index.ts";
import { requestKey } from "./inbox-target.ts";

/** Something waits, in any Place. */
export function anythingWaits(waiting: WaitingSliceVm | undefined): boolean {
  const { bots = 0, terminals = 0, workspaces = 0 } = waiting?.counts ?? {};
  return bots > 0 || terminals > 0 || workspaces > 0;
}

/** The new devices that wait to be let in, on any computer. */
export function waitingDevices(
  waiting: WaitingSliceVm | undefined,
): readonly NonNullable<WaitingThingVm["device"]>[] {
  return (waiting?.things ?? []).flatMap(({ device }) => device ?? []);
}

/** Goes to the next thing that waits. The shell client knows which, and opens what has a page. */
export async function openNextWaiting(
  front: InFrontVm,
  openNext: (front: InFrontVm) => Promise<NextStopVm> = (now) => SigoInbox.openNext(now),
): Promise<void> {
  try {
    const stop = await openNext(front);
    if (stop.kind === "devices") openSettings("devices");
    // Only its row in the sidebar has the two answers.
    if (stop.kind === "operation") {
      requestTargetedCommand("show-request", requestKey(stop.environmentId, stop.requestId));
    }
  } catch (error) {
    toast({
      title: "Could not open what waits for you",
      description: error instanceof Error ? error.message : "Check its Computer and try again.",
      tone: "danger",
    });
  }
}
