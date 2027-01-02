// What is said about the device that keeps messages until the computer of the Bot has them.
import type { MessageWait } from "./message-delivery.ts";

/** The device as its owner calls it, such as `this iPhone`, `this Mac` or `this browser`. */
export function keptOn(device: string): string {
  return `${device === "this browser" ? "in" : "on"} ${device}`;
}

/** What stands above the message field while nothing waits yet. `files`: some are in the field, and those need the computer. */
export function beforeItWaits(
  wait: MessageWait,
  {
    computerName,
    device,
    files,
  }: { readonly computerName: string; readonly device: string; readonly files: boolean },
): string {
  const what =
    wait.kind === "connection" ? "There is no connection." : `${computerName} is offline.`;
  return files
    ? `${what} Images and files can be sent when it is back.`
    : `${what} What you send waits ${keptOn(device)}.`;
}

/** What signing out does to the messages that this device keeps. Undefined when there are none. */
export function signOutDeletes(count: number, device: string): string | undefined {
  if (count === 0) return undefined;
  return count === 1
    ? `1 message that waits ${keptOn(device)} is deleted.`
    : `${count} messages that wait ${keptOn(device)} are deleted.`;
}
