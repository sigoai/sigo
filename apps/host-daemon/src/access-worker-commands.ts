import {
  accessPolicySchema,
  approvalStatusSchema,
  challengeResponseSchema,
  channelGrantSchema,
  channelTicketSchema,
  grantRedemptionSchema,
  issuedTicketSchema,
  ownerDeviceActionSchema,
  ownerDeviceCommandSchema,
  ownerDeviceResultSchema,
  ownerDevicesSchema,
  pendingApprovalSchema,
  proofSchema,
  purposeSchema,
  ticketRedemptionSchema,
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
          ["redeemGrant", "decideApproval", "redeemChannelGrant", "decideChannelApproval"].includes(
            name,
          )
            ? 12_000
            : 1_500,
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
const suppliedSession = z.string().min(1).max(4096);
const deviceId = ownerDeviceActionSchema.shape.deviceId;
const deviceAction = z.strictObject({ session, proof: proofSchema, deviceId });
const proofRequest = z.strictObject({ session, proof: proofSchema });
const issuedTicket = issuedTicketSchema.pick({ ticket: true, expiresAt: true });
const trustedSession = z.strictObject({ session });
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
    ({ access }, { redemption, point, commitment, challenge }, signal) =>
      access.redeemChannelGrant(
        redemption,
        {
          publicKey: Buffer.from(point, "base64url"),
          commitment,
          challenge,
        },
        signal,
      ),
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
  issueChallenge: command(
    z.strictObject({
      purpose: purposeSchema,
      session: session.optional(),
      commitment: session.optional(),
    }),
    session.optional(),
    ({ access }, input) => access.issueChallenge(input.purpose, input.session, input.commitment),
  ),
  redeemGrant: command(
    grantRedemptionSchema,
    z.union([
      trustedSession,
      z.strictObject({ pending: z.strictObject({ session, expiresAt: z.number().int() }) }),
      z.enum(["invalid_grant", "device_revoked", "service_unavailable"]),
    ]),
    ({ access }, input, signal) => access.redeemGrant(input, signal),
  ),
  issueTicket: command(empty, issuedTicket, ({ access }) => access.issueTicket()),
  redeemTicket: command(
    ticketRedemptionSchema,
    z.union([trustedSession, z.enum(["invalid_ticket", "device_revoked"])]),
    ({ access }, input) => access.redeemTicket(input),
  ),
  ticketStatus: command(session, ticketStatusSchema, ({ access }, ticket) =>
    access.ticketStatus(ticket),
  ),
  cancelTicket: command(session, voidReply, ({ access }, ticket) => access.cancelTicket(ticket)),
  approvalStatus: command(session, approvalStatusSchema, ({ access }, value) =>
    access.approvalStatus(value),
  ),
  changePolicy: command(
    proofRequest.extend({ policy: accessPolicySchema }),
    bool,
    ({ access }, input) => access.changePolicy(input.session, input.proof, input.policy),
  ),
  setLocalPolicy: command(accessPolicySchema, voidReply, ({ access }, policy) =>
    access.setLocalPolicy(policy),
  ),
  decideApproval: command(
    deviceAction.extend({ decision: decisions }),
    approvalDecision,
    ({ access }, input) =>
      access.decideApproval(input.session, input.proof, input.deviceId, input.decision),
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
  connect: command(proofSchema, session.optional(), ({ access }, proof) => access.connect(proof)),
  authorizeSession: command(
    proofRequest.extend({
      purpose: z.enum([
        "directory",
        "observe",
        "inbox",
        "operation-approval",
        "bots",
        "push-register",
        "layout-read",
        "layout-edit",
        "runtime-update",
        "cli-agent-read",
        "cli-agent-write",
        "cli-terminal-write",
      ]),
    }),
    bool,
    ({ access }, input) => access.authorizeSession(input.purpose, input.session, input.proof),
  ),
  authorizeNotificationDevice: command(
    proofRequest.extend({ agent: z.literal(true).optional() }),
    deviceId.optional(),
    ({ access }, input) =>
      access.authorizeNotificationDevice(
        input.agent ? "cli-agent-write" : "inbox",
        input.session,
        input.proof,
      ),
  ),
  trustedDevices: command(proofRequest, trustedDevicesSchema.optional(), ({ access }, input) =>
    access.trustedDevices(input.session, input.proof),
  ),
  confirmDevice: command(deviceAction, confirmResult, ({ access }, input) =>
    access.confirmDevice(input.session, input.proof, input.deviceId),
  ),
  revokeDevice: command(deviceAction, revokeResult, ({ access }, input) =>
    access.revokeDevice(input.session, input.proof, input.deviceId),
  ),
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
  disconnect: command(suppliedSession, voidReply, ({ access }, value) => access.disconnect(value)),
  registerPush: command(
    proofRequest.extend({ registration: pushRegistrationForGatewaySchema }),
    bool,
    (authority, input) => {
      const applied = authority.access.registerNotificationDevice(
        input.session,
        input.proof,
        writeRegistration(authority, input.registration),
      );
      if (applied) authority.syncPush();
      return applied;
    },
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
    redeemChannelGrant: (redemption, { publicKey, commitment, challenge }, signal) =>
      invoke(
        "redeemChannelGrant",
        commands.redeemChannelGrant,
        {
          redemption,
          point: Buffer.from(publicKey).toString("base64url"),
          commitment,
          challenge,
        },
        signal,
      ),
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
    changeChannelPolicy: (deviceId, policy) =>
      invoke("changeChannelPolicy", commands.changeChannelPolicy, { deviceId, policy }),
    confirmChannelDevice: (actingDeviceId, deviceId) =>
      invoke("confirmChannelDevice", commands.confirmChannelDevice, { actingDeviceId, deviceId }),
    revokeChannelDevice: (actingDeviceId, deviceId) =>
      invoke("revokeChannelDevice", commands.revokeChannelDevice, { actingDeviceId, deviceId }),
    registerChannelPush: (deviceId, registration) =>
      invoke("registerChannelPush", commands.registerChannelPush, { deviceId, registration }),
    issueChallenge: (purpose, session, commitment) =>
      invoke("issueChallenge", commands.issueChallenge, { purpose, session, commitment }),
    redeemGrant: (input, signal) => invoke("redeemGrant", commands.redeemGrant, input, signal),
    issueTicket: () => invoke("issueTicket", commands.issueTicket, null),
    redeemTicket: (input) => invoke("redeemTicket", commands.redeemTicket, input),
    ticketStatus: (ticket) => invoke("ticketStatus", commands.ticketStatus, ticket),
    cancelTicket: (ticket) => invoke("cancelTicket", commands.cancelTicket, ticket),
    approvalStatus: (session) => invoke("approvalStatus", commands.approvalStatus, session),
    changePolicy: (session, proof, policy) =>
      invoke("changePolicy", commands.changePolicy, { session, proof, policy }),
    setLocalPolicy: (policy) => invoke("setLocalPolicy", commands.setLocalPolicy, policy),
    decideApproval: (session, proof, deviceId, decision) =>
      invoke("decideApproval", commands.decideApproval, { session, proof, deviceId, decision }),
    approveLocal: (deviceId, expected) =>
      invoke("approveLocal", commands.approveLocal, { deviceId, expected }),
    denyLocal: (deviceId) => invoke("denyLocal", commands.denyLocal, deviceId),
    connect: (proof) => invoke("connect", commands.connect, proof),
    authorizeSession: (purpose, session, proof) =>
      invoke("authorizeSession", commands.authorizeSession, { purpose, session, proof }),
    authorizeNotificationDevice: (purpose, session, proof) =>
      invoke("authorizeNotificationDevice", commands.authorizeNotificationDevice, {
        session,
        proof,
        ...(purpose === "cli-agent-write" && { agent: true }),
      }),
    trustedDevices: (session, proof) =>
      invoke("trustedDevices", commands.trustedDevices, { session, proof }),
    confirmDevice: (session, proof, deviceId) =>
      invoke("confirmDevice", commands.confirmDevice, { session, proof, deviceId }),
    revokeDevice: (session, proof, deviceId) =>
      invoke("revokeDevice", commands.revokeDevice, { session, proof, deviceId }),
    ownerDevices: () => invoke("ownerDevices", commands.ownerDevices, null),
    runOwnerDeviceCommand: (input) =>
      invoke("runOwnerDeviceCommand", commands.runOwnerDeviceCommand, input),
    confirmLocalDevice: (deviceId) =>
      invoke("confirmLocalDevice", commands.confirmLocalDevice, deviceId),
    revokeKnownLocalDevice: (deviceId) =>
      invoke("revokeKnownLocalDevice", commands.revokeKnownLocalDevice, deviceId),
    restoreLocalDevice: (deviceId) =>
      invoke("restoreLocalDevice", commands.restoreLocalDevice, deviceId),
    disconnect: (session) => invoke("disconnect", commands.disconnect, session),
    registerPush: (session, proof, registration) =>
      invoke("registerPush", commands.registerPush, { session, proof, registration }),
  };
}
