import type { ChannelGrantOptions } from "@sigo/access/channel-client";
import type { ApprovalStatus } from "@sigo/access/contract";
import {
  decodeOpenHeader,
  encodeMessageFrame,
  encodeTrailerFrame,
  EnvironmentService,
  InboxService,
  StatusCode,
  TerminalService,
} from "@sigo/daemon-protocol";
import {
  ChannelPendingTrust,
  ChannelRevoked,
  RelayCloseError,
  type CertifiedChannelOptions,
  type ConnectedChannel,
} from "@sigo/relay/channel-client";
import { CHANNEL_PING_PATH } from "@sigo/relay/contract";
import { afterEach, expect, test, vi } from "vitest";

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
  grantCount: 0,
  grant: undefined as ChannelGrantOptions | undefined,
  enrollment: undefined as ReturnType<typeof Promise.withResolvers<void>> | undefined,
  cancel: vi.fn(),
}));

async function mockBeginGrant(grant: ChannelGrantOptions) {
  fixture.grantCount++;
  fixture.grant = grant;
  return {
    intent: { operation: "access.enroll", payload: new Uint8Array() },
    complete: async () => {
      if (fixture.needsGrant) {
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

vi.mock("@sigo/access/channel-client", () => ({
  beginChannelGrant: mockBeginGrant,
}));

vi.mock("@sigo/environment/proto-relay", async (original) => ({
  ...(await original<typeof import("@sigo/environment/proto-relay")>()),
  beginProtoChannelGrant: mockBeginGrant,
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
        const encoder = new TextEncoder();
        const metadataText = new TextDecoder().decode(streamOptions.metadata);
        if (metadataText.startsWith("{")) {
          const ping = metadataText.includes(CHANNEL_PING_PATH);
          if (!ping) fixture.endpoints.push(JSON.parse(metadataText));
          return {
            id: fixture.endpoints.length,
            options: streamOptions,
            signal: lifetime.signal,
            finished: finished.promise,
            messages: {
              async *[Symbol.asyncIterator]() {
                yield encoder.encode(JSON.stringify({ status: ping ? 204 : 200, headers: {} }));
                if (!ping) yield encoder.encode('{"fixture":true}');
              },
            },
            async send() {},
            close() {},
            reset() {
              lifetime.abort();
              finished.resolve();
            },
          };
        }
        const { method } = decodeOpenHeader(streamOptions.metadata);
        const isHello = method === EnvironmentService.method.hello.path;
        const isCatalog = method === TerminalService.method.listCatalog.path;
        const isInboxStream = method === InboxService.method.streamInbox.path;
        if (!isHello) fixture.endpoints.push({ method });
        return {
          id: fixture.endpoints.length,
          options: streamOptions,
          signal: lifetime.signal,
          finished: finished.promise,
          messages: {
            async *[Symbol.asyncIterator]() {
              if (isHello) {
                yield encodeMessageFrame(EnvironmentService.method.hello.output, {
                  protocolVersion: 1,
                  appVersion: "2.0.0",
                  features: [],
                  daemon: {
                    environmentId: "env-1",
                    appVersion: "2.0.0",
                    protocolVersions: [1],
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
                yield encodeMessageFrame(TerminalService.method.listCatalog.output, {
                  environmentId: "env-1",
                  name: "Fixture",
                  targets: [],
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
    const enrollment = await options.enrollment?.(signal);
    return {
      session,
      ...(enrollment && (await enrollment.complete(session, "challenge", signal))),
    };
  },
}));
vi.mock("../account/account-api.ts", () => ({
  accountApi: () => ({
    readAccountToken: async () => "a.b.c",
    readEnvironments: async () => ({
      environments: [
        {
          id: "env-1",
          publicKey: "identity",
          ...(fixture.withCertificate && {
            channelKeyCertificate: { notAfter: Date.now() + 60_000 },
          }),
        },
      ],
    }),
  }),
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
  loadDevice: async () => ({ publicKey: new Uint8Array(65) }),
  loadOrCreateDevice: async () => ({ publicKey: new Uint8Array(65) }),
}));
vi.mock("./device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "Phone", kind: "phone" }),
}));

const { reconnectMobileEnvironment, relayConnectionFor } = await import("./relay.ts");
const { readJson } = await import("./connection.ts");
const { subscribeInbox } = await import("../environment-api.ts");
const { AccessRefused, ApprovalPending } = await import("./join.ts");
const service = new URL("https://api.example.test");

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
  fixture.grantCount = 0;
  fixture.grant = undefined;
  fixture.enrollment = undefined;
  fixture.cancel.mockReset();
});

test("requests and terminal, Chat, and Files share one channel on the Relay discovery origin", async () => {
  const first = relayConnectionFor(service, "env-1");
  expect(relayConnectionFor(service, "env-1")).toBe(first);
  const signal = new AbortController().signal;
  const [reply, terminal, chat, files] = await Promise.all([
    first.post("/api/terminals", {}, signal),
    first.openRecords?.(signal),
    first.openRecords?.(signal, "conversations"),
    first.openRecords?.(signal, "files"),
  ]);
  expect(await readJson(reply)).toEqual({ environmentId: "env-1", name: "Fixture", cores: [] });
  terminal?.close();
  chat?.close();
  files?.close();
  expect(fixture.carrierTargets).toEqual(["https://relay.example.test"]);
  expect(fixture.opens).toBe(1);
  expect(fixture.endpoints).toEqual(
    expect.arrayContaining([
      { method: "/sigo.terminal.v1.TerminalService/ListCatalog" },
      { method: "/sigo.terminal.v1.TerminalService/Records" },
      { path: "/api/conversations/channel", method: "UPGRADE" },
      { path: "/api/files/channel", method: "UPGRADE" },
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
  { code: 4404, error: { name: "RelayCloseError", code: 4404 } },
])(
  "pre-handshake close $code stays distinct before any procedure opens",
  async ({ code, error }) => {
    fixture.withCertificate = false;
    fixture.closeCode = code;
    const conn = relayConnectionFor(service, "env-1");
    await expect(conn.post("/api/terminals", {}, AbortSignal.timeout(1_000))).rejects.toMatchObject(
      error,
    );
    expect(fixture.opens).toBe(0);
    expect(fixture.endpoints).toEqual([]);
  },
);

test("retiring the Account scope prevents dispatch from existing connection objects", async () => {
  const conn = relayConnectionFor(service, "env-1");
  const signal = new AbortController().signal;
  await (await conn.post("/api/terminals", {}, signal)).discard();
  fixture.scope.abort();
  await expect(conn.post("/api/terminals", {}, signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(fixture.endpoints).toHaveLength(1);
});

test("parallel operations display one pending verification code and only explicit cancel withdraws it", async () => {
  const conn = relayConnectionFor(service, "env-1");
  const signal = new AbortController().signal;
  conn.enableEnrollment?.();
  const results = await Promise.allSettled([
    conn.post("/api/terminals", {}, signal),
    conn.openRecords?.(signal),
  ]);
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
  const abandoned = conn.post("/api/terminals", {}, canceled.signal);
  const waiting = conn.openRecords?.(new AbortController().signal);
  canceled.abort();
  await expect(abandoned).rejects.toMatchObject({ name: "AbortError" });
  await expect(waiting).rejects.toMatchObject({ name: "ApprovalPending" });
  expect(fixture.opens).toBe(1);
  expect(fixture.endpoints).toEqual([]);
  expect(fixture.cancel).not.toHaveBeenCalled();
  fixture.enrollment?.reject(new Error("closed"));
});

test("authenticated revocation fences existing connection objects and dispatches no features", async () => {
  fixture.revoked = true;
  const conn = relayConnectionFor(service, "env-1");
  const signal = new AbortController().signal;
  await expect(conn.post("/api/terminals", {}, signal)).rejects.toMatchObject({
    reason: "device_revoked",
  });
  await expect(conn.openRecords?.(signal)).rejects.toMatchObject({ reason: "device_revoked" });
  expect(fixture.opens).toBe(1);
  expect(fixture.endpoints).toEqual([]);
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
  await expect(previous.post("/api/terminals", {}, signal)).rejects.toMatchObject({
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
  expect(await readJson(await restored.post("/api/terminals", {}, signal))).toEqual({
    environmentId: "env-1",
    name: "Fixture",
    cores: [],
  });
  expect(fixture.grantCount).toBe(1);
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
