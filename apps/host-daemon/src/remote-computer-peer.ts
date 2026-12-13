import { beginChannelGrant } from "@sigo/access/channel-client";
import {
  approvalStatusSchema,
  DEVICE_ACCESS_PATHS,
  trustedDevicesSchema,
  type DeviceProof,
  type TrustedDevices,
} from "@sigo/access/contract";
import type { AccountApi } from "@sigo/accounts/client";
import { DESKTOP_WORKBENCH_ORIGIN } from "@sigo/accounts/contract";
import { environmentHelloSchema, type EnvironmentHello } from "@sigo/environment/contract";
import {
  ChannelCertificateRejected,
  ChannelPendingTrust,
  ChannelRevoked,
  createCertifiedChannelConnector,
  openChannelStream,
  openRelayCarrier,
  readChannelJson,
  readChannelStream,
  RelayCloseError,
  type CertifiedChannelOptions,
  type ConnectedChannel,
} from "@sigo/relay/channel-client";
import { RELAY_V2_CLOSE, type ChannelKeyCertificate } from "@sigo/relay/contract";
import type { Session, Stream } from "@sigo/secure-channel";
import { TERMINAL_RECORDS_CONTENT_TYPE } from "@sigo/terminals/contract";
import { WebSocket } from "ws";
import { z } from "zod";

import {
  CLI_AGENT_READ_PATH,
  CLI_AGENT_WRITE_PATH,
  isAgentWrite,
  type AgentOperation,
  type AgentRecord,
} from "./cli-agent-contract.ts";
import { readAgentRecords } from "./cli-agent-stream.ts";
import { CLI_TERMINAL_RELAY_PATH } from "./cli-terminal-attach-contract.ts";
import {
  CLI_TERMINAL_WRITE_PATH,
  terminalWriteResultSchema,
  type TerminalWriteOperation,
  type TerminalWriteResult,
} from "./cli-terminal-write-contract.ts";
import {
  CLI_WORKBENCH_CATALOG_PATH,
  CLI_WORKBENCH_SCREEN_PATH,
  cliWorkbenchReplySchema,
  type CliWorkbenchOperation,
  type CliWorkbenchReply,
} from "./cli-workbench-contract.ts";
import {
  CLI_COMPUTER_STATUS_PATH,
  REMOTE_RUNTIME_UPDATE_PATH,
  type RemoteComputerError,
} from "./remote-computer-contract.ts";

const CHANNEL_IDLE_MS = 30_000;
const errorSchema = z.object({ error: z.string() });

export class RemoteComputerFailure extends Error {
  readonly code: RemoteComputerError;
  constructor(code: RemoteComputerError) {
    super(code);
    this.code = code;
  }
}

export interface ComputerIdentity {
  publicKey: string;
  signingKey: CryptoKey;
}

type LinkIdentity = { id: string; generation: string };
type PendingReview = { code: string; expiresAt: number };
interface TerminalStream {
  close(): void;
  send(bytes: Uint8Array): Promise<void>;
  body: AsyncIterable<Uint8Array>;
}

interface PeerOptions {
  relay: URL;
  credential: string;
  environmentId: string;
  pin: string;
  certificate?: ChannelKeyCertificate;
  identity: ComputerIdentity;
  signal: AbortSignal;
  shutdown: AbortSignal;
  assertCurrent: () => void;
}

function publicDeviceKey(raw: Buffer): DeviceProof["key"] {
  if (raw.length !== 65 || raw[0] !== 4) throw new Error("Invalid Environment public key.");
  return {
    kty: "EC",
    crv: "P-256",
    x: raw.subarray(1, 33).toString("base64url"),
    y: raw.subarray(33).toString("base64url"),
  };
}

async function sha256(bytes: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

function openCarrier(options: PeerOptions, signal: AbortSignal) {
  return openRelayCarrier(
    options.relay,
    options.environmentId,
    options.credential,
    signal,
    (url, protocols) =>
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ws supports the binary frames and event methods used by the Relay adapter.
      new WebSocket(url, protocols, {
        origin: DESKTOP_WORKBENCH_ORIGIN,
      }) as unknown as globalThis.WebSocket,
  );
}

export async function connectRemoteComputer(
  options: PeerOptions,
  account: AccountApi,
  name: string,
): Promise<RemoteComputerPeer> {
  const attempt = new AbortController();
  const signal = AbortSignal.any([attempt.signal, options.shutdown]);
  const cancel = () => attempt.abort(options.signal.reason);
  options.signal.throwIfAborted();
  options.signal.addEventListener("abort", cancel, { once: true });
  const publicKey = Buffer.from(options.identity.publicKey, "base64url");
  const key = publicDeviceKey(publicKey);
  let pending: PendingReview | undefined;
  try {
    options.assertCurrent();
    const certificate = options.certificate;
    if (!certificate) {
      // The Relay can identify a serving legacy registration before the Noise handshake.
      const { carrier, paired } = openCarrier(options, signal);
      try {
        await paired;
      } finally {
        carrier.close();
      }
      throw new RemoteComputerFailure("computer_version_unknown");
    }
    const target: CertifiedChannelOptions = {
      environmentId: options.environmentId,
      identityPin: options.pin,
      certificate,
      carrier: (active) => openCarrier(options, active).carrier,
      device: {
        publicKey,
        sign: async (bytes) =>
          new Uint8Array(
            await crypto.subtle.sign(
              { name: "ECDSA", hash: "SHA-256" },
              options.identity.signingKey,
              bytes,
            ),
          ),
      },
    };
    let connected: ConnectedChannel;
    try {
      connected = await createCertifiedChannelConnector(target)(undefined, signal);
    } catch (error) {
      if (!(error instanceof ChannelPendingTrust)) throw error;
      connected = await createCertifiedChannelConnector({
        ...target,
        enrollment: (active) =>
          beginChannelGrant(
            {
              key,
              pin: options.pin,
              sha256,
              issueGrant: (device, grantSignal) =>
                account.requestBootstrapGrant(options.environmentId, device, grantSignal),
              label: { name, kind: "computer" },
              pending: (review) => {
                pending = review;
              },
            },
            active,
          ),
      })(undefined, signal);
    }
    const peer = new RemoteComputerPeer(connected.session, options.assertCurrent, pending);
    void connected.approval?.then(
      () => peer.approved(),
      // A later command asks the Host for the authoritative status.
      () => undefined,
    );
    return peer;
  } catch (error) {
    attempt.abort();
    if (error instanceof ChannelRevoked) throw new RemoteComputerFailure("device_revoked");
    if (error instanceof ChannelCertificateRejected)
      throw new RemoteComputerFailure("computer_version_unknown");
    if (error instanceof RelayCloseError) {
      if (error.code === RELAY_V2_CLOSE.environment_update_required)
        throw new RemoteComputerFailure("update_daemon");
      if (error.code === RELAY_V2_CLOSE.environment_offline)
        throw new RemoteComputerFailure("computer_offline");
    }
    throw error;
  } finally {
    options.signal.removeEventListener("abort", cancel);
  }
}

export class RemoteComputerPeer {
  readonly #session: Session;
  readonly #assertCurrent: () => void;
  #pending: PendingReview | undefined;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #streams = 0;

  constructor(session: Session, assertCurrent: () => void, pending?: PendingReview) {
    this.#session = session;
    this.#assertCurrent = assertCurrent;
    this.#pending = pending;
    this.#scheduleIdle();
    void session.closed.then(() => clearTimeout(this.#idle));
  }

  get closed(): Promise<Error> {
    return this.#session.closed;
  }

  close(): void {
    this.#session.close();
  }

  approved(): void {
    this.#pending = undefined;
    this.#scheduleIdle();
  }

  #scheduleIdle() {
    clearTimeout(this.#idle);
    if (this.#streams) return;
    const timeout = this.#pending
      ? Math.max(0, this.#pending.expiresAt - Date.now())
      : CHANNEL_IDLE_MS;
    this.#idle = setTimeout(() => this.close(), timeout).unref();
  }

  async #open(
    path: string,
    input: { method: "POST"; body: object } | { method: "UPGRADE" },
    signal: AbortSignal,
    beforeSend?: () => void,
  ): Promise<Stream> {
    this.#assertCurrent();
    this.#streams++;
    clearTimeout(this.#idle);
    const release = () => {
      this.#streams--;
      this.#scheduleIdle();
    };
    try {
      const stream = await openChannelStream(
        this.#session,
        path,
        { priority: input.method === "UPGRADE" ? "interactive-terminal" : "control" },
        input,
        signal,
        () => {
          this.#assertCurrent();
          beforeSend?.();
        },
      );
      void stream.finished.then(release);
      return stream;
    } catch (error) {
      release();
      throw error;
    }
  }

  async #request(path: string, body: object, signal: AbortSignal, beforeSend?: () => void) {
    const stream = await this.#open(path, { method: "POST", body }, signal, beforeSend);
    try {
      const reply = await readChannelStream(stream);
      const result = await readChannelJson(reply.body);
      this.#assertCurrent();
      return { ...reply.head, body: result };
    } finally {
      stream.reset();
    }
  }

  async pending(signal: AbortSignal): Promise<PendingReview | undefined> {
    const pending = this.#pending;
    if (!pending) return;
    const reply = await this.#request(DEVICE_ACCESS_PATHS.approval, {}, signal);
    if (reply.status !== 200) throw new RemoteComputerFailure("failed");
    const result = approvalStatusSchema.parse(reply.body);
    if (result.state === "pending") return { ...pending, expiresAt: result.expiresAt };
    if (result.state === "approved") {
      this.approved();
      return;
    }
    this.close();
    throw new RemoteComputerFailure(result.state === "denied" ? "device_revoked" : "failed");
  }

  async devices(signal: AbortSignal): Promise<TrustedDevices> {
    const reply = await this.#request(DEVICE_ACCESS_PATHS.devices, {}, signal);
    if (reply.status === 401 || reply.status === 403)
      throw new RemoteComputerFailure("device_revoked");
    if (reply.status !== 200) throw new RemoteComputerFailure("failed");
    return trustedDevicesSchema.parse(reply.body);
  }

  async status(signal: AbortSignal): Promise<EnvironmentHello> {
    const reply = await this.#request(CLI_COMPUTER_STATUS_PATH, {}, signal);
    if (reply.status === 404 || reply.status === 405)
      throw new RemoteComputerFailure("update_daemon");
    if (reply.status !== 200) throw new RemoteComputerFailure("failed");
    return environmentHelloSchema.parse(reply.body);
  }

  async workbench(
    operation: CliWorkbenchOperation,
    signal: AbortSignal,
  ): Promise<CliWorkbenchReply> {
    const catalog = operation.kind === "catalog";
    const reply = await this.#request(
      catalog ? CLI_WORKBENCH_CATALOG_PATH : CLI_WORKBENCH_SCREEN_PATH,
      catalog ? {} : { reference: operation.reference },
      signal,
    );
    if (reply.status === 401 || reply.status === 403)
      throw new RemoteComputerFailure("device_revoked");
    if (reply.status !== 200) throw new RemoteComputerFailure("failed");
    return cliWorkbenchReplySchema.parse(reply.body);
  }

  async terminalRecords(signal: AbortSignal): Promise<TerminalStream> {
    const stream = await this.#open(CLI_TERMINAL_RELAY_PATH, { method: "UPGRADE" }, signal);
    try {
      const { head, body } = await readChannelStream(stream);
      this.#assertCurrent();
      if (head.status !== 200 || head.headers["content-type"] !== TERMINAL_RECORDS_CONTENT_TYPE)
        throw new RemoteComputerFailure("failed");
      const assertCurrent = this.#assertCurrent;
      return {
        close: () => stream.reset(),
        async send(bytes: Uint8Array) {
          assertCurrent();
          await stream.send(Uint8Array.from(bytes));
        },
        body: (async function* () {
          for await (const bytes of body) {
            assertCurrent();
            yield bytes;
          }
        })(),
      };
    } catch (error) {
      stream.reset();
      throw error;
    }
  }

  async *agent(
    generation: string,
    source: LinkIdentity,
    operation: AgentOperation,
    signal: AbortSignal,
  ): AsyncGenerator<AgentRecord> {
    const writing = isAgentWrite(operation);
    let dispatched = false;
    let stream: Stream | undefined;
    try {
      stream = await this.#open(
        writing ? CLI_AGENT_WRITE_PATH : CLI_AGENT_READ_PATH,
        {
          method: "POST",
          body: { generation, source, operation, ...(writing && { admission: 1 }) },
        },
        signal,
        () => {
          dispatched = true;
        },
      );
      const { head, body } = await readChannelStream(stream);
      if (head.status === 401 || head.status === 403) {
        yield { kind: "error", code: "device_revoked" };
        return;
      }
      if (head.status === 404 || head.status === 405) {
        yield { kind: "error", code: "update_daemon" };
        return;
      }
      if (
        head.status !== 200 ||
        head.headers["content-type"]?.split(";")[0] !== "application/x-ndjson"
      )
        throw new Error("The Computer did not return an Agent stream.");
      for await (const record of readAgentRecords(body)) {
        this.#assertCurrent();
        yield record;
      }
    } catch (error) {
      if (!dispatched || !writing) throw error;
      yield { kind: "agent_error", code: "outcome_unknown" };
    } finally {
      stream?.reset();
    }
  }

  async terminalWrite(
    generation: string,
    source: LinkIdentity,
    operation: TerminalWriteOperation,
    signal: AbortSignal,
  ): Promise<TerminalWriteResult> {
    let dispatched = false;
    try {
      const reply = await this.#request(
        CLI_TERMINAL_WRITE_PATH,
        { generation, source, operation },
        signal,
        () => {
          dispatched = true;
        },
      );
      if (reply.status === 401 || reply.status === 403)
        return { kind: "error", code: "device_revoked" };
      if (reply.status === 404 || reply.status === 405)
        return { kind: "error", code: "update_daemon" };
      if (reply.status === 400) return { kind: "error", code: "failed" };
      if (reply.status === 200) {
        const result = terminalWriteResultSchema.parse(reply.body);
        if (
          result.kind === "sent" ||
          result.kind === "executed" ||
          result.kind === "terminal_error" ||
          (result.kind === "error" &&
            (result.code === "link_changed" ||
              result.code === "remote_write_disabled" ||
              result.code === "device_revoked"))
        )
          return result;
      }
    } catch (error) {
      if (!dispatched) throw error;
    }
    return { kind: "terminal_error", code: "outcome_unknown" };
  }

  async update(generation: string, source: LinkIdentity, signal: AbortSignal): Promise<void> {
    let dispatched = false;
    try {
      const reply = await this.#request(
        REMOTE_RUNTIME_UPDATE_PATH,
        { generation, source, admission: 1 },
        signal,
        () => {
          dispatched = true;
        },
      );
      if (reply.status === 202) return;
      if (reply.status === 409) throw new RemoteComputerFailure("link_changed");
      if (reply.status === 401) throw new RemoteComputerFailure("device_revoked");
      if (reply.status >= 500) throw new RemoteComputerFailure("unconfirmed");
      if (
        reply.status === 403 &&
        errorSchema.safeParse(reply.body).data?.error === "remote_write_disabled"
      )
        throw new RemoteComputerFailure("remote_write_disabled");
      throw new RemoteComputerFailure("update_unavailable");
    } catch (error) {
      if (error instanceof RemoteComputerFailure || !dispatched) throw error;
      throw new RemoteComputerFailure("unconfirmed");
    }
  }
}
