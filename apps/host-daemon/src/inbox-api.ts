import { proofSchema } from "@sigo/access/contract";
import {
  INBOX_PATHS,
  inboxTargetSchema,
  pushRegistrationForGatewaySchema,
} from "@sigo/notifications/contract";
import { resolveAlert } from "@sigo/notifications/server";
import {
  inboxMarkRequestSchema,
  inboxPreviewRequestSchema,
  inboxReplyRequestSchema,
  inboxResumeRequestSchema,
  inboxSubscriptionRequestSchema,
  INBOX_SUBSCRIPTION_PATH,
  OPERATION_APPROVAL_PATH,
  operationApprovalDecisionSchema,
  requestIdentity,
  type ControlHolder,
  type InboxRequest,
} from "@sigo/terminals/contract";
import { markAgentSeen, previewRequest, readInbox, replyToRequest } from "@sigo/terminals/server";

import type {
  ApiOptions,
  ApiRoute,
  DeviceContext,
  DeviceHandler,
  OwnerHandler,
} from "./api-context.ts";
import { channelAccess, deviceAccess } from "./device-api.ts";
import { type ApiResponse, readJson, reject, send, writeResponse } from "./http-io.ts";
import { streamInboxTopic } from "./inbox-topic.ts";
import { streamInbox, type WorkbenchAccess } from "./workbench.ts";

// Inbox and push registration (ADR-0007, ADR-0014). Local owner sends no proof and replies as "This computer";
// Trusted devices include device proof on every call, reply as the device, and record alert delivery and read state.
// Push registration belongs to Trusted devices only.

/** Maximum wait time for core during a Quick reply (verify, send, and re-read round trips). */
const QUICK_REPLY_TIMEOUT_MS = 15_000;

/**
 * Quick reply endpoints: `preview` verifies the Request and returns trailing lines; `reply` verifies, takes control as this device, and sends.
 * On a Stale request, both return 200 with stale details (who handled it, when, and current agent state) without sending any bytes.
 */
async function quickReply(
  path: string,
  response: ApiResponse,
  { coreSessions, environmentId, terminalControl, watchCore }: ApiOptions,
  body: unknown,
  device: {
    holder: ControlHolder;
    active: () => boolean;
    watchSession?: (controller: AbortController) => () => void;
    replied: (request: InboxRequest) => void;
  },
): Promise<void> {
  const reply = path === INBOX_PATHS.reply ? inboxReplyRequestSchema.safeParse(body) : undefined;
  const preview = reply ? undefined : inboxPreviewRequestSchema.safeParse(body);
  if (!(reply ?? preview)?.success) return reject(response, 400, "invalid_request");
  const controller = new AbortController();
  const unwatch = watchCore(controller);
  const unwatchSession = device.watchSession?.(controller);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(QUICK_REPLY_TIMEOUT_MS)]);
  const context = { coreSessions, environmentId, control: terminalControl };
  try {
    if (!device.active()) return reject(response, 401, "session_required");
    // Record that this device is replying first: once core state changes after sending, the push loop withdraws alerts, and this device should not receive "handled elsewhere".
    // If the Request is already stale, it receives the local stale notice and also needs no withdrawal alert.
    if (reply?.success) device.replied(reply.data.request);
    const result = reply?.success
      ? await replyToRequest(context, reply.data.request, reply.data.input, device.holder, signal)
      : preview?.success
        ? await previewRequest(context, preview.data.request, signal)
        : undefined;
    if (!result) return reject(response, 400, "invalid_request");
    if (result === "outcome_unknown") {
      return send(response, 504, { error: "outcome_unknown", outcomeUnknown: true });
    }
    // The reply may have already been sent: if the session ended meanwhile, avoid returning 401 so the client does not reconnect and resend the same input.
    if (!device.active())
      return reply
        ? reject(response, 410, "session_ended")
        : reject(response, 401, "session_required");
    if (result === "core_unavailable") return reject(response, 503, result);
    return send(response, 200, result);
  } finally {
    unwatchSession?.();
    unwatch();
  }
}

async function applyInboxMark(
  response: ApiResponse,
  { marks, coreSessions, environmentId, watchCore }: ApiOptions,
  body: unknown,
  active: () => boolean,
): Promise<void> {
  const parsed =
    typeof body === "object" && body && "mark" in body
      ? inboxMarkRequestSchema.safeParse(body.mark)
      : undefined;
  if (!parsed?.success || parsed.data.entry.reference.environmentId !== environmentId)
    return reject(response, 400, "invalid_request");
  const { action, entry } = parsed.data;
  if (action === "read" && (entry.state === "done" || entry.state === "idle")) {
    const controller = new AbortController();
    const unwatch = watchCore(controller);
    try {
      await markAgentSeen(
        coreSessions,
        environmentId,
        entry,
        active,
        AbortSignal.any([controller.signal, AbortSignal.timeout(QUICK_REPLY_TIMEOUT_MS)]),
      );
    } catch {
      return reject(response, 503, "core_unavailable");
    } finally {
      unwatch();
    }
  } else {
    marks.mark(action, entry);
  }
  return send(response, 200, { marked: true });
}

// ---- Local owner ----

const ownerInbox: OwnerHandler = async ({ response, options }) => {
  const projected = options.inbox.current();
  if (!projected) return reject(response, 503, "core_unavailable");
  return send(response, 200, projected.inbox);
};

const ownerQuickReply: OwnerHandler = async ({ request, response, options, caller, path }) =>
  quickReply(path, response, options, await readJson(request), {
    holder: { kind: "computer" },
    active: caller.active,
    replied: () => undefined,
  });

const ownerOpen: OwnerHandler = async ({ request, response, options, caller }) => {
  const target = inboxTargetSchema.safeParse(await readJson(request));
  if (!target.success) return reject(response, 400, "invalid_request");
  // Alert deliveries belong to devices only; Local owner opens by Request or Terminal only.
  if ("deliveryId" in target.data) return reject(response, 404, "delivery_unavailable");
  const pending = "request" in target.data ? target.data.request : target.data.terminal;
  const result = await readInbox(options.coreSessions, options.environmentId).then(
    (inbox) => inbox.resolve(pending),
    () => ({ status: "core_unavailable" }) as const,
  );
  if (!caller.active()) return reject(response, 401, "session_required");
  return send(response, 200, result);
};

// ---- Trusted device ----

/** Trusted device Inbox request: active session, notification device verified with a valid proof, and raw request body. */
type DeviceInboxHandler = (
  context: DeviceContext,
  device: string,
  body: unknown,
  access: WorkbenchAccess,
) => Promise<void>;

/** Trusted device Inbox routes require a current session and a fresh Inbox proof. */
function deviceInbox(run: DeviceInboxHandler): DeviceHandler {
  return async (context) => {
    const { request, response, options, session, channel } = context;
    if (channel) {
      const auth = channelAccess(channel, options);
      if (!auth.active()) return reject(response, 401, "session_required");
      const body = await readJson(request);
      if (!auth.active()) return reject(response, 401, "session_required");
      return run(context, channel.deviceId, body, auth);
    }
    if (!session || !options.access.hasSession(session))
      return reject(response, 401, "session_required");
    const body = await readJson(request);
    const proof = proofSchema.safeParse(body);
    if (!proof.success) return reject(response, 400, "invalid_request");
    const device = await options.access.authorizeNotificationDevice("inbox", session, proof.data);
    if (!device || !options.access.hasSession(session))
      return reject(response, 403, "invalid_proof");
    return run(context, device, body, deviceAccess(context));
  };
}

const devicePushRegister: DeviceHandler = async ({
  request,
  response,
  options,
  session,
  channel,
}) => {
  if (channel ? !channel.active() : !session || !options.access.hasSession(session))
    return reject(response, 401, "session_required");
  const body = await readJson(request);
  const registration = pushRegistrationForGatewaySchema.safeParse(body);
  if (!registration.success) return reject(response, 400, "invalid_request");
  let applied: boolean;
  if (channel) {
    if (!channel.active()) return reject(response, 401, "session_required");
    applied = await options.registerChannelPush(channel.deviceId, registration.data);
  } else {
    const proof = proofSchema.safeParse(body);
    if (!proof.success || !session) return reject(response, 400, "invalid_request");
    applied = await options.registerPush(session, proof.data, registration.data);
  }
  if (!applied) return reject(response, 403, "invalid_proof");
  return send(response, 200, { registered: true });
};

const deviceInboxList = deviceInbox(async ({ response, options }) => {
  const projected = options.inbox.current();
  if (!projected) return reject(response, 503, "core_unavailable");
  return send(response, 200, projected.inbox);
});

const deviceMark = deviceInbox(async ({ response, options }, _device, body, auth) =>
  applyInboxMark(response, options, body, auth.active),
);

const deviceQuickReply = deviceInbox(async ({ response, options, path }, device, body, auth) =>
  quickReply(path, response, options, body, {
    holder: auth.holder(),
    active: auth.active,
    watchSession: auth.watch,
    // This device is replying: mark its received alert as read so it will not receive "handled elsewhere" afterward.
    replied: (answered) => options.notifications.recordReplied(device, answered),
  }),
);

const deviceStream = deviceInbox(async ({ response, options }, _device, body, auth) => {
  const request = inboxResumeRequestSchema.safeParse(body);
  if (!request.success) return reject(response, 400, "invalid_request");
  return writeResponse(response, streamInbox(options.inbox, auth, undefined, request.data.resume));
});

const deviceOpen = deviceInbox(async ({ response, options }, device, body, auth) => {
  const { notifications, coreSessions, environmentId } = options;
  const target = inboxTargetSchema.safeParse(body);
  if (!target.success) return reject(response, 400, "invalid_request");
  const deliveryId = "deliveryId" in target.data ? target.data.deliveryId : undefined;
  const pending =
    "deliveryId" in target.data
      ? notifications.open(device, target.data.deliveryId)
      : "request" in target.data
        ? target.data.request
        : target.data.terminal;
  if (!pending) return reject(response, 404, "delivery_unavailable");
  const result = await readInbox(coreSessions, environmentId).then(
    (inbox) =>
      deliveryId
        ? resolveAlert(pending, (resolved) => inbox.resolve(resolved))
        : inbox.resolve(pending),
    () => ({ status: "core_unavailable" }) as const,
  );
  if (!auth.active()) return reject(response, 401, "session_required");
  // Opened from an alert while the Request is still current: mark as read across all devices.
  if (deliveryId && result.status === "current" && "createdAt" in pending)
    options.marks.mark("read", requestIdentity(pending));
  return send(response, 200, {
    ...result,
    delivery: deliveryId && notifications.recordRead(device, deliveryId, result),
  });
});

const ownerApproval: OwnerHandler = async ({ request, response, options, caller, access }) => {
  const parsed = operationApprovalDecisionSchema.safeParse(await readJson(request));
  if (!parsed.success) return reject(response, 400, "invalid_request");
  const session = new AbortController();
  const stop = access.watch(session);
  try {
    const result = await options.operationApprovals.decide(
      parsed.data.requestId,
      parsed.data.decision,
      { active: caller.active, label: "This computer", signal: session.signal },
    );
    if (!result) return reject(response, 404, "request_unavailable");
    return send(response, 200, result);
  } finally {
    stop();
  }
};

const deviceApproval: DeviceHandler = async (context) => {
  const { request, response, options, session, channel } = context;
  const auth = channel ? channelAccess(channel, options) : deviceAccess(context);
  if (!auth.active()) return reject(response, 401, "session_required");
  const body = await readJson(request);
  const decision = operationApprovalDecisionSchema.safeParse(
    typeof body === "object" && body && "approval" in body ? body.approval : undefined,
  );
  if (!decision.success) return reject(response, 400, "invalid_request");
  if (!channel) {
    const proof = proofSchema.safeParse(body);
    if (!proof.success) return reject(response, 400, "invalid_request");
    if (
      !session ||
      !(await options.access.authorizeSession("operation-approval", session, proof.data))
    )
      return reject(response, 403, "invalid_proof");
  }
  if (!auth.active()) return reject(response, 401, "session_required");
  const revoked = new AbortController();
  const stop = auth.watch(revoked);
  try {
    const holder = auth.holder();
    const result = await options.operationApprovals.decide(
      decision.data.requestId,
      decision.data.decision,
      {
        active: auth.active,
        label: (holder.kind === "device" ? holder.name : null) ?? "Trusted device",
        signal: revoked.signal,
      },
    );
    if (!result) return reject(response, 404, "request_unavailable");
    return send(response, 200, result);
  } finally {
    stop();
  }
};

/** Routes for Inbox and push registration. */
export const INBOX_ROUTES: Readonly<Record<string, ApiRoute>> = {
  [INBOX_PATHS.inbox]: { owner: ownerInbox, device: deviceInboxList },
  [OPERATION_APPROVAL_PATH]: { owner: ownerApproval, device: deviceApproval },
  [INBOX_PATHS.stream]: {
    early: "subscribe",
    owner: async ({ request, response, options, access }) => {
      const resume = inboxResumeRequestSchema.safeParse((await readJson(request)) ?? {});
      if (!resume.success) return reject(response, 400, "invalid_request");
      return writeResponse(
        response,
        streamInbox(options.inbox, access, undefined, resume.data.resume),
      );
    },
    device: deviceStream,
  },
  [INBOX_SUBSCRIPTION_PATH]: {
    early: "subscribe",
    maxBodyBytes: 256,
    owner: async ({ request, response, options, access }) => {
      const input = inboxSubscriptionRequestSchema.safeParse(await readJson(request));
      if (!input.success) return reject(response, 400, "invalid_request");
      return writeResponse(response, streamInboxTopic(options.inbox, access, input.data.cursor));
    },
    device: deviceInbox(async ({ response, options, channel }, _device, body, access) => {
      if (!channel) return reject(response, 404, "channel_required");
      const input = inboxSubscriptionRequestSchema.safeParse(body);
      if (!input.success) return reject(response, 400, "invalid_request");
      return writeResponse(response, streamInboxTopic(options.inbox, access, input.data.cursor));
    }),
  },
  [INBOX_PATHS.mark]: {
    owner: async ({ request, response, options, caller }) =>
      applyInboxMark(response, options, await readJson(request), caller.active),
    device: deviceMark,
  },
  [INBOX_PATHS.preview]: { owner: ownerQuickReply, device: deviceQuickReply },
  [INBOX_PATHS.reply]: { owner: ownerQuickReply, device: deviceQuickReply },
  [INBOX_PATHS.open]: { owner: ownerOpen, device: deviceOpen },
  [INBOX_PATHS.pushRegister]: { device: devicePushRegister },
};
