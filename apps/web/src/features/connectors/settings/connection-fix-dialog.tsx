import {
  CONNECTION_STATE_COPY,
  connectionStateOf,
  listConnectionRows,
} from "@sigo/connectors/headless";
import { useEffect, useEffectEvent } from "react";

import { Dialog, DialogContent } from "../../../ui/index.ts";
import { useBotConnectors } from "../connectors-api.ts";
import { ConnectorDialog } from "../dialog/connector-dialog.tsx";
import { atStart } from "../dialog/sign-in-target.ts";
import { StepFrame } from "../dialog/step-frame.tsx";
import { useConnectorDialog } from "../dialog/use-connector-dialog.ts";
import { useComputerFacts } from "../use-computer-facts.ts";

/**
 * Signs in to one connection again, or reviews it when its server changed its tools. The native
 * Settings window has no dialog of its own for that and opens this one over the main window.
 */
export function ConnectionFixDialog({
  environmentId,
  connectionId,
  active,
  onClose,
}: {
  readonly environmentId: string;
  readonly connectionId: string;
  /** Its tab is in front. */
  readonly active: boolean;
  readonly onClose: () => void;
}) {
  const api = useBotConnectors(environmentId, undefined);
  const { computerName } = useComputerFacts(environmentId);
  const flow = useConnectorDialog({
    api,
    bot: undefined,
    computerName,
    onMade: () => undefined,
    onLeft: onClose,
  });
  const ready = api.data !== undefined;

  const begin = useEffectEvent(() => {
    const row =
      api.data && listConnectionRows(api.data).find((item) => item.connection.id === connectionId);
    // It is gone, so there is nothing to sign in to.
    if (!row) onClose();
    else if (CONNECTION_STATE_COPY[connectionStateOf(row)].fix === "Review") flow.review(row);
    else flow.reconnect(row);
  });
  // The press that asked for this was in another window.
  useEffect(() => {
    if (ready) begin();
  }, [ready]);

  if (!ready && api.error)
    return (
      <Dialog
        open={active}
        closeOnRouteChange={false}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent
          data-slot="connector-dialog"
          showCloseButton={false}
          aria-describedby={undefined}
          className="gap-0 bg-surface-popover p-6"
        >
          <StepFrame
            title={`${atStart(computerName)} did not answer`}
            lead="The sign-ins are kept there. Check that it is on, then try again."
            button={{ label: "Try again", tone: "main", onPress: () => void api.refresh() }}
            onCancel={onClose}
          />
        </DialogContent>
      </Dialog>
    );
  return <ConnectorDialog flow={flow} hidden={!active} />;
}
