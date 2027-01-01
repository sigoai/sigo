import type { DesktopShellProps } from "../desktop-shell-props.ts";
import { watchDeviceNotices } from "../notifications/index.ts";
import { deviceRequests, watchDeviceApprovals } from "./device-approvals.ts";
import { DeviceRequestDialog } from "./DeviceRequestDialog.tsx";

/** Devices that wait for approval: the dialog of the main window, and a notification of macOS. */
export function DeviceRequests(
  props: Pick<DesktopShellProps, "loadDeviceApprovals" | "shortcuts" | "webSurface">,
) {
  watchDeviceApprovals(props.loadDeviceApprovals);
  watchDeviceNotices(deviceRequests);
  // Add phone shows the request itself, and a dialog of a web page has to be finished first.
  const held = () => {
    const shortcuts = props.shortcuts?.();
    return Boolean(
      (shortcuts?.dialogs.settingsOpen && shortcuts.settingsSection === "add-phone") ||
      props.webSurface?.().dialog,
    );
  };
  return <DeviceRequestDialog requests={deviceRequests} held={held} />;
}
