import { workspacesQueryKeys } from "@sigo/workspaces/headless";
// Push notification routing: switch service, then open Workspace join, Inbox, Bot conversation, or terminal verification.
import type { QueryClient } from "@tanstack/react-query";
import { lazy, createElement, Suspense, useState } from "react";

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
    readonly openWorkspaceJoin: (target: MobileWorkspaceJoinTarget, service: URL) => void;
    readonly setVerification: (verification: InboxVerification | undefined) => void;
  },
) {
  const { service: pushService, environmentId, target, reply, bot, workspace } = push;
  if (deps.service?.origin !== pushService.origin && !deps.chooseService(pushService)) return;
  if (workspace) {
    if (workspace.kind === "workspace_invitation") {
      deps.openWorkspaceJoin(
        {
          kind: "invitationId",
          invitationId: workspace.invitationId,
          workspaceId: workspace.workspaceId,
          workspaceName: workspace.workspaceName,
        },
        pushService,
      );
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
        name: bot.botName,
        ...(bot.category !== "pairing" && { decision: bot.cardId }),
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

const TaskDetail = lazy(async () => ({
  default: (await import("./task-detail.tsx")).TaskDetail,
}));

export function useTaskPush() {
  const [target, setTarget] = useState<PushInbox["task"]>();
  function open(push: PushInbox, service: URL | undefined, choose: (service: URL) => boolean) {
    if (!push.task) return false;
    if (service?.origin === push.service.origin || choose(push.service)) setTarget(push.task);
    return true;
  }
  function page(active: boolean) {
    if (!target) return null;
    return createElement(
      Suspense,
      { fallback: null },
      createElement(TaskDetail, {
        key: JSON.stringify([target.service, target.workspaceId, target.taskId, target.commentId]),
        service: new URL(target.service),
        target,
        active,
        onClose: () => setTarget(undefined),
      }),
    );
  }
  return { open, openTask: setTarget, page };
}
