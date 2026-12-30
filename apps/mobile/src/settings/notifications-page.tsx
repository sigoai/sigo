import { Callout } from "../ui/index.ts";
import type { NotificationPermission } from "./notification-status.ts";
import { Group, Message, Row, ToggleRow } from "./settings-parts.tsx";

export interface NotificationsPageProps {
  /** Undefined until the phone has answered. */
  readonly permission: NotificationPermission | undefined;
  /** What the person holds: `iPhone`, `iPad` or `phone`. */
  readonly device: string;
  /** Asks for permission, or opens the phone's settings when it no longer lets the app ask. */
  readonly onAllow: () => void;
  readonly quiet: boolean;
  readonly onQuiet: (quiet: boolean) => void;
  readonly syncFailed: boolean;
}

const HOW_TO_HEAR = "Allow notifications for Sigo to hear when an agent needs you.";

/** What the phone tells you. While the phone itself keeps Sigo quiet, the choices would do nothing, so they are not there. */
export function NotificationsPage({
  permission,
  device,
  onAllow,
  quiet,
  onQuiet,
  syncFailed,
}: NotificationsPageProps) {
  if (permission === "denied" || permission === "unasked") {
    const denied = permission === "denied";
    return (
      <Group first>
        <Message
          card
          title={denied ? `Your ${device} keeps Sigo quiet` : "Hear when an agent needs you"}
          text={denied ? HOW_TO_HEAR : `Your ${device} asks you once whether Sigo may notify you.`}
          action={
            !denied
              ? "Allow notifications"
              : device === "phone"
                ? "Open phone settings"
                : `Open ${device} Settings`
          }
          onAction={onAllow}
          testID="settings-notifications-off"
        />
      </Group>
    );
  }
  return (
    <>
      <Group first>
        {/* A question always comes through, so its row has no switch. */}
        <Row name="An agent needs you" value="Always" />
      </Group>
      <Group foot="Your phone will not tell you what is done while you work on your Mac. Questions still come through.">
        <ToggleRow
          name="Stay quiet while I use my Mac"
          on={quiet}
          onChange={onQuiet}
          testID="settings-done-only-when-away"
        />
      </Group>
      {syncFailed && (
        <Callout
          tone="destructive"
          alert
          className="mx-[16px] mt-[12px]"
          testID="settings-push-sync-failed"
        >
          Could not sync notification settings to all computers. Check your network and toggle
          again.
        </Callout>
      )}
    </>
  );
}
