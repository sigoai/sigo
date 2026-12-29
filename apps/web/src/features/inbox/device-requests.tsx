import type { PendingApproval } from "@sigo/access/contract";
import { useAccessMutation } from "@sigo/access/headless";
import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";

import { ApprovalBanner } from "../devices/approval-views.tsx";
import { decideApproval } from "../devices/decide-approval.ts";
import { DeviceIcon, NOTICE_CLASS } from "../devices/device-views.tsx";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";

function problemOf(error: unknown): string {
  if (isDaemonRpcError(error)) {
    if (error.status === StatusCode.NOT_FOUND)
      return "Not approved. The request has expired, or the device now shows another code.";
    if (error.status === StatusCode.UNAUTHENTICATED)
      return "Not approved. This computer no longer trusts this browser.";
  }
  return "Could not confirm the decision. The computer could not be reached. Try again.";
}

function outcomeOf(
  decided: "approve" | "deny" | undefined,
  { expiresAt }: PendingApproval,
  now: number,
): string {
  if (decided) return decided === "approve" ? "Approved" : "Denied";
  if (expiresAt <= now) return "Expired. The device can ask again with a new code";
  return "No longer waiting for approval";
}

/** A new device that waits for one computer's approval, with the code to compare, then how it ended. */
export function DeviceRequest({
  request,
  computer,
  client,
  gone,
  approved = false,
  held = false,
  now,
}: {
  request: PendingApproval;
  computer: string;
  client: EnvironmentClient;
  gone: boolean;
  /** Its computer lets the device in by now, whoever approved it. */
  approved?: boolean;
  /** The computer cannot take an answer now. */
  held?: boolean;
  now: number;
}) {
  const decide = useAccessMutation(
    { kind: "environment", key: environmentKey(client.target) },
    (decision: "approve" | "deny") => decideApproval(client.connectedRpc, request, decision),
  );
  const elsewhere = approved ? "approve" : undefined;
  const ended = gone || decide.isSuccess || request.expiresAt <= now;
  const problem = decide.isError ? problemOf(decide.error) : undefined;
  return (
    <li aria-label={`New device on ${computer}`} className="flex flex-col gap-1.5">
      <p className="m-0 text-label font-medium text-fg-muted">New device on {computer}</p>
      {ended ? (
        <div role="status" className={NOTICE_CLASS}>
          <span className="flex flex-none text-fg-subtle">
            <DeviceIcon kind={request.kind} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-semibold text-fg-muted">{request.name ?? "Unnamed device"}</span>
            <span className="text-label text-fg-muted">
              {outcomeOf(decide.isSuccess ? decide.variables : elsewhere, request, now)}
            </span>
          </span>
        </div>
      ) : (
        <ApprovalBanner
          request={request}
          now={now}
          pending={held || decide.isPending}
          onApprove={() => decide.mutate("approve")}
          onDeny={() => decide.mutate("deny")}
        />
      )}
      {problem && (
        <p role="alert" className="m-0 px-1 text-label text-danger">
          {problem}
        </p>
      )}
    </li>
  );
}
