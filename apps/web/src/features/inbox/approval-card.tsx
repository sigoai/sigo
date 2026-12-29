import type { OperationApproval } from "@sigo/terminals/contract";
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

/** What its computer last said about a request. Only a computer that answers can say that one is over. */
interface LastSaid {
  readonly ended: boolean;
  /** The device was let in, here or elsewhere. */
  readonly approved: boolean;
  /** The operation, which keeps how it ended. */
  readonly approval: OperationApproval | undefined;
}

function useLastSaid(thing: ApprovalThing, environmentId: string) {
  const { waiting, view, devices } = useAccountInbox();
  const [before, setBefore] = useState<LastSaid>({
    ended: false,
    approved: false,
    approval: thing.kind === "operation" ? thing.approval : undefined,
  });
  const connected = view.connected.has(environmentId);
  const asking = devices.find((item) => item.environmentId === environmentId);
  const answers = thing.kind === "device" ? asking !== undefined : connected;
  const said: LastSaid = answers
    ? {
        ended: waiting.every(({ key }) => key !== thing.key),
        approved:
          thing.kind === "device" && asking?.trusted.includes(thing.request.deviceId) === true,
        approval: view.approvals.find(({ id }) => id === before.approval?.id) ?? before.approval,
      }
    : before;
  if (
    said.ended !== before.ended ||
    said.approved !== before.approved ||
    said.approval !== before.approval
  )
    setBefore(said);
  return { ...said, connected, held: !answers && !said.ended };
}

/** The card stays when it was decided here or elsewhere, and says how it ended. */
function ApprovalCard({ thing, onClose }: { thing: ApprovalThing; onClose: () => void }) {
  const { view, clientFor, now } = useAccountInbox();
  const environmentId =
    thing.kind === "device" ? thing.environmentId : thing.approval.terminal.environmentId;
  const { ended, approved, approval, connected, held } = useLastSaid(thing, environmentId);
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
            gone={ended}
            approved={approved}
            held={held}
            now={now}
          />
        ) : (
          <OperationRequest approval={approval ?? thing.approval} gone={ended} held={held} />
        )}
        {held && !connected && (
          <li>
            <p role="alert" className="m-0 px-1 text-label text-fg-muted">
              {computer} is not connected. You can answer when it is connected again.
            </p>
          </li>
        )}
        {ended && (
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
