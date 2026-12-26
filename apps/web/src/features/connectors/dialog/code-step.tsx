import type { ConnectionView } from "@sigo/connectors/contract";
import { useDeviceSignIn } from "@sigo/connectors/headless";

import type { ConnectorsApi } from "../connectors-api.ts";
import { DeviceCodeStep } from "./device-code-step.tsx";
import { whoUses, type ConnectorPlace, type SignInTarget } from "./sign-in-target.ts";

/** Signs in with a code while it is on the screen. Leaving it ends the sign-in. */
export function CodeStep({
  api,
  target: { entry, reconnect },
  place,
  botId,
  onConnected,
  onUseToken,
  onCancel,
}: {
  readonly api: ConnectorsApi;
  readonly target: SignInTarget;
  readonly place: ConnectorPlace;
  readonly botId: string | undefined;
  readonly onConnected: (connection: ConnectionView) => void;
  readonly onUseToken: (() => void) | undefined;
  readonly onCancel: () => void;
}) {
  const signIn = useDeviceSignIn(
    api.environmentKey,
    api.rpc,
    {
      connectorId: entry.id,
      ...(botId !== undefined && { botId }),
      ...(reconnect && { reconnectConnectionId: reconnect.connection.id }),
    },
    onConnected,
  );
  return (
    <DeviceCodeStep
      name={entry.name}
      signIn={signIn}
      again={reconnect !== undefined}
      who={whoUses(place)}
      computerName={place.computerName}
      accessUrl={entry.accessUrl}
      onUseToken={onUseToken}
      onCancel={onCancel}
    />
  );
}
