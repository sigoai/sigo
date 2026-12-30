// Follows the terminals and the Spaces of every computer of the account while they can be on the screen. It draws nothing.
import { remoteEnvironmentKey } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useEffect } from "react";

import { useComputerLayouts } from "../account/use-computer-layouts.ts";
import { useComputerAccess, useComputerConnectionNotice } from "../account/use-computer.ts";
import type { Computer } from "../account/use-computers.ts";
import { mobileChannelDemand, relayConnectionFor } from "../environment/relay.ts";
import { forgetComputer, publishComputer } from "./computer-spaces-store.ts";

const NO_CORES: readonly never[] = [];

export function ComputerFeeds({
  service,
  computers,
  active,
  networkEpoch,
}: {
  readonly service: URL;
  readonly computers: readonly Computer[];
  readonly active: boolean;
  readonly networkEpoch: number;
}) {
  // Only a computer that the phone keeps a channel to is followed; the rest show what was there last.
  const demanded = useStore(mobileChannelDemand, (keys) => keys);
  return computers.map((computer) => (
    <ComputerFeed
      key={computer.id}
      service={service}
      computer={computer}
      active={
        active &&
        computer.online &&
        demanded.has(remoteEnvironmentKey({ origin: service.origin, environmentId: computer.id }))
      }
      networkEpoch={networkEpoch}
    />
  ));
}

function ComputerFeed({
  service,
  computer: { id, online },
  active,
  networkEpoch,
}: {
  readonly service: URL;
  readonly computer: Computer;
  readonly active: boolean;
  readonly networkEpoch: number;
}) {
  const connection = relayConnectionFor(service, id);
  const { state, projection, banner, retry } = useComputerAccess(
    connection,
    active,
    networkEpoch,
    !online,
  );
  const directory = state.kind === "ready" ? state.directory : undefined;
  const { interrupted, connectionBanner, retryNotice } = useComputerConnectionNotice(
    banner,
    projection,
    retry,
    active,
  );
  const layouts = useComputerLayouts(
    connection,
    directory?.cores ?? NO_CORES,
    active && directory !== undefined && !interrupted,
  );
  useEffect(() => {
    publishComputer(id, {
      kind: state.kind,
      directory,
      layouts: layouts.views,
      failedCoreIds: layouts.failedCoreIds,
      loading: layouts.loading,
      trouble: retryNotice ? "lost" : interrupted && connectionBanner ? "reconnecting" : undefined,
      retry: () => {
        retry();
        layouts.retry();
      },
    });
  });
  useEffect(() => () => forgetComputer(id), [id]);
  return null;
}
