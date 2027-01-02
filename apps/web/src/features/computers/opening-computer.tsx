import { Navigate, useSearch } from "@tanstack/react-router";
import { useLayoutEffect, useState } from "react";

import { useNow } from "../../ui/lib/clock.tsx";
import { computerLink, spaceLink } from "../environment/computer-links.ts";
import { useEnvironmentTopology } from "../environment/environment-projection.ts";
import { useFollowLayouts } from "../environment/layout-watch.ts";
import { isComputerLive, useComputerPlaces } from "../environment/use-computer-places.ts";
import { useEnvironmentReconnect } from "../environment/use-environment.ts";
import { useAccountInbox } from "../inbox/account-inbox.ts";
import type { AccountComputerInbox } from "../inbox/inbox-view.ts";
import { FirstUseApproval } from "./first-use.tsx";

/** The choice stays on the first-use page while the computer asks. Only the first attempt
 * can enroll. Polling for the answer and entering the Space use the key silently. */
export function OpeningComputer({
  computer,
  onBack,
}: {
  computer: AccountComputerInbox["computer"];
  onBack?: () => void;
}) {
  const settings = useSearch({ strict: false, select: (search) => search.settings });
  const client = useAccountInbox().clientFor(computer.id);
  const retry = useEnvironmentReconnect(client);
  const state = useEnvironmentTopology(client, false, true);
  const [request, setRequest] = useState(state.approval?.waiting);
  const [interrupted, setInterrupted] = useState(false);
  const now = useNow(Boolean(request), "second");
  const directory = state.projection?.directory;
  const places = useComputerPlaces(client, directory);
  useFollowLayouts(
    client,
    (directory?.cores ?? []).map(({ coreId }) => coreId),
  );
  if (state.approval && !request) {
    setRequest(state.approval.waiting);
    setInterrupted(false);
  }

  // Once the first attempt fails, a background reconnect must not enroll this browser.
  if (
    onBack &&
    !interrupted &&
    !request &&
    !state.approval &&
    !retry.isPending &&
    (state.streamDisconnected || state.coreUnavailable || state.status === "error")
  )
    setInterrupted(true);
  const asking =
    onBack !== undefined &&
    !directory &&
    ((!interrupted && !request && !state.refusal) || retry.isPending);
  useLayoutEffect(() => {
    return asking ? client.retainRoute?.() : client.retainCalls?.();
  }, [asking, client]);

  // A saved directory can arrive before the live stream. Wait for an actual failure
  // before showing the offline overview if the account still lists the computer online.
  const offline = !onBack && (!computer.online || state.retryAttempt > 0);
  if (offline || (isComputerLive(state) && directory)) {
    if (!offline && places.cores.length && !places.layouts && !places.unreadable) return null;
    const space = offline ? undefined : places.spaces?.[0];
    const link = space
      ? spaceLink(computer.id, space.coreId, space.spaceId)
      : computerLink(computer.id);
    return (
      <Navigate
        {...link}
        search={{ ...link.search, settings }}
        state={{ restored: true }}
        replace
      />
    );
  }
  if (!onBack) return null;
  return (
    <FirstUseApproval
      name={computer.name}
      code={request?.code}
      onBack={onBack}
      onRetry={() =>
        retry.mutate(undefined, {
          onSuccess: () => {
            setInterrupted(false);
            setRequest(undefined);
          },
        })
      }
      interrupted={interrupted || retry.isError}
      retrying={retry.isPending}
      declined={state.refusal === "approval_denied"}
      expired={Boolean(request && request.expiresAt <= now)}
    />
  );
}
