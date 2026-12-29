import { signal } from "nsh";
import type { OperationApprovalSliceVm, SidebarInboxSliceVm, WaitingSliceVm } from "sigo-native";

/** A new device or an operation that waits for approval, on the Computer that asks. */
export interface RequestRef {
  readonly kind: "device" | "operation";
  readonly environmentId: string;
  /** The device, or the request of the operation. */
  readonly id: string;
}

export type WaitingDevice = NonNullable<WaitingSliceVm["things"][number]["device"]>;

/** The one whose card is open over the page. */
export const openedRequest = signal<RequestRef | null>(null);

/** Opens the card of a request, from its row or from `Next` (rule A18). */
export function showRequest(request: RequestRef): void {
  openedRequest.set(request);
}

/** The new devices that wait to be let in, on any computer. */
export function waitingDevices(waiting: WaitingSliceVm | undefined): readonly WaitingDevice[] {
  return (waiting?.things ?? []).flatMap(({ device }) => device ?? []);
}

export function deviceOf(
  waiting: WaitingSliceVm | undefined,
  { environmentId, id }: RequestRef,
): WaitingDevice | undefined {
  return waitingDevices(waiting).find(
    (device) => device.environmentId === environmentId && device.deviceId === id,
  );
}

export function operationOf(
  inbox: SidebarInboxSliceVm | undefined,
  { environmentId, id }: RequestRef,
): OperationApprovalSliceVm | undefined {
  return inbox?.approvals.find(
    (approval) => approval.environmentId === environmentId && approval.id === id,
  );
}

/** Whether a Computer says now what it asks. About any other nobody can say that a request is over. */
export function answersNow(waiting: WaitingSliceVm | undefined, request: RequestRef): boolean {
  const computer = waiting?.answering.find(
    ({ environmentId }) => environmentId === request.environmentId,
  );
  return computer !== undefined && (request.kind === "device" || computer.inbox);
}

/** What a Computer last said about a new device. */
export interface DeviceSaid {
  /** It cannot take an answer now. */
  readonly held: boolean;
  readonly over: boolean;
  /** How it was answered, when the Computer says so. */
  readonly approved: boolean | null;
}

/** `before` stands while the Computer does not answer. `code` is the one that was compared. */
export function deviceSaid(
  waiting: WaitingSliceVm | undefined,
  request: RequestRef,
  code: string,
  before: DeviceSaid | undefined,
): DeviceSaid {
  if (!answersNow(waiting, request)) {
    const over = before?.over ?? false;
    return { held: !over, over, approved: before?.approved ?? null };
  }
  const answered = waiting?.answeredDevices.find(
    ({ environmentId, deviceId }) =>
      environmentId === request.environmentId && deviceId === request.id,
  );
  // With another code it is another request.
  const over = deviceOf(waiting, request)?.code !== code;
  return { held: false, over, approved: over ? (answered?.approved ?? null) : null };
}

/** How the card of a device says that it is over. */
export function deviceOutcome(approved: boolean | null, expired: boolean): string {
  if (approved !== null) return approved ? "Approved" : "Denied";
  return expired
    ? "Expired. The device can ask again with a new code"
    : "No longer waiting for approval";
}
