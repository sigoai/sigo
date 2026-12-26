import { useEffect, useEffectEvent, useState } from "react";

import type { useServiceChoice } from "../account/use-service-choice.ts";
import { useServiceSwitchConfirmation } from "../account/use-service-switch-confirmation.ts";
import type { MobileDestination } from "../mobile-launch.ts";
import type { MobileWorkspaceJoinTarget } from "./workspace-join-state.ts";

type JoinLink = Extract<MobileDestination, { kind: "workspace_join" }>;

interface JoinRequest {
  readonly target: MobileWorkspaceJoinTarget;
  readonly service: URL | undefined;
}

function linkTarget(link: JoinLink): MobileWorkspaceJoinTarget {
  return { kind: "token", token: link.token, source: link.source };
}

/** The open Workspace invitation and the Service it belongs to. */
export function useWorkspaceJoin(
  destination: MobileDestination | undefined,
  serviceChoice: ReturnType<typeof useServiceChoice>,
) {
  const { service } = serviceChoice;
  const confirmService = useServiceSwitchConfirmation(serviceChoice);
  const launchLink = destination?.kind === "workspace_join" ? destination : undefined;
  const launchSwitch =
    launchLink?.service && launchLink.service.origin !== service?.origin
      ? { target: linkTarget(launchLink), service: launchLink.service }
      : undefined;
  const [request, setRequest] = useState<JoinRequest | undefined>(
    launchLink && !launchSwitch ? { target: linkTarget(launchLink), service } : undefined,
  );
  /** Remembered while switching accounts from IOSWorkspaceJoin `otherAccount` or `signedOut`. */
  const [afterSignIn, setAfterSignIn] = useState<JoinRequest>();

  function openLink(link: JoinLink) {
    const next = { target: linkTarget(link), service: link.service ?? service };
    if (next.service) confirmService(next.service, () => setRequest(next));
    else setRequest(next);
  }

  const openLaunchLink = useEffectEvent(() => {
    if (launchSwitch) confirmService(launchSwitch.service, () => setRequest(launchSwitch));
  });
  useEffect(() => openLaunchLink(), []);

  /** Close the sheet and reopen it for the account that signs in next. */
  function rememberForSignIn() {
    if (request) setAfterSignIn(request);
    setRequest(undefined);
  }

  const joinService = request?.service ?? service;
  return {
    target: request?.target,
    service: joinService,
    open: (target: MobileWorkspaceJoinTarget, on = service) => setRequest({ target, service: on }),
    openLink,
    close: () => setRequest(undefined),
    rememberForSignIn,
    requestSignIn: () => {
      if (joinService) confirmService(joinService, rememberForSignIn);
    },
    resumeAfterSignIn: () => {
      if (!afterSignIn) return;
      setRequest(afterSignIn);
      setAfterSignIn(undefined);
    },
    reset: () => {
      setRequest(undefined);
      setAfterSignIn(undefined);
    },
  };
}
