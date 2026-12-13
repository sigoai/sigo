import type { ChannelState } from "@sigo/relay/channel-client";
import type { TerminalInbox } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";

import { readAccountToken, readServiceRelay } from "../account/account-api.ts";
import { useBrowserAccountEnvironments } from "../account/account-session.ts";
import { attachWebInbox } from "../environment/channel-worker-bridge.ts";
import { RemoteAccessRefused } from "../environment/remote-refusal.ts";
import { secureInboxEnabled } from "../environment/secure-inbox-rollout.ts";
import {
  canUseWebLease,
  getWebAccessLease,
  useWebAccessState,
  webAccess,
  type WebAccessLease,
} from "../security/access-scopes.ts";
import type { Workbench } from "../workbench/workbench-context.ts";
import type { InboxState } from "./inbox-api.ts";

interface InboxView {
  readonly key: string;
  readonly lease: WebAccessLease;
  readonly inbox: TerminalInbox | undefined;
  readonly status: ChannelState["status"];
  readonly live: boolean;
}

function keyFor(origin: string, account: string, environment: string) {
  return JSON.stringify([origin, account, environment]);
}

export function useSecureInbox(
  workbench: Workbench,
  accountId: string | undefined,
): InboxState | undefined {
  const enabled =
    secureInboxEnabled &&
    !workbench.host &&
    workbench.localEnvironmentId === undefined &&
    workbench.client.target.via === "relay";
  const service = enabled && accountId ? workbench.service : undefined;
  const directory = useBrowserAccountEnvironments(service);
  const environment = directory.data?.environments.find(({ id }) => id === workbench.environmentId);
  const [view, setView] = useState<InboxView>();
  const origin = service?.origin;
  const identityPin = environment?.publicKey;
  const certificate = environment?.channelKeyCertificate;
  const environmentId = workbench.environmentId;
  const key = origin && accountId ? keyFor(origin, accountId, environmentId) : undefined;
  const lease = useWebAccessState(() => {
    if (!origin) return undefined;
    const access = getWebAccessLease({ origin, environmentId });
    return canUseWebLease(access) ? access : undefined;
  });

  useEffect(() => {
    if (!key || !origin || !accountId || !identityPin || !certificate || !lease) return;
    const service = new URL(origin);
    const attachment = attachWebInbox(
      {
        service: origin,
        accountId,
        environmentId,
        identityPin,
        certificate,
      },
      async (signal) => {
        const active = AbortSignal.any([signal, lease.signal]);
        if (!canUseWebLease(lease)) throw new Error("The Account scope is closed.");
        const [relay, token] = await Promise.all([
          readServiceRelay(service, active),
          readAccountToken(service, active),
        ]);
        active.throwIfAborted();
        return { relay: relay.origin, token };
      },
      (event) => {
        if (!canUseWebLease(lease)) return;
        setView((previous) => {
          const current =
            previous?.key === key && previous.lease === lease
              ? previous
              : ({ key, lease, inbox: undefined, status: "connecting", live: false } as const);
          if (event.kind === "inbox")
            return { ...current, inbox: event.state.value, live: event.state.live };
          if (event.state.failure === "revoked")
            return { key, lease, status: "offline", live: false, inbox: undefined };
          return { ...current, status: event.state.status };
        });
      },
    );
    const unwatch = webAccess.listen((scope) => {
      if (!lease.signal.aborted || scope.origin !== origin) return;
      if (scope.kind === "environment" && scope.environmentId !== environmentId) return;
      if (scope.kind === "service" || lease.signal.reason instanceof RemoteAccessRefused) {
        attachment.retire();
      } else {
        attachment.detach();
      }
    });
    return () => {
      unwatch();
      attachment.detach();
    };
  }, [key, origin, accountId, environmentId, identityPin, certificate, lease]);

  if (!enabled) return undefined;
  const current = lease && key && view?.key === key && view.lease === lease ? view : undefined;
  if (current?.status === "update-required") {
    return { inbox: undefined, disconnected: true, connection: "update-required" };
  }
  return {
    inbox: current?.inbox,
    disconnected: current?.status === "offline",
    ...(current?.inbox && !current.live && { connection: "recovering" }),
  };
}
