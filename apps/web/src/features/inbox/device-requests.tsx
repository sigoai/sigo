import type { PendingApproval } from "@sigo/access/contract";
import { useAccessMutation } from "@sigo/access/headless";
import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { decideDeviceApproval } from "@sigo/environment/client";
import { useEffect, useRef } from "react";

import { ApprovalBanner } from "../devices/approval-views.tsx";
import { DeviceIcon, NOTICE_CLASS } from "../devices/device-views.tsx";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";

/** Something above went away a moment ago, so this may not be the button that was aimed at. */
const MOVED_MS = 600;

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
  above,
  now,
}: {
  request: PendingApproval;
  computer: string;
  client: EnvironmentClient;
  gone: boolean;
  /** Names what is above it; it moves when that changes. */
  above: string;
  now: number;
}) {
  const decide = useAccessMutation(
    { kind: "environment", key: environmentKey(client.target) },
    (decision: "approve" | "deny") => decideDeviceApproval(client.connectedRpc, request, decision),
  );
  const place = useRef({ above, movedAt: Number.NEGATIVE_INFINITY });
  useEffect(() => {
    if (place.current.above !== above) place.current = { above, movedAt: performance.now() };
  }, [above]);
  function press(decision: "approve" | "deny") {
    if (performance.now() - place.current.movedAt >= MOVED_MS) decide.mutate(decision);
  }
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
              {outcomeOf(decide.isSuccess ? decide.variables : undefined, request, now)}
            </span>
          </span>
        </div>
      ) : (
        <ApprovalBanner
          request={request}
          now={now}
          pending={decide.isPending}
          onApprove={() => press("approve")}
          onDeny={() => press("deny")}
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
