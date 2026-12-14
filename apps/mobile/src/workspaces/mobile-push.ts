import { workspacesQueryKeys } from "@sigo/workspaces/headless";
// Push notification routing: switch service, then open Workspace join, Inbox, Bot conversation, or terminal verification.
import type { QueryClient } from "@tanstack/react-query";

import type { PushInbox } from "../app-signals.ts";
import { prewarmMobileNotification } from "../environment/relay.ts";
import type { InboxVerification } from "../inbox/inbox-screen.tsx";
import { openBotFromPush, type MobileNavigationState } from "../mobile-navigation.ts";
import type { MobileWorkspaceJoinTarget } from "./workspace-join-state.ts";

export function openMobilePush(
  push: PushInbox,
  deps: {
    readonly service: URL | undefined;
    readonly accountCache: QueryClient;
    readonly chooseService: (service: URL) => boolean;
    readonly goToInbox: () => void;
    readonly dismissDetailOverlays: () => void;
    readonly setNav: (update: (current: MobileNavigationState) => MobileNavigationState) => void;
    readonly setWorkspaceJoinService: (service: URL | undefined) => void;
    readonly setWorkspaceJoin: (target: MobileWorkspaceJoinTarget | undefined) => void;
    readonly setVerification: (verification: InboxVerification | undefined) => void;
  },
) {
  const { service: pushService, environmentId, target, reply, bot, workspace } = push;
  if (deps.service?.origin !== pushService.origin && !deps.chooseService(pushService)) return;
  if (workspace) {
    if (workspace.kind === "workspace_invitation") {
      deps.setWorkspaceJoinService(pushService);
      deps.setWorkspaceJoin({
        kind: "invitationId",
        invitationId: workspace.invitationId,
        workspaceId: workspace.workspaceId,
        workspaceName: workspace.workspaceName,
      });
      return;
    }
    deps.goToInbox();
    void deps.accountCache.invalidateQueries({
      queryKey: workspacesQueryKeys.inbox(pushService.origin),
    });
    return;
  }
  const computer = bot?.environmentId ?? environmentId;
  if (computer) prewarmMobileNotification(pushService, computer);
  if (bot) {
    deps.setNav((current) =>
      openBotFromPush(current, {
        ref: { environmentId: bot.environmentId, botId: bot.botId },
        environmentName: bot.botName,
        online: true,
      }),
    );
    deps.dismissDetailOverlays();
    return;
  }
  deps.goToInbox();
  deps.setVerification(
    target && environmentId ? { environmentId, target, ...(reply && { reply }) } : undefined,
  );
}
