import { type Accessor, cleanup, effect, Notifications } from "nsh";
import { Window } from "nsh/desktop";
import { type SidebarInboxSliceVm, SigoInbox } from "sigo-native";

import { type AgentNotice, collectAgentNotices, noticeTarget } from "./agent-notices.ts";
import { notificationSettings } from "./notification-settings.ts";

async function isOnScreen({ target }: AgentNotice): Promise<boolean> {
  if (target.kind !== "terminal" || !Window.get("main")?.state()?.focused) return false;
  const focus = await SigoInbox.handoffState();
  return focus.focusedCoreId === target.coreId && focus.focusedTerminalId === target.terminalId;
}

async function show(notice: AgentNotice): Promise<void> {
  if (await isOnScreen(notice)) return;
  await Notifications.show({
    id: notice.id,
    title: notice.title,
    body: notice.body,
  });
}

function ignore() {
  // Without permission, macOS shows nothing. Inbox still holds the entry.
}

/** Opens the window and what a pressed notification is about. */
export function openPressedNotice(id: string, onOpenWindow: () => void): void {
  const target = noticeTarget(id);
  onOpenWindow();
  if (target) void SigoInbox.openEntry(target).catch(ignore);
}

/**
 * macOS notifications for agents and Local Tasks in Inbox (Decision 0167). Follows the Inbox stream, which rests while every window is closed (ADR-0093). Asking macOS for permission happens
 * only in Settings.
 */
export function AgentNotifications(props: {
  readonly inbox: Accessor<SidebarInboxSliceVm>;
  readonly onOpenWindow: () => void;
}) {
  const announced = new Map<string, string>();
  effect(() => {
    const notices = collectAgentNotices(
      props.inbox().entries,
      announced,
      notificationSettings(),
      Date.now(),
    );
    for (const notice of notices.show) void show(notice).catch(ignore);
    for (const id of notices.withdraw) void Notifications.close(id).catch(ignore);
  });

  effect(() => {
    cleanup(Notifications.on("press", ({ id }) => openPressedNotice(id, props.onOpenWindow)));
  });

  return null;
}
