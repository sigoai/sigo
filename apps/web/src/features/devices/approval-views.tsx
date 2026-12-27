import type { WaitingApproval } from "@sigo/access/client";
import type { AccessPolicy, PendingApproval } from "@sigo/access/contract";
import { useId } from "react";

import {
  Alert,
  AlertDescription,
  Button,
  cn,
  SettingsGroup,
  SettingsRow,
  Switch,
} from "../../ui/index.ts";
import { DeviceIcon, KIND_LABELS, NOTICE_CLASS } from "./device-views.tsx";

// "Ask before a new device connects": request notices and the toggle on a Trusted device (showRequest branch and
// bottom switch of DeskDevices), plus the pending-approval screen on the new device (Web counterpart of IOSStateApproval).

function minutesLeft(expiresAt: number, now: number) {
  return Math.max(1, Math.ceil((expiresAt - now) / 60_000));
}

/** "X requests access": compare against the code shown on the new device before approving. */
export function ApprovalRequests({
  requests,
  now,
  pending,
  failed,
  onApprove,
  onDeny,
  className,
}: {
  requests: readonly PendingApproval[];
  now: number;
  pending: boolean;
  failed: boolean;
  onApprove: (request: PendingApproval) => void;
  onDeny: (request: PendingApproval) => void;
  className?: string | undefined;
}) {
  if (requests.length === 0 && !failed) return null;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {failed && (
        <Alert variant="destructive">
          <AlertDescription>
            That didn't go through. The request may have expired, so try again
          </AlertDescription>
        </Alert>
      )}
      {requests.map((request) => (
        <ApprovalBanner
          key={request.deviceId}
          request={request}
          now={now}
          pending={pending}
          onApprove={onApprove}
          onDeny={onDeny}
        />
      ))}
    </div>
  );
}

/** Single "X requests access" notice (DeskDevices showRequest): bare device icon in `status-attention`, monospace verification code. */
export function ApprovalBanner({
  request,
  now,
  pending,
  onApprove,
  onDeny,
}: {
  request: PendingApproval;
  now: number;
  pending: boolean;
  onApprove: (request: PendingApproval) => void;
  onDeny: (request: PendingApproval) => void;
}) {
  const name = request.name ?? "Unnamed device";
  const kind = request.kind ? KIND_LABELS[request.kind].toLowerCase() : "device";
  return (
    <div role="status" className={NOTICE_CLASS}>
      <span className="flex flex-none text-status-attention">
        <DeviceIcon kind={request.kind} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-semibold text-fg">{name} requests access</span>
        <span className="text-label text-fg-subtle">
          Check the code on the {kind}:{" "}
          <span className="font-mono tracking-wider text-fg">{request.code}</span> · expires in{" "}
          {minutesLeft(request.expiresAt, now)} min
        </span>
      </span>
      <Button
        type="button"
        variant="secondary"
        size="small"
        disabled={pending}
        onClick={() => onDeny(request)}
      >
        Deny
      </Button>
      <Button
        type="button"
        variant="primary"
        size="small"
        disabled={pending}
        onClick={() => onApprove(request)}
      >
        Approve
      </Button>
    </div>
  );
}

/** "Ask before a new device connects": the second line says what the current value does (decisions 0143, 0165). */
export function ApprovalPolicyRow({
  policy,
  pending,
  onChange,
}: {
  policy: AccessPolicy;
  pending: boolean;
  onChange: (policy: AccessPolicy) => void;
}) {
  const id = useId();
  return (
    <SettingsRow
      label="Ask before a new device connects"
      htmlFor={id}
      description={
        policy === "approve"
          ? "A new device shows a code. It connects after you approve it here"
          : "Off: any device signed in to your account connects right away"
      }
    >
      <Switch
        id={id}
        size="md"
        checked={policy === "approve"}
        disabled={pending}
        onCheckedChange={(checked) => onChange(checked ? "approve" : "trust")}
      />
    </SettingsRow>
  );
}

/** The approval switch in its own group under the device rows: only mutable from a trusted device or the local environment CLI. */
export function ApprovalPolicySwitch({
  policy,
  pending,
  failed,
  onChange,
}: {
  policy: AccessPolicy;
  pending: boolean;
  failed: boolean;
  onChange: (policy: AccessPolicy) => void;
}) {
  return (
    <div className="mt-3.5 flex flex-col gap-2">
      {failed && (
        <Alert variant="destructive">
          <AlertDescription>Couldn't change the setting. Try again</AlertDescription>
        </Alert>
      )}
      <SettingsGroup>
        <ApprovalPolicyRow policy={policy} pending={pending} onChange={onChange} />
      </SettingsGroup>
    </div>
  );
}

function Command({ children }: { children: string }) {
  return <code className="font-mono text-label text-fg">{children}</code>;
}

/**
 * Pending approval screen: the Verification code, every place that can approve it, and the state of the wait.
 * `interrupted` keeps the code on screen while the connection to the computer is retried.
 */
export function WaitingForApproval({
  environmentName,
  deviceName,
  waiting,
  now,
  cancelling,
  interrupted = false,
  onCancel,
}: {
  environmentName: string;
  deviceName: string;
  waiting: WaitingApproval;
  now: number;
  cancelling: boolean;
  interrupted?: boolean;
  onCancel: () => void;
}) {
  return (
    <section
      aria-labelledby="approval-heading"
      className="mx-auto flex max-w-md flex-col gap-5 py-10"
    >
      <div className="flex flex-col gap-2">
        <h1 id="approval-heading" className="m-0 text-headline font-semibold">
          Waiting for {environmentName} approval
        </h1>
        <p className="m-0 text-body-lg text-fg-muted">
          New devices need approval. Approve this browser in Sigo on {environmentName}, or on any
          device that can already open it.
        </p>
      </div>
      <div className="flex flex-col items-center gap-2 rounded-card border border-line px-4 py-5">
        <span id="verification-code-label" className="text-label text-fg-muted">
          Verification code
        </span>
        <output
          aria-labelledby="verification-code-label"
          className="font-mono text-display font-semibold tracking-[0.12em] text-fg"
        >
          {waiting.code}
        </output>
        <span className="text-label text-fg-muted">
          Expires in {minutesLeft(waiting.expiresAt, now)} min; a new one is issued when it expires
        </span>
      </div>
      <ol className="m-0 flex list-none flex-col gap-2 p-0 text-body">
        <li className="flex gap-2">
          <span className="text-fg-muted">1</span>
          <span>Sigo there shows "{deviceName} requests access" with a code.</span>
        </li>
        <li className="flex gap-2">
          <span className="text-fg-muted">2</span>
          <span>If the codes match, click "Approve". This screen opens automatically.</span>
        </li>
      </ol>
      <p className="m-0 text-label leading-4.5 text-fg-muted">
        You can also use a terminal on {environmentName}: find the request with{" "}
        <Command>sigo device list</Command>, then run{" "}
        <Command>{"sigo device approve <device>"}</Command>.
      </p>
      <div className="flex items-center justify-between gap-3">
        <span role="status" className="text-body text-fg-muted">
          {interrupted
            ? `Connection lost. Trying to reach ${environmentName} again…`
            : "Waiting for approval…"}
        </span>
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={cancelling}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </section>
  );
}
