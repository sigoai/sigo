import type { ConnectionView, StartConnectorDeviceSignInRequest } from "@sigo/connectors/contract";
import { useDeviceSignIn } from "@sigo/connectors/headless";

import { Dialog, DialogContent } from "../../../ui/index.ts";
import { computerClient, environmentKey } from "../../environment/environment-api.ts";
import { useEnvironmentContext } from "../../environment/environment-context.ts";
import { DeviceCodeStep } from "./device-code-step.tsx";

/** Signs in with a code while it is open. Closing it ends the sign-in. */
export function DeviceSignInDialog({
  environmentId,
  request,
  name,
  accessUrl,
  onConnected,
  onClose,
}: {
  readonly environmentId: string;
  readonly request: StartConnectorDeviceSignInRequest;
  /** Name of the service. */
  readonly name: string;
  readonly accessUrl: string | undefined;
  readonly onConnected: (connection: ConnectionView) => void;
  readonly onClose: () => void;
}) {
  const client = computerClient(useEnvironmentContext(), environmentId);
  const signIn = useDeviceSignIn(environmentKey(client.target), client.rpc, request, onConnected);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} aria-describedby={undefined} className="p-6">
        <DeviceCodeStep
          name={name}
          signIn={signIn}
          again={request.reconnectConnectionId !== undefined}
          who="this Bot"
          computerName="this computer"
          accessUrl={accessUrl}
          onUseToken={onClose}
          onCancel={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}
