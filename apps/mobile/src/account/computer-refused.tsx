import { useState } from "react";

import type { EnvironmentConnection } from "../environment/connection.ts";
import { AccessRefused } from "../environment/join.ts";
import type { ComputerRefusal } from "../environment/open-computer.ts";
import { reconnectMobileEnvironment } from "../environment/relay.ts";
import { Callout } from "../ui/index.ts";
import { refusalMessages } from "./computer-screen.tsx";

/** Why a computer in Computers refuses this phone, and one checked reconnect after its owner restored access. */
export function ComputerRefused({
  service,
  environmentId,
  computerName,
  reason,
  onReconnected,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly computerName: string;
  readonly reason: ComputerRefusal;
  /** Access is open again through this connection. The refused one stays closed. */
  readonly onReconnected: (connection: EnvironmentConnection) => void;
}) {
  const [reconnecting, setReconnecting] = useState(false);
  const [unreachable, setUnreachable] = useState(false);

  async function reconnect() {
    setReconnecting(true);
    setUnreachable(false);
    try {
      onReconnected(await reconnectMobileEnvironment(service, environmentId));
    } catch (error) {
      setUnreachable(!(error instanceof AccessRefused));
    } finally {
      setReconnecting(false);
    }
  }

  return (
    <Callout
      tone="destructive"
      alert
      testID={`computer-refused-${environmentId}`}
      {...(reason !== "not_in_account" && {
        action: { label: "Reconnect", loading: reconnecting, onPress: () => void reconnect() },
      })}
    >
      {unreachable
        ? `Could not reach ${computerName}. Check that it is on and connected to the internet.`
        : refusalMessages[reason]}
    </Callout>
  );
}
