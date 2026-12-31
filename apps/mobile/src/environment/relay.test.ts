import type { ApprovalStatus } from "@sigo/access/contract";
import {
  ChatService,
  decodeOpenHeader,
  encodeMessageFrame,
  encodeTrailerFrame,
  EnvironmentService,
  FilesService,
  InboxService,
  StatusCode,
  WorkbenchService,
} from "@sigo/daemon-protocol";
import { environmentTopic } from "@sigo/environment/client";
import type { GrantEnrollmentOptions } from "@sigo/environment/device-enrollment";
import {
  ChannelPendingTrust,
  ChannelRevoked,
  RelayCloseError,
  type CertifiedChannelOptions,
  type ConnectedChannel,
} from "@sigo/relay/channel-client";
import { afterEach, expect, test, vi } from "vitest";

import type { EnvironmentConnection } from "./connection.ts";

const fixture = vi.hoisted(() => ({
  endpoints: [] as object[],
  carrierTargets: [] as string[],
  closeCode: undefined as number | undefined,
  withCertificate: true,
  scope: new AbortController(),
  opens: 0,
  code: "ABCD-1234",
  revoked: false,
  fenced: false,
  needsGrant: false,
  needsApproval: false,
  grantCount: 0,
  grant: undefined as GrantEnrollmentOptions | undefined,
  enrollment: undefined as ReturnType<typeof Promise.withResolvers<void>> | undefined,
  cancel: vi.fn(),
  phoneRedemption:
    vi.fn<typeof import("@sigo/environment/device-enrollment").redeemAddDeviceCode>(),
  phoneKeys: [] as CertifiedChannelOptions["device"][],
  stall: false,
}));

async function mockBeginGrant(grant: GrantEnrollmentOptions) {
  fixture.grantCount++;
  fixture.grant = grant;
  return {
    intent: { operation: "access.enroll", payload: new Uint8Array() },
    complete: async () => {
      if (fixture.needsGrant && !fixture.needsApproval) {
        fixture.needsGrant = false;
        return {};
      }
      const enrollment = Promise.withResolvers<void>();
      fixture.enrollment = enrollment;
      grant.pending?.({ code: fixture.code, expiresAt: 1_000 }, fixture.cancel);
      return { approval: enrollment.promise };
    },
  };
}

vi.mock("@sigo/environment/device-enrollment", async (original) => ({
  ...(await original<typeof import("@sigo/environment/device-enrollment")>()),
  beginGrantEnrollment: mockBeginGrant,
  redeemAddDeviceCode: fixture.phoneRedemption,
}));

vi.mock("@sigo/relay/channel-client", async (original) => ({
  ...(await original<typeof import("@sigo/relay/channel-client")>()),
  openRelayCarrier: (relay: URL) => {
    fixture.carrierTargets.push(relay.origin);
    const error = fixture.closeCode && new RelayCloseError(fixture.closeCode, "");
    return {
      paired: error ? Promise.reject(error) : Promise.resolve(),
      carrier: { close() {} },
    };
  },
  createCertifiedChannelConnector: (options: CertifiedChannelOptions) => async () => {
    options.carrier(new AbortController().signal);
    fixture.opens++;
    if (fixture.revoked) throw new ChannelRevoked();
    if (fixture.needsGrant && !options.enrollment) throw new ChannelPendingTrust();
    const closed = Promise.withResolvers<Error>();
    const session: ConnectedChannel["session"] = {
      authenticated: Promise.resolve(),
      closed: closed.promise,
      reply: new Uint8Array(),
      peerDevice: undefined,
      onStream: () => () => undefined,
      openStream(streamOptions) {
        const lifetime = new AbortController();
        const finished = Promise.withResolvers<void>();
        const { method } = decodeOpenHeader(streamOptions.metadata);
        const isHello = method === EnvironmentService.method.hello.path;
        const isPing = method === EnvironmentService.method.ping.path;
        const isCatalog = method === WorkbenchService.method.getCatalog.path;
        const isInboxStream = method === InboxService.method.streamInbox.path;
        if (!isHello && !isPing) fixture.endpoints.push({ method });
        return {
          id: fixture.endpoints.length,
          options: streamOptions,
          signal: lifetime.signal,
          finished: finished.promise,
          messages: {
            async *[Symbol.asyncIterator]() {
              if (isPing) {
                yield encodeMessageFrame(EnvironmentService.method.ping.output, {});
                yield encodeTrailerFrame({ status: StatusCode.OK, message: "", domainCode: "" });
                return;
              }
              if (isHello) {
                yield encodeMessageFrame(EnvironmentService.method.hello.output, {
                  protocolVersion: 12,
                  appVersion: "2.0.0",
                  features: [],
                  daemon: {
                    environmentId: "env-1",
                    appVersion: "2.0.0",
                    protocolVersions: [12],
                    features: [],
                    pid: 888,
                    startedAtMs: 1_790_000_000_000,
                    host: "cli",
                  },
                  degraded: [],
                });
                yield encodeTrailerFrame({ status: StatusCode.OK, message: "", domainCode: "" });
                return;
              }
              if (!isHello && fixture.stall) await new Promise(() => undefined);
              if (isInboxStream) {
                yield encodeMessageFrame(InboxService.method.streamInbox.output, {
                  cursor: { id: "inbox-1", seq: 1 },
                  event: {
                    case: "snapshot",
                    value: {
                      $typeName: "sigo.terminals.v1.InboxSnapshot",
                      entries: [],
                      approvals: [],
                      hasFallback: false,
                      fallback: [],
                    },
                  },
                });
                yield encodeTrailerFrame({ status: StatusCode.OK, message: "", domainCode: "" });
                return;
              }
              if (isCatalog) {
                yield encodeMessageFrame(WorkbenchService.method.getCatalog.output, {
                  catalog: {
                    environmentId: "env-1",
                    name: "Fixture",
                    targets: [],
                  },
                });
                yield encodeTrailerFrame({ status: StatusCode.OK, message: "", domainCode: "" });
              }
            },
          },
          async send() {},
          close() {},
          reset() {
            lifetime.abort();
            finished.resolve();
          },
        };
      },
      close: () => closed.resolve(new Error("closed")),
    };
    const signal = new AbortController().signal;
    if (options.redeemAddDeviceCode) {
      fixture.phoneKeys.push(options.device);
      return {
        session,
        earlyAccepted: false,
        ...(await options.redeemAddDeviceCode(session, signal)),
      };
    }
    const enrollment = await options.enrollment?.(signal);
    return {
      session,
      ...(enrollment && (await enrollment.complete(session, "challenge", signal))),
    };
  },
}));
class FixtureAccountApi {
  async readAccountToken() {
    return "a.b.c";
  }

  async readEnvironments() {
    return {
      environments: [
        {
          id: "env-1",
          publicKey: "identity",
          ...(fixture.withCertificate && {
            channelKeyCertificate: { notAfter: Date.now() + 60_000 },
          }),
        },
      ],
    };
  }
}

vi.mock("@sigo/accounts/client", async (original) => ({
  ...(await original<typeof import("@sigo/accounts/client")>()),
  AccountApi: FixtureAccountApi,
}));
vi.mock("../account/account-api.ts", () => ({
  accountApi: () => new FixtureAccountApi(),
  AccountSessionExpired: class extends Error {},
}));
vi.mock("../account/account-client.ts", () => ({ readBearer: async () => "account-session" }));
vi.mock("../account/service-relay.ts", () => ({
  readServiceRelay: async () => new URL("https://relay.example.test"),
}));
vi.mock("../security/access-scopes.ts", () => ({
  clearMobileEnvironment: async (_lease: unknown, reason: Error) => fixture.scope.abort(reason),
  authorizeMobileEnvironment: async () => {
    fixture.fenced = false;
  },
  mobileAccess: {
    lease: (scope: { environmentId: string }) => ({
      scope,
      signal:
        scope.environmentId && fixture.fenced
          ? AbortSignal.abort(new AccessRefused("device_revoked"))
          : fixture.scope.signal,
    }),
    isClosed: () => fixture.fenced,
    listen: vi.fn(),
  },
}));
vi.mock("./device-key.ts", () => ({
  deviceScope: (origin: string, id: string) => `relay:${origin}|${id}`,
  loadDevice: async () => ({ publicKey: new Uint8Array(65) }),
  loadOrCreateDevice: async () => ({ publicKey: new Uint8Array(65) }),
}));
vi.mock("./device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "Phone", kind: "phone" }),
}));

const { createMobileConnector } = await import("./relay-connect.ts");
const { reconnectMobileEnvironment, relayConnectionFor, selectMobileComputer, syncMobilePrewarm } =
  await import("./relay.ts");
const { subscribeInbox } = await import("../environment-api.ts");
const { AccessRefused, ApprovalPending } = await import("./join.ts");
const service = new URL("https://api.example.test");

function listCatalog(connection: EnvironmentConnection, signal: AbortSignal) {
  return connection.rpc.unary(WorkbenchService.method.getCatalog, {}, { signal });
}

/** Open a terminal stream and wait for its first record, as the terminal screen does. */
async function readTerminal(connection: EnvironmentConnection, signal: AbortSignal) {
  const { body } = await connection.openRecords(signal);
  return body[Symbol.asyncIterator]().next();
}

afterEach(() => {
  fixture.scope.abort();
  fixture.scope = new AbortController();
  fixture.endpoints.length = 0;
  fixture.carrierTargets.length = 0;
  fixture.withCertificate = true;
  fixture.closeCode = undefined;
  fixture.opens = 0;
  fixture.code = "ABCD-1234";
  fixture.revoked = false;
  fixture.fenced = false;
  fixture.needsGrant = false;
  fixture.needsApproval = false;
  fixture.grantCount = 0;
  fixture.grant = undefined;
  fixture.enrollment = undefined;
  fixture.cancel.mockReset();
  fixture.phoneRedemption.mockReset();
  fixture.phoneKeys.length = 0;
  fixture.stall = false;
});

test("requests and terminal, Chat, and Files share one channel on the Relay discovery origin", async () => {
  const first = relayConnectionFor(service, "env-1");
  expect(relayConnectionFor(service, "env-1")).toBe(first);
  const signal = new AbortController().signal;
  const [catalog, terminal] = await Promise.all([
    listCatalog(first, signal),
    first.openRecords(signal),
    // The fixture answers no Chat or Files request, so each call ends once its stream is open.
    Array.fromAsync(first.rpc.serverStream(ChatService.method.watch, {}, { signal })).catch(
      () => undefined,
    ),
    first.rpc.unary(FilesService.method.filesHello, {}, { signal }).catch(() => undefined),
  ]);
  expect(catalog).toMatchObject({ catalog: { name: "Fixture" } });
  terminal?.close();
  expect(fixture.carrierTargets).toEqual(["https://relay.example.test"]);
  expect(fixture.opens).toBe(1);
  expect(fixture.endpoints).toEqual(
    expect.arrayContaining([
      { method: "/sigo.terminals.v1.WorkbenchService/GetCatalog" },
      { method: "/sigo.terminals.v1.TerminalService/Records" },
      { method: "/sigo.chat.v1.ChatService/Watch" },
      { method: "/sigo.files.v1.FilesService/FilesHello" },
    ]),
  );
  expect(fixture.endpoints).toHaveLength(4);
});

test("the Inbox subscription reaches the Computer and yields its snapshot", async () => {
  const inboxes = [];
  for await (const inbox of subscribeInbox(
    relayConnectionFor(service, "env-1"),
    AbortSignal.timeout(1_000),
  ))
    inboxes.push(inbox);
  expect(fixture.endpoints).toEqual([{ method: InboxService.method.streamInbox.path }]);
  expect(inboxes).toEqual([{ entries: [], fallback: null }]);
});

test.each([
  { code: 4406, error: { name: "EnvironmentUpdateRequired", action: "update_daemon" } },
  {
    code: 4404,
    error: { name: "EnvironmentRequestUnsent", cause: { name: "RelayCloseError", code: 4404 } },
  },
])(
  "pre-handshake close $code stays distinct before any procedure opens",
  async ({ code, error }) => {
    fixture.withCertificate = false;
    fixture.closeCode = code;
    const conn = relayConnectionFor(service, "env-1");
    await expect(listCatalog(conn, AbortSignal.timeout(1_000))).rejects.toMatchObject(error);
    expect(fixture.opens).toBe(0);
    expect(fixture.endpoints).toEqual([]);
  },
);

test("retiring the Account scope prevents dispatch from existing connection objects", async () => {
  const conn = relayConnectionFor(service, "env-1");
  const signal = new AbortController().signal;
  await listCatalog(conn, signal);
  fixture.scope.abort();
  await expect(listCatalog(conn, signal)).rejects.toMatchObject({
    name: "EnvironmentRequestUnsent",
    cause: { name: "AbortError" },
  });
  expect(fixture.endpoints).toHaveLength(1);
});

test("parallel operations display one pending verification code and only explicit cancel withdraws it", async () => {
  const conn = relayConnectionFor(service, "env-1");
  const signal = new AbortController().signal;
  conn.enableEnrollment?.();
  const results = await Promise.allSettled([listCatalog(conn, signal), readTerminal(conn, signal)]);
  for (const result of results) {
    expect(result).toMatchObject({
      status: "rejected",
      reason: { name: "ApprovalPending", waiting: { code: "ABCD-1234" } },
    });
  }
  expect(fixture.opens).toBe(1);
  expect(fixture.endpoints).toEqual([]);
  expect(fixture.cancel).not.toHaveBeenCalled();

  await conn.cancelApproval?.(signal);
  expect(fixture.cancel).toHaveBeenCalledExactlyOnceWith(signal);
  expect(conn.approvalStatus?.()).toEqual({ state: "expired" });
  fixture.enrollment?.reject(new Error("withdrawn"));
});

test.each([{ state: "denied" }, { state: "expired" }] satisfies ApprovalStatus[])(
  "reports authenticated approval $state without dispatching a feature operation",
  async (status) => {
    const conn = relayConnectionFor(service, "env-1");
    conn.enableEnrollment?.();
    await expect(conn.join(AbortSignal.timeout(1_000))).rejects.toMatchObject({
      name: "ApprovalPending",
    });
    fixture.grant?.approvalChanged?.(status);
    fixture.enrollment?.reject(new Error(status.state));
    expect(conn.approvalStatus?.()).toEqual(status);
    expect(fixture.endpoints).toEqual([]);
  },
);

test("an aborted operation never dispatches and does not interrupt another operation waiting for the same approval", async () => {
  const conn = relayConnectionFor(service, "env-1");
  conn.enableEnrollment?.();
  const canceled = new AbortController();
  const abandoned = listCatalog(conn, canceled.signal);
  const waiting = readTerminal(conn, new AbortController().signal);
  canceled.abort();
  await expect(abandoned).rejects.toMatchObject({
    name: "EnvironmentRequestUnsent",
    cause: { name: "AbortError" },
  });
  await expect(waiting).rejects.toMatchObject({ name: "ApprovalPending" });
  expect(fixture.opens).toBe(1);
  expect(fixture.endpoints).toEqual([]);
  expect(fixture.cancel).not.toHaveBeenCalled();
  fixture.enrollment?.reject(new Error("closed"));
});

test("typed RPCs share the connection's channel", async () => {
  const conn = relayConnectionFor(service, "env-1");
  await expect(conn.rpc.unary(WorkbenchService.method.getCatalog, {})).resolves.toMatchObject({
    catalog: { name: "Fixture" },
  });
  expect(fixture.opens).toBe(1);
});

test("a typed RPC reports a pending approval instead of an unsent request", async () => {
  const waiting = relayConnectionFor(service, "env-1");
  waiting.enableEnrollment?.();
  await expect(waiting.rpc.unary(WorkbenchService.method.getCatalog, {})).rejects.toBeInstanceOf(
    ApprovalPending,
  );
});

test("authenticated revocation fences existing connection objects and dispatches no features", async () => {
  fixture.revoked = true;
  const conn = relayConnectionFor(service, "env-1");
  const signal = new AbortController().signal;
  await expect(listCatalog(conn, signal)).rejects.toMatchObject({
    reason: "device_revoked",
  });
  await expect(conn.openRecords(signal)).rejects.toMatchObject({ reason: "device_revoked" });
  await expect(
    conn.rpc.unary(WorkbenchService.method.getCatalog, {}, { signal }),
  ).rejects.toMatchObject({ reason: "device_revoked" });
  expect(fixture.opens).toBe(1);
  expect(fixture.endpoints).toEqual([]);
});

test("a late cancellation cannot disconnect a replacement approval", async () => {
  const conn = relayConnectionFor(service, "env-1");
  const signal = AbortSignal.timeout(2_000);
  conn.enableEnrollment?.();
  await expect(conn.join(signal)).rejects.toBeInstanceOf(ApprovalPending);
  const canceled = Promise.withResolvers<void>();
  fixture.cancel.mockReturnValueOnce(canceled.promise);
  const withdrawing = conn.cancelApproval?.(signal);
  fixture.enrollment?.reject(new Error("carrier lost"));
  await vi.waitFor(() => expect(conn.approvalStatus?.()).toEqual({ state: "expired" }));
  conn.enableEnrollment?.();
  fixture.code = "ABCD-5678";
  await expect(conn.join(signal)).rejects.toBeInstanceOf(ApprovalPending);
  canceled.resolve();
  await withdrawing;
  await expect(conn.join(signal)).rejects.toBeInstanceOf(ApprovalPending);
  expect(fixture.opens).toBe(2);
  fixture.enrollment?.reject(new Error("closed"));
});

test("a replacement channel invalidates the previous pending screen's verification code", async () => {
  const conn = relayConnectionFor(service, "env-1");
  conn.enableEnrollment?.();
  const signal = AbortSignal.timeout(1_000);
  const first = await conn.join(signal).catch((error: unknown) => {
    if (error instanceof ApprovalPending) return error.waiting;
    throw error;
  });
  if (!first) throw new Error("The first channel did not request approval.");
  fixture.enrollment?.reject(new Error("carrier lost"));
  await vi.waitFor(() => expect(conn.approvalStatus?.()).toEqual({ state: "expired" }));

  fixture.code = "ABCD-5678";
  await expect(conn.join(signal)).rejects.toMatchObject({
    name: "ApprovalPending",
    waiting: { code: "ABCD-5678" },
  });
  expect(conn.approvalStatus?.(first)).toBeUndefined();
  await conn.cancelApproval?.(signal, first.code);
  expect(fixture.cancel).not.toHaveBeenCalled();
  expect(conn.approvalStatus?.()).toMatchObject({ state: "pending" });
  fixture.enrollment?.reject(new Error("closed"));
});

test("explicit restored-device reconnect enrolls only after a verified untrusted reply", async () => {
  const service = new URL("https://restore.example.test");
  const signal = AbortSignal.timeout(1_000);
  fixture.fenced = true;
  fixture.needsGrant = true;

  const previous = relayConnectionFor(service, "env-1");
  await expect(listCatalog(previous, signal)).rejects.toMatchObject({
    reason: "device_revoked",
  });
  expect(fixture.grantCount).toBe(0);
  expect(fixture.opens).toBe(0);

  const [restored, concurrent] = await Promise.all([
    reconnectMobileEnvironment(service, "env-1"),
    reconnectMobileEnvironment(service, "env-1"),
  ]);
  expect(concurrent).toBe(restored);
  expect(fixture.opens).toBe(2);
  expect(fixture.grantCount).toBe(1);
  expect(restored.access?.signal.aborted).toBe(false);
  expect(await listCatalog(restored, signal)).toMatchObject({ catalog: { name: "Fixture" } });
  expect(fixture.grantCount).toBe(1);
});

test("explicit reconnect reopens a restored phone that the computer must approve again", async () => {
  const service = new URL("https://approval.example.test");
  fixture.fenced = true;
  fixture.needsGrant = true;
  fixture.needsApproval = true;
  const restored = await reconnectMobileEnvironment(service, "env-1");
  expect(fixture.fenced).toBe(false);
  expect(restored.access?.signal.aborted).toBe(false);

  // The next account list must not turn the reopened computer into a prewarm, which never asks.
  syncMobilePrewarm(service, [{ id: "env-1", online: true }]);
  fixture.code = "ABCD-5678";
  restored.enableEnrollment?.();
  await expect(restored.join(AbortSignal.timeout(1_000))).rejects.toMatchObject({
    name: "ApprovalPending",
    waiting: { code: "ABCD-5678" },
  });
  expect(fixture.endpoints).toEqual([]);
  fixture.enrollment?.reject(new Error("closed"));
  selectMobileComputer(service, undefined);
  syncMobilePrewarm(service, []);
});

test("explicit reconnect never obtains a grant if the Host still reports revocation", async () => {
  const service = new URL("https://revoked.example.test");
  fixture.fenced = true;
  fixture.revoked = true;
  await expect(reconnectMobileEnvironment(service, "env-1")).rejects.toMatchObject({
    reason: "device_revoked",
  });
  expect(fixture.grantCount).toBe(0);
  expect(fixture.endpoints).toEqual([]);
  expect(fixture.fenced).toBe(true);
});

test("revoking this device ends the calls and terminal streams that are already open", async () => {
  fixture.stall = true;
  const conn = relayConnectionFor(service, "env-1");
  const signal = AbortSignal.timeout(1_000);
  const call = listCatalog(conn, signal);
  const read = readTerminal(conn, signal);
  await vi.waitFor(() => expect(fixture.endpoints).toHaveLength(2));
  fixture.scope.abort(new AccessRefused("device_revoked"));
  await expect(call).rejects.toMatchObject({ reason: "device_revoked" });
  await expect(read).rejects.toMatchObject({ reason: "device_revoked" });
});

test("a terminal stream reports a pending approval", async () => {
  const conn = relayConnectionFor(service, "env-1");
  conn.enableEnrollment?.();
  const signal = AbortSignal.timeout(1_000);
  await expect(readTerminal(conn, signal)).rejects.toBeInstanceOf(ApprovalPending);
  // Once the approval is known, later calls fail before they touch the channel.
  await expect(conn.openRecords(signal)).rejects.toBeInstanceOf(ApprovalPending);
  fixture.enrollment?.reject(new Error("closed"));
});

test("reports the channel as live only once the computer approves this device", async () => {
  const conn = relayConnectionFor(service, "env-1");
  conn.enableEnrollment?.();
  const live = vi.fn();
  const stop = conn.observeLive(live);
  await expect(listCatalog(conn, AbortSignal.timeout(1_000))).rejects.toBeInstanceOf(
    ApprovalPending,
  );
  expect(live).not.toHaveBeenCalled();
  fixture.enrollment?.resolve();
  await vi.waitFor(() => expect(live).toHaveBeenCalledOnce());
  await expect(listCatalog(conn, AbortSignal.timeout(1_000))).resolves.toMatchObject({
    catalog: { name: "Fixture" },
  });
  stop();
});

test("a live topic reports a pending approval like a call does", async () => {
  const conn = relayConnectionFor(service, "env-1");
  conn.enableEnrollment?.();
  const states = conn.topic(environmentTopic, AbortSignal.timeout(1_000));
  await expect(
    (async () => {
      for await (const state of states) expect(state.live).toBe(false);
    })(),
  ).rejects.toBeInstanceOf(ApprovalPending);
  expect(fixture.endpoints).toEqual([]);
  fixture.enrollment?.reject(new Error("closed"));
});

test("closing a pending phone request reconnects with the same ticket and device after a transport loss", async () => {
  const cancellation = Promise.withResolvers<(signal: AbortSignal) => Promise<void>>();
  const lost = new Error("carrier lost");
  const lifetime = new AbortController();
  const redemption = {
    code: "phone-ticket",
    device: { name: "Test phone", kind: "phone" as const },
  };
  fixture.phoneRedemption
    .mockImplementationOnce(async (_session, _redemption, _signal, options) => {
      options?.pending?.({ code: "ABCD-1234", expiresAt: 1_000 }, async () => {
        throw lost;
      });
      return { approval: Promise.reject(lost) };
    })
    .mockResolvedValueOnce({});

  const target = {
    service,
    environmentId: "env-1",
    pin: "identity",
    addDeviceCode: redemption,
    attempt: {
      bearer: "candidate",
      pending: (_waiting: unknown, cancel: (signal: AbortSignal) => Promise<void>) =>
        cancellation.resolve(cancel),
    },
    lifetime: lifetime.signal,
    enroll: false,
    trusted: false,
  };
  const connect = createMobileConnector(new Map([["phone", target]]), new Set());
  await expect(connect("phone", undefined, lifetime.signal)).rejects.toThrow(lost);
  lifetime.abort();
  await (
    await cancellation.promise
  )(new AbortController().signal);

  expect(fixture.phoneRedemption).toHaveBeenCalledTimes(2);
  expect(fixture.phoneRedemption).toHaveBeenLastCalledWith(
    expect.anything(),
    redemption,
    expect.any(AbortSignal),
    expect.objectContaining({ cancelPending: true, pin: "identity" }),
  );
  expect(fixture.phoneKeys).toHaveLength(2);
  expect(fixture.phoneKeys[0]).toBe(fixture.phoneKeys[1]);
});
