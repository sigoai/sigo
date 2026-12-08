import type { ComputerStatus } from "./computers.ts";

// When layout reading should attach push and polling (SIGO-195 review A4/A5): do not poll repeatedly when the computer is offline, awaiting approval, rejected,
// or the `hc machine` target is offline; re-enable via status/machine.state changes after recovery. A disconnected machine target already has its own
// "connection interrupted" notice, so do not stack an "unable to read layout" notice.

function machineReadable(machine: { state: string } | undefined): boolean {
  return !machine || machine.state === "connected";
}

export function layoutReadable(
  status: ComputerStatus,
  machine: { state: string } | undefined,
): boolean {
  return status === "online" && machineReadable(machine);
}

export function showsLayoutError({
  isError,
  coreLost,
  machine,
}: {
  isError: boolean;
  coreLost: boolean;
  machine: { state: string } | undefined;
}): boolean {
  return isError && !coreLost && machineReadable(machine);
}
