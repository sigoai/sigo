import { useAccessMutation } from "@sigo/access/headless";
import { decideDeviceApproval } from "@sigo/environment/client";

import { ApprovalRequests } from "../devices/approval-views.tsx";
import { environmentKey } from "../environment/environment-api.ts";
import type { AccountInbox } from "./account-inbox.ts";

/** New devices that wait for one computer's approval, with the code to compare. */
export function DeviceRequests({
  item: { client, computer, requests },
  now,
}: {
  item: AccountInbox["devices"][number];
  now: number;
}) {
  const decide = useAccessMutation(
    { kind: "environment", key: environmentKey(client.target) },
    ({ id, decision }: { id: string; decision: "approve" | "deny" }) =>
      decideDeviceApproval(client.connectedRpc, id, decision),
  );
  return (
    <section aria-label={`New devices on ${computer}`} className="flex flex-col gap-1.5">
      <p className="m-0 text-label font-medium text-fg-muted">New device on {computer}</p>
      <ApprovalRequests
        requests={requests}
        now={now}
        pending={decide.isPending}
        failed={decide.isError}
        onApprove={(id) => decide.mutate({ id, decision: "approve" })}
        onDeny={(id) => decide.mutate({ id, decision: "deny" })}
      />
    </section>
  );
}
