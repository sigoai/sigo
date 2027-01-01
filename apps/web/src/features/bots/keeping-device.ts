import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";

export interface KeepingDevice {
  /** As in `Kept in this browser`. */
  readonly device: string;
  /** What has to be open for a kept message to go. */
  readonly sentWhileOpen: string;
}

/**
 * The device that keeps what the computer of a Bot does not have yet. In a browser every page of Sigo sends it; in
 * Desktop only the page of the Bot is sure to be there.
 */
export function useKeepingDevice(botName: string): KeepingDevice {
  return useDesktopHost()
    ? { device: "this Mac", sentWhileOpen: botName }
    : { device: "this browser", sentWhileOpen: "Sigo" };
}
