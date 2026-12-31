import { openInboxFromPush } from "@sigo/notifications/client";
import { workspacesQueryKeys } from "@sigo/workspaces/headless";
// Push notification routing: switch service, then open Workspace join, Inbox, Bot conversation, or terminal verification.
import type { QueryClient } from "@tanstack/react-query";
import { lazy, createElement, Suspense, useState } from "react";

import type { PushInbox } from "../app-signals.ts";
import { prewarmMobileNotification, relayConnectionFor } from "../environment/relay.ts";
import type { InboxVerification } from "../inbox/use-inbox-verification.ts";
import { openBotConversation } from "../mobile-navigation-bots.ts";
import {
  openBotFromPush,
  openTerminalDeepLink,
  type MobileNavigationState,
} from "../mobile-navigation.ts";
import { terminalLink } from "../terminal-link.ts";
import type { TaskTarget } from "./task-waiting.ts";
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
  const { service: pushService, environmentId, target, terminal, reply, bot, workspace } = push;
  if (deps.service?.origin !== pushService.origin && !deps.chooseService(pushService)) return;
  if (workspace || (push.task?.taskId === null && !push.task.documentId)) {
    if (workspace?.kind === "workspace_invitation") {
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
    const { conversationId } = bot;
    const input = {
      ref: { environmentId: bot.environmentId, botId: bot.botId },
      name: bot.botName,
      ...(bot.category !== "pairing" && { decision: bot.cardId }),
    };
    deps.setNav((current) =>
      conversationId === undefined
        ? openBotFromPush(current, input)
        : openBotConversation(current, { ...input, conversation: conversationId }),
    );
    deps.dismissDetailOverlays();
    return;
  }
  if (terminal && environmentId && target && !reply) {
    // The page of the terminal says itself when it asks something else by now, has ended, or cannot be reached.
    const link = terminalLink(pushService, environmentId, terminal);
    deps.setNav((current) => openTerminalDeepLink(current, link, push.title));
    deps.dismissDetailOverlays();
    // The computer marks the request as read; nothing waits for its answer.
    void openInboxFromPush(relayConnectionFor(pushService, environmentId).rpc, target).catch(
      () => undefined,
    );
    return;
  }
  deps.goToInbox();
  deps.setVerification(
    target && environmentId ? { environmentId, target, ...(reply && { reply }) } : undefined,
  );
}

const TaskSession = lazy(async () => ({
  default: (await import("./task-session.tsx")).TaskSession,
}));

export function useTaskPush(service: URL | undefined, active: boolean, signedIn?: boolean) {
  const [target, setTarget] = useState<TaskTarget>();
  function open(push: PushInbox, service: URL | undefined, choose: (service: URL) => boolean) {
    // The page of a Task lies over everything else, so what another notification opens would stay behind it.
    if (!push.task || (push.task.taskId === null && !push.task.documentId)) {
      setTarget(undefined);
      return false;
    }
    if (service?.origin === push.service.origin || choose(push.service)) setTarget(push.task);
    return true;
  }
  function page() {
    if (!service) return null;
    return createElement(
      Suspense,
      { fallback: null },
      createElement(TaskSession, {
        key: service.origin,
        service,
        target: target?.service === service.origin ? target : undefined,
        active,
        signedIn,
        onClose: () => setTarget(undefined),
      }),
    );
  }
  return { open, openTask: setTarget, page };
}
