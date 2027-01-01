import { type Accessor, cleanup, effect, Notifications } from "nsh";
import { focusedWindow } from "nsh/desktop";
import type { InboxDeviceApproval } from "sigo-native";

import { notificationSettings } from "./notification-settings.ts";

const noticeId = (deviceId: string) => `device:${deviceId}`;

function ignore() {
  // Without permission, macOS shows nothing. The dialog and the red dot still do.
}

/**
 * Says once that a device waits while another app is in front (decision 0268). A press opens the
 * window, where the dialog is. The code is only in the dialog, beside the words that explain it.
 */
export function watchDeviceNotices(requests: Accessor<readonly InboxDeviceApproval[]>): void {
  const said = new Set<string>();
  const withdraw = (deviceId: string) => {
    said.delete(deviceId);
    void Notifications.close(noticeId(deviceId)).catch(ignore);
  };
  effect(() => {
    const waiting = requests();
    for (const deviceId of said) {
      if (!waiting.some((request) => request.deviceId === deviceId)) withdraw(deviceId);
    }
    if (!notificationSettings().needsYou || focusedWindow()) return;
    for (const { deviceId, name } of waiting) {
      if (said.has(deviceId)) continue;
      said.add(deviceId);
      void Notifications.show({
        id: noticeId(deviceId),
        title: `${name || "A device"} wants to connect`,
        body: "Open Sigo to compare the code and approve it.",
      }).catch(ignore);
    }
  });
  cleanup(() => [...said].forEach(withdraw));
}
