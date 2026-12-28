import { useState, type ReactNode } from "react";

import { Button } from "../../ui/index.ts";
import { CardDialog } from "../bots/card-dialog.tsx";
import { useAccountInbox } from "./account-inbox.ts";
import { DeviceRequest } from "./device-requests.tsx";
import { OperationRequest } from "./operation-request.tsx";
import type { WaitingThing } from "./waiting.ts";

/** A new device or an operation: what is approved or declined, and never undone (rule A18). */
export type ApprovalThing = Extract<WaitingThing, { readonly kind: "device" | "operation" }>;

/** Which of them is open over the page. */
export function useApprovalCard(): {
  readonly open: (thing: ApprovalThing | undefined) => void;
  readonly card: ReactNode;
} {
  const [opened, setOpened] = useState<ApprovalThing>();
  return {
    open: setOpened,
    card: opened && (
      <ApprovalCard key={opened.key} thing={opened} onClose={() => setOpened(undefined)} />
    ),
  };
}

/** The card stays when it was decided here or elsewhere, and says how it ended. */
function ApprovalCard({ thing, onClose }: { thing: ApprovalThing; onClose: () => void }) {
  const { waiting, view, clientFor, now } = useAccountInbox();
  const listed = waiting.some(({ key }) => key === thing.key);
  const environmentId =
    thing.kind === "device" ? thing.environmentId : thing.approval.terminal.environmentId;
  const computer = view.computerNames.get(environmentId) ?? "this computer";
  return (
    <CardDialog
      open
      beside
      label={thing.kind === "device" ? `New device on ${computer}` : "Approve an operation"}
      onClose={onClose}
    >
      <ul className="m-0 flex list-none flex-col gap-3 rounded-panel bg-surface-ground p-3">
        {thing.kind === "device" ? (
          <DeviceRequest
            request={thing.request}
            computer={computer}
            client={clientFor(environmentId)}
            gone={!listed}
            above=""
            now={now}
          />
        ) : (
          <OperationRequest
            approval={view.approvals.find(({ id }) => id === thing.approval.id) ?? thing.approval}
            gone={!view.approvals.some(({ id }) => id === thing.approval.id)}
          />
        )}
        {!listed && (
          <li className="flex justify-end">
            {/* The button that had the focus is gone with the question. */}
            <Button
              ref={(button) => button?.focus()}
              size="small"
              variant="secondary"
              onClick={onClose}
            >
              Close
            </Button>
          </li>
        )}
      </ul>
    </CardDialog>
  );
}
