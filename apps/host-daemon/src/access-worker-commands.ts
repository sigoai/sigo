import {
  accessPolicySchema,
  approvalStatusSchema,
  challengeResponseSchema,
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
          name === "redeemGrant" || name === "decideApproval" ? 12_000 : 1_500,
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

const commands = {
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
    deviceAction.extend({ decision: z.enum(["approve", "deny"]) }),
    z.enum(["decided", "invalid_proof", "unknown_request", "service_unavailable"]),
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
  confirmDevice: command(
    deviceAction,
    z.enum(["confirmed", "invalid_proof", "unknown_device"]),
    ({ access }, input) => access.confirmDevice(input.session, input.proof, input.deviceId),
  ),
  revokeDevice: command(
    deviceAction,
    z.enum(["revoked", "invalid_proof", "current_device"]),
    ({ access }, input) => access.revokeDevice(input.session, input.proof, input.deviceId),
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
    ({ access, gatewayCredentials, syncPush }, input) => {
      const applied = access.registerNotificationDevice(
        input.session,
        input.proof,
        (database, device) =>
          writePushRegistration(
            database,
            "notifications",
            device,
            input.registration,
            gatewayCredentials,
          ),
      );
      if (applied) syncPush();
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
