import {
  accessPolicySchema,
  approvalStatusSchema,
  challengeResponseSchema,
  channelGrantSchema,
  channelTicketSchema,
  issuedTicketSchema,
  ownerDeviceActionSchema,
  ownerDeviceCommandSchema,
  ownerDeviceResultSchema,
  ownerDevicesSchema,
  pendingApprovalSchema,
  ticketStatusSchema,
  trustedDevicesSchema,
} from "@sigo/access/contract";
import type { Access } from "@sigo/access/server";
import { pushRegistrationForGatewaySchema } from "@sigo/notifications/contract";
import { writePushRegistration } from "@sigo/notifications/server";
import { z } from "zod";

import {
  AccessUnavailable,
  type AccessOperations,
  type PushRegistrationAuthority,
} from "./access-authority.ts";
import type { WorkerProcess } from "./worker-process.ts";
import { requestWorkerJson } from "./worker-transport.ts";

interface Authority {
  readonly access: Access;
  readonly gatewayCredentials: boolean;
  readonly syncPush: () => void;
}

function command<Input, Output>(
  input: z.ZodType<Input>,
  output: z.ZodType<Output>,
  run: (authority: Authority, input: Input, signal: AbortSignal) => Output | Promise<Output>,
) {
  return {
    async handle(
      authority: Authority,
      raw: unknown,
      signal: AbortSignal,
    ): Promise<object | undefined> {
      const parsed = input.safeParse(raw);
      if (!parsed.success) return;
      signal.throwIfAborted();
      return { result: output.parse(await run(authority, parsed.data, signal)) };
    },
    async call(
      worker: WorkerProcess,
      name: string,
      body: Input,
      signal?: AbortSignal,
    ): Promise<Output> {
      try {
        const timeout = AbortSignal.timeout(
          ["redeemChannelGrant", "decideChannelApproval"].includes(name) ? 12_000 : 1_500,
        );
        const lifetime = AbortSignal.any([worker.signal, timeout, ...(signal ? [signal] : [])]);
        const raw = await requestWorkerJson(worker.path, `/access/${name}`, body ?? null, lifetime);
        lifetime.throwIfAborted();
        return z.object({ result: output }).parse(raw).result;
      } catch {
        throw new AccessUnavailable();
      }
    },
  };
}

const session = challengeResponseSchema.shape.challenge;
const deviceId = ownerDeviceActionSchema.shape.deviceId;
const issuedTicket = issuedTicketSchema.pick({ ticket: true, expiresAt: true });
// JSON omits undefined results from the worker reply envelope.
const voidReply = z.undefined().optional();
const empty = z.null();
const bool = z.boolean();

const channelPoint = z.string().regex(/^B[A-Za-z0-9_-]{85}[AEIMQUYcgkosw048]$/);
const approvalDecision = z.enum([
  "decided",
  "invalid_proof",
  "unknown_request",
  "service_unavailable",
]);
const decisions = z.enum(["approve", "deny"]);
const channelDeviceAction = z.strictObject({ actingDeviceId: deviceId, deviceId });
const confirmResult = z.enum(["confirmed", "invalid_proof", "unknown_device"]);
const revokeResult = z.enum(["revoked", "invalid_proof", "current_device"]);

function writeRegistration(
  authority: Authority,
  registration: z.infer<typeof pushRegistrationForGatewaySchema>,
) {
  return (database: Parameters<typeof writePushRegistration>[0], device: string) =>
    writePushRegistration(
      database,
      "notifications",
      device,
      registration,
      authority.gatewayCredentials,
    );
}

const commands = {
  redeemChannelGrant: command(
    z.strictObject({
      redemption: channelGrantSchema,
      point: channelPoint,
      commitment: session,
      challenge: session,
    }),
    z.union([
      z.strictObject({ trusted: z.literal(true) }),
      z.strictObject({ pending: z.strictObject({ session, expiresAt: z.number().int() }) }),
      z.enum(["invalid_grant", "device_revoked", "service_unavailable"]),
    ]),
    async ({ access }, { redemption, point, commitment, challenge }, signal) => {
      const result = await access.redeemChannelGrant(
        redemption,
        {
          publicKey: Buffer.from(point, "base64url"),
          commitment,
          challenge,
        },
        signal,
      );
      // Older serving supervisors use the existing IPC field for the pending approval receipt.
      if (typeof result === "object" && "pending" in result)
        return {
          pending: { session: result.pending.receipt, expiresAt: result.pending.expiresAt },
        };
      return result;
    },
  ),
  redeemChannelTicket: command(
    z.strictObject({ redemption: channelTicketSchema, point: channelPoint }),
    z.enum(["trusted", "invalid_ticket", "device_revoked"]),
    ({ access }, { redemption, point }, signal) =>
      access.redeemChannelTicket(redemption, Buffer.from(point, "base64url"), signal),
  ),
  decideChannelApproval: command(
    channelDeviceAction.extend({ decision: decisions }),
    approvalDecision,
    ({ access }, input, signal) =>
      access.decideChannelApproval(input.actingDeviceId, input.deviceId, input.decision, signal),
  ),
  channelTrustedDevices: command(deviceId, trustedDevicesSchema.optional(), ({ access }, id) =>
    access.channelTrustedDevices(id),
  ),
  recordChannelActivity: command(
    z.strictObject({ deviceId, enrollment: z.number().int().nullable() }),
    voidReply,
    ({ access }, { deviceId, enrollment }) => access.recordChannelActivity(deviceId, enrollment),
  ),
  changeChannelPolicy: command(
    z.strictObject({ deviceId, policy: accessPolicySchema }),
    bool,
    ({ access }, input) => access.changeChannelPolicy(input.deviceId, input.policy),
  ),
  confirmChannelDevice: command(channelDeviceAction, confirmResult, ({ access }, input) =>
    access.confirmChannelDevice(input.actingDeviceId, input.deviceId),
  ),
  revokeChannelDevice: command(channelDeviceAction, revokeResult, ({ access }, input) =>
    access.revokeChannelDevice(input.actingDeviceId, input.deviceId),
  ),
  registerChannelPush: command(
    z.strictObject({ deviceId, registration: pushRegistrationForGatewaySchema }),
    bool,
    (authority, input) => {
      const applied = authority.access.registerChannelNotificationDevice(
        input.deviceId,
        writeRegistration(authority, input.registration),
      );
      if (applied) authority.syncPush();
      return applied;
    },
  ),
  issueTicket: command(empty, issuedTicket, ({ access }) => access.issueTicket()),
  ticketStatus: command(session, ticketStatusSchema, ({ access }, ticket) =>
    access.ticketStatus(ticket),
  ),
  cancelTicket: command(session, voidReply, ({ access }, ticket) => access.cancelTicket(ticket)),
  approvalStatus: command(session, approvalStatusSchema, ({ access }, value) =>
    access.approvalStatus(value),
  ),
  setLocalPolicy: command(accessPolicySchema, voidReply, ({ access }, policy) =>
    access.setLocalPolicy(policy),
  ),
  approveLocal: command(
    z.strictObject({
      deviceId,
      expected: pendingApprovalSchema.pick({ code: true, expiresAt: true }).optional(),
    }),
    bool,
    ({ access }, input) => access.approveLocal(input.deviceId, input.expected),
  ),
  denyLocal: command(deviceId, bool, ({ access }, id) => access.denyLocal(id)),
  ownerDevices: command(empty, ownerDevicesSchema, ({ access }) => access.ownerDevices()),
  runOwnerDeviceCommand: command(
    ownerDeviceCommandSchema,
    ownerDeviceResultSchema,
    ({ access }, input) => access.runOwnerDeviceCommand(input),
  ),
  confirmLocalDevice: command(deviceId, bool, ({ access }, id) => access.confirmLocalDevice(id)),
  revokeKnownLocalDevice: command(deviceId, bool, ({ access }, id) =>
    access.revokeKnownLocalDevice(id),
  ),
  restoreLocalDevice: command(deviceId, bool, ({ access }, id) => access.restoreLocalDevice(id)),
  // Keep the supervisor IPC route while older v2 supervisors are still serving.
  disconnect: command(session, voidReply, ({ access }, value) =>
    access.clearApprovalReceipt(value),
  ),
};

function isCommand(command: string): command is keyof typeof commands {
  return Object.hasOwn(commands, command);
}

export async function handleAccessWorkerCommand(
  authority: Authority,
  name: string,
  input: unknown,
  signal: AbortSignal,
): Promise<object | undefined> {
  return isCommand(name) ? commands[name].handle(authority, input, signal) : undefined;
}

export function createAccessWorkerClient(
  current: () => WorkerProcess | undefined,
): AccessOperations & PushRegistrationAuthority {
  function invoke<Input, Output>(
    name: keyof typeof commands,
    command: {
      call(
        worker: WorkerProcess,
        name: string,
        input: Input,
        signal?: AbortSignal,
      ): Promise<Output>;
    },
    input: Input,
    signal?: AbortSignal,
  ): Promise<Output> {
    const worker = current();
    if (!worker || worker.signal.aborted) return Promise.reject(new AccessUnavailable());
    return command.call(worker, name, input, signal).then((value) => {
      if (current() !== worker || worker.signal.aborted) throw new AccessUnavailable();
      return value;
    });
  }

  return {
    async redeemChannelGrant(redemption, { publicKey, commitment, challenge }, signal) {
      const result = await invoke(
        "redeemChannelGrant",
        commands.redeemChannelGrant,
        { redemption, point: Buffer.from(publicKey).toString("base64url"), commitment, challenge },
        signal,
      );
      if (typeof result === "object" && "pending" in result)
        return {
          pending: { receipt: result.pending.session, expiresAt: result.pending.expiresAt },
        };
      return result;
    },
    redeemChannelTicket: (redemption, publicKey, signal) =>
      invoke(
        "redeemChannelTicket",
        commands.redeemChannelTicket,
        {
          redemption,
          point: Buffer.from(publicKey).toString("base64url"),
        },
        signal,
      ),
    decideChannelApproval: (actingDeviceId, deviceId, decision, signal) =>
      invoke(
        "decideChannelApproval",
        commands.decideChannelApproval,
        { actingDeviceId, deviceId, decision },
        signal,
      ),
    channelTrustedDevices: (id) =>
      invoke("channelTrustedDevices", commands.channelTrustedDevices, id),
    recordChannelActivity: (deviceId, enrollment) =>
      invoke("recordChannelActivity", commands.recordChannelActivity, { deviceId, enrollment }),
    changeChannelPolicy: (deviceId, policy) =>
      invoke("changeChannelPolicy", commands.changeChannelPolicy, { deviceId, policy }),
    confirmChannelDevice: (actingDeviceId, deviceId) =>
      invoke("confirmChannelDevice", commands.confirmChannelDevice, { actingDeviceId, deviceId }),
    revokeChannelDevice: (actingDeviceId, deviceId) =>
      invoke("revokeChannelDevice", commands.revokeChannelDevice, { actingDeviceId, deviceId }),
    registerChannelPush: (deviceId, registration) =>
      invoke("registerChannelPush", commands.registerChannelPush, { deviceId, registration }),
    issueTicket: () => invoke("issueTicket", commands.issueTicket, null),
    ticketStatus: (ticket) => invoke("ticketStatus", commands.ticketStatus, ticket),
    cancelTicket: (ticket) => invoke("cancelTicket", commands.cancelTicket, ticket),
    approvalStatus: (session) => invoke("approvalStatus", commands.approvalStatus, session),
    setLocalPolicy: (policy) => invoke("setLocalPolicy", commands.setLocalPolicy, policy),
    approveLocal: (deviceId, expected) =>
      invoke("approveLocal", commands.approveLocal, { deviceId, expected }),
    denyLocal: (deviceId) => invoke("denyLocal", commands.denyLocal, deviceId),
    ownerDevices: () => invoke("ownerDevices", commands.ownerDevices, null),
    runOwnerDeviceCommand: (input) =>
      invoke("runOwnerDeviceCommand", commands.runOwnerDeviceCommand, input),
    confirmLocalDevice: (deviceId) =>
      invoke("confirmLocalDevice", commands.confirmLocalDevice, deviceId),
    revokeKnownLocalDevice: (deviceId) =>
      invoke("revokeKnownLocalDevice", commands.revokeKnownLocalDevice, deviceId),
    restoreLocalDevice: (deviceId) =>
      invoke("restoreLocalDevice", commands.restoreLocalDevice, deviceId),
    clearApprovalReceipt: (receipt) => invoke("disconnect", commands.disconnect, receipt),
  };
}
