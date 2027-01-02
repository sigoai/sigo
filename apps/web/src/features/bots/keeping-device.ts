import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";

/** The device that keeps what the computer of a Bot does not have yet, as in `Kept in this browser`. */
export function useKeepingDevice(): string {
  return useDesktopHost() ? "this Mac" : "this browser";
}
