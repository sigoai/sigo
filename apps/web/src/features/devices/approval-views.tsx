import type { AccessPolicy, PendingApproval } from "@sigo/access/contract";

import {
  Alert,
  AlertDescription,
  Button,
  SettingsGroup,
  SettingsRow,
  Switch,
} from "../../ui/index.ts";
import type { WaitingApproval } from "../environment/remote-access.ts";
import { DeviceIcon, KIND_LABELS } from "./device-views.tsx";

// "New-device approval": request banners and toggle on a Trusted device (showRequest branch and bottom
// switch of DeskDevices), plus the pending-approval screen on the new device (Web counterpart of IOSStateApproval).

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
}: {
  requests: readonly PendingApproval[];
  now: number;
  pending: boolean;
  failed: boolean;
  onApprove: (deviceId: string) => void;
  onDeny: (deviceId: string) => void;
}) {
  if (requests.length === 0 && !failed) return null;
  return (
    <SettingsGroup>
      {failed && (
        <Alert variant="destructive">
          <AlertDescription>
            Action did not complete. The request may have expired—please try again.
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
    </SettingsGroup>
  );
}

/** Single "X requests access" banner (DeskDevices showRequest): attention tint background, monospace verification code. */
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
  onApprove: (deviceId: string) => void;
  onDeny: (deviceId: string) => void;
}) {
  const name = request.name ?? "Unnamed device";
  const kind = request.kind ? KIND_LABELS[request.kind].toLowerCase() : "device";
  return (
    <div
      role="status"
      className="flex items-center gap-3 bg-status-attention-dim px-4 py-3 text-body not-first:border-t not-first:border-line-hair"
    >
      <span className="grid size-8 flex-none place-items-center rounded-tile bg-surface-card text-status-attention">
        <DeviceIcon kind={request.kind} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium text-fg">{name} requests access</span>
        <span className="text-body-sm text-fg-muted">
          Check the verification code on the {kind}{" "}
          <span className="font-mono tracking-wider text-fg">{request.code}</span> · expires in{" "}
          {minutesLeft(request.expiresAt, now)} min
        </span>
      </span>
      <Button
        type="button"
        variant="secondary"
        size="small"
        disabled={pending}
        onClick={() => onDeny(request.deviceId)}
      >
        Deny
      </Button>
      <Button
        type="button"
        variant="accent"
        size="small"
        disabled={pending}
        onClick={() => onApprove(request.deviceId)}
      >
        Approve
      </Button>
    </div>
  );
}

/** Toggle row for new-device approval: title, description, and role=switch. */
export function ApprovalPolicyRow({
  policy,
  pending,
  onChange,
}: {
  policy: AccessPolicy;
  pending: boolean;
  onChange: (policy: AccessPolicy) => void;
}) {
  return (
    <SettingsRow
      label="New-device approval"
      description="When off, devices signed in to your account can connect directly. When on, even if your account is compromised, new devices must check a short code here before they can get in."
    >
      <Switch
        size="md"
        aria-label="New-device approval"
        checked={policy === "approve"}
        disabled={pending}
        onCheckedChange={(checked) => onChange(checked ? "approve" : "trust")}
      />
    </SettingsRow>
  );
}

/** New-device approval switch: only mutable from a trusted device or the local environment CLI. */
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
    <div className="flex flex-col gap-2">
      {failed && (
        <Alert variant="destructive">
          <AlertDescription>Failed to update setting. Please try again.</AlertDescription>
        </Alert>
      )}
      <SettingsGroup>
        <ApprovalPolicyRow policy={policy} pending={pending} onChange={onChange} />
      </SettingsGroup>
    </div>
  );
}

/** Pending approval screen showing the verification code until approved or canceled. */
export function WaitingForApproval({
  environmentName,
  deviceName,
  waiting,
  now,
  cancelling,
  onCancel,
}: {
  environmentName: string;
  deviceName: string;
  waiting: WaitingApproval;
  now: number;
  cancelling: boolean;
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
          This computer has new-device approval on. Check the code below on the computer or any
          connected device.
        </p>
      </div>
      <div className="flex flex-col items-center gap-2 rounded-card border border-line px-4 py-5">
        <span id="verification-code-label" className="text-body-sm text-fg-muted">
          Verification code
        </span>
        <output
          aria-labelledby="verification-code-label"
          className="font-mono text-display font-semibold tracking-[0.12em] text-fg"
        >
          {waiting.code}
        </output>
        <span className="text-body-sm text-fg-muted">
          Expires in {minutesLeft(waiting.expiresAt, now)} min; a new one is issued when it expires
        </span>
      </div>
      <ol className="m-0 flex list-none flex-col gap-2 p-0 text-body">
        <li className="flex gap-2">
          <span className="text-fg-muted">1</span>
          <span>Sigo on the computer will show "{deviceName} requests access"</span>
        </li>
        <li className="flex gap-2">
          <span className="text-fg-muted">2</span>
          <span>If the codes match, click "Approve". This screen opens automatically.</span>
        </li>
      </ol>
      <div className="flex items-center justify-between gap-3">
        <span role="status" className="text-body text-fg-muted">
          Waiting for approval…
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
