import { commitGrant, deviceVerificationCode } from "@sigo/access/client";
import {
  approvalStatusSchema,
  challengeResponseSchema,
  DEVICE_ACCESS_PATHS,
  grantPendingSchema,
  proofMessage,
  token,
  trustedDevicesSchema,
  type ApprovalStatus,
  type DeviceProof,
  type ProofPurpose,
  type TrustedDevices,
} from "@sigo/access/contract";
import type { AccountApi } from "@sigo/accounts/client";
import { DESKTOP_WORKBENCH_ORIGIN } from "@sigo/accounts/contract";
import {
  ENVIRONMENT_HELLO_PATH,
  environmentHello,
  environmentHelloReplySchema,
  type EnvironmentHelloReply,
} from "@sigo/environment/contract";
import {
  acceptEnvironmentHello,
  EnvironmentUpdateRequired,
} from "@sigo/environment/protocol-session";
import {
  openStreamThroughRelay,
  requestThroughRelay,
  type RelayStreamTunnel,
  type RelayTunnelTarget,
} from "@sigo/relay/client";
import {
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  TERMINAL_RECORDS_CONTENT_TYPE,
} from "@sigo/terminals/contract";
import { WebSocket } from "ws";

import {
  CLI_AGENT_FEATURE,
  CLI_AGENT_READ_PATH,
  CLI_AGENT_WRITE_PATH,
  isAgentWrite,
  type AgentOperation,
  type AgentRecord,
} from "./cli-agent-contract.ts";
import { readAgentRecords } from "./cli-agent-stream.ts";
import {
  CLI_TERMINAL_ATTACH_FEATURE,
  CLI_TERMINAL_ATTACH_WRITE_FEATURE,
  CLI_TERMINAL_RELAY_PATH,
} from "./cli-terminal-attach-contract.ts";
import {
  CLI_TERMINAL_WRITE_FEATURE,
  CLI_TERMINAL_WRITE_PATH,
  terminalWriteResultSchema,
  type TerminalWriteOperation,
  type TerminalWriteResult,
} from "./cli-terminal-write-contract.ts";
import {
  CLI_WORKBENCH_CATALOG_PATH,
  CLI_WORKBENCH_FEATURE,
  CLI_WORKBENCH_SCREEN_PATH,
  cliWorkbenchReplySchema,
  type CliWorkbenchOperation,
  type CliWorkbenchReply,
} from "./cli-workbench-contract.ts";
import {
  REMOTE_RUNTIME_UPDATE_FEATURE,
  REMOTE_RUNTIME_UPDATE_PATH,
  type RemoteComputerError,
} from "./remote-computer-contract.ts";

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

export type ComputerSession =
  | { session: string }
  | { session: string; code: string; expiresAt: number };

type PeerReply = { status: number; session?: string | null; body: unknown };

interface PeerOptions {
  target: Omit<RelayTunnelTarget, "openSocket">;
  identity: ComputerIdentity;
  signal: AbortSignal;
  lifetime: AbortSignal;
  assertCurrent: () => void;
}

function publicDeviceKey(publicKey: string): DeviceProof["key"] {
  const raw = Buffer.from(publicKey, "base64url");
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

export class RemoteComputerPeer {
  readonly #options: PeerOptions;
  readonly #target: RelayTunnelTarget;

  constructor(options: PeerOptions) {
    this.#options = options;
    this.#target = {
      ...options.target,
      // The Relay already accepts this native transport origin. Account JWT and Access proof authenticate each request.
      openSocket: (url, protocols) =>
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ws matches the events and frames used by the Relay with different DOM overloads.
        new WebSocket(url, protocols, {
          origin: DESKTOP_WORKBENCH_ORIGIN,
        }) as unknown as globalThis.WebSocket,
    };
  }

  withSignal(signal: AbortSignal): RemoteComputerPeer {
    return new RemoteComputerPeer({
      ...this.#options,
      signal: AbortSignal.any([this.#options.lifetime, signal]),
    });
  }

  async #request(
    path: string,
    body: object,
    session: string | null,
    onDispatch?: () => void,
  ): Promise<PeerReply> {
    const { signal, assertCurrent } = this.#options;
    signal.throwIfAborted();
    assertCurrent();
    const response = await requestThroughRelay(
      this.#target,
      { path, body: JSON.stringify(body), session },
      signal,
      () => {
        assertCurrent();
        onDispatch?.();
      },
    );
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > 1024 * 1024) throw new Error("Computer reply is too large.");
        chunks.push(chunk);
      }
      assertCurrent();
      return {
        status: response.head.status,
        ...(response.head.session !== undefined && { session: response.head.session }),
        body: size ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown) : undefined,
      };
    } finally {
      response.close();
    }
  }

  async #proof(purpose: ProofPurpose, session: string | null, commitment?: string) {
    const issued = await this.#request(
      DEVICE_ACCESS_PATHS.challenge,
      { purpose, ...(commitment && { commitment }) },
      session,
    );
    if (issued.status === 401) return undefined;
    if (issued.status !== 200) throw new Error("Computer proof challenge was refused.");
    const { challenge } = challengeResponseSchema.parse(issued.body);
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      this.#options.identity.signingKey,
      new TextEncoder().encode(proofMessage(purpose, challenge)),
    );
    return {
      challenge,
      key: publicDeviceKey(this.#options.identity.publicKey),
      signature: Buffer.from(signature).toString("base64url"),
    };
  }

  async connect(account: AccountApi, name: string): Promise<ComputerSession> {
    const proof = await this.#proof("connect", null);
    if (!proof) throw new Error("Computer connection challenge was refused.");
    const existing = await this.#request(DEVICE_ACCESS_PATHS.connect, proof, null);
    if (existing.status === 200) return { session: token.parse(existing.session) };
    if (existing.status !== 401) throw new Error("Computer connection was refused.");

    const { nonce, commitment } = await commitGrant(proof.key, sha256);
    const grantProof = await this.#proof("grant", null, commitment);
    if (!grantProof) throw new Error("Computer enrollment challenge was refused.");
    const grant = await account.requestBootstrapGrant(
      this.#target.environmentId,
      grantProof.key,
      this.#options.signal,
    );
    const reply = await this.#request(
      DEVICE_ACCESS_PATHS.grant,
      {
        ...grantProof,
        grant,
        nonce,
        device: { name, kind: "computer" },
      },
      null,
    );
    if (
      reply.status === 403 &&
      typeof reply.body === "object" &&
      reply.body &&
      "error" in reply.body &&
      reply.body.error === "device_revoked"
    )
      throw new RemoteComputerFailure("device_revoked");
    if (reply.status === 200) return { session: token.parse(reply.session) };
    if (reply.status !== 202) throw new Error("Computer enrollment was refused.");
    const { pending } = grantPendingSchema.parse(reply.body);
    return {
      session: token.parse(reply.session),
      expiresAt: pending.expiresAt,
      code: await deviceVerificationCode(this.#target.pin, grantProof, nonce, sha256),
    };
  }

  async approval(session: string): Promise<ApprovalStatus> {
    const reply = await this.#request(DEVICE_ACCESS_PATHS.approval, {}, session);
    if (reply.status !== 200) throw new Error("Computer approval status was refused.");
    return approvalStatusSchema.parse(reply.body);
  }

  async devices(session: string): Promise<TrustedDevices | undefined> {
    const proof = await this.#proof("devices", session);
    if (!proof) return;
    const reply = await this.#request(DEVICE_ACCESS_PATHS.devices, proof, session);
    if (reply.status === 401 || reply.status === 403) return;
    if (reply.status !== 200) throw new Error("Computer device list was refused.");
    return trustedDevicesSchema.parse(reply.body);
  }

  async hello(version: string, session: string): Promise<EnvironmentHelloReply> {
    const hello = {
      ...environmentHello(version),
      features: [
        REMOTE_RUNTIME_UPDATE_FEATURE,
        CLI_WORKBENCH_FEATURE,
        CLI_AGENT_FEATURE,
        CLI_TERMINAL_ATTACH_FEATURE,
        CLI_TERMINAL_ATTACH_WRITE_FEATURE,
        CLI_TERMINAL_WRITE_FEATURE,
      ],
    };
    const reply = await this.#request(ENVIRONMENT_HELLO_PATH, hello, session);
    if (reply.status === 404 || reply.status === 405)
      throw new RemoteComputerFailure("update_daemon");
    if (reply.status !== 200) throw new Error("Computer protocol negotiation was refused.");
    const parsed = environmentHelloReplySchema.parse(reply.body);
    try {
      acceptEnvironmentHello(hello, parsed);
    } catch (error) {
      if (!(error instanceof EnvironmentUpdateRequired)) throw error;
    }
    return parsed;
  }

  async workbench(session: string, operation: CliWorkbenchOperation): Promise<CliWorkbenchReply> {
    const catalog = operation.kind === "catalog";
    const proof = await this.#proof(catalog ? "layout-read" : "observe", session);
    if (!proof) throw new RemoteComputerFailure("device_revoked");
    const reply = await this.#request(
      catalog ? CLI_WORKBENCH_CATALOG_PATH : CLI_WORKBENCH_SCREEN_PATH,
      { ...proof, ...(!catalog && { reference: operation.reference }) },
      session,
    );
    if (reply.status === 401 || reply.status === 403)
      throw new RemoteComputerFailure("device_revoked");
    if (reply.status !== 200) throw new RemoteComputerFailure("failed");
    return cliWorkbenchReplySchema.parse(reply.body);
  }

  async terminalRecords(session: string): Promise<RelayStreamTunnel> {
    const { signal, assertCurrent } = this.#options;
    const proof = await this.#proof("observe", session);
    if (!proof) throw new RemoteComputerFailure("device_revoked");
    assertCurrent();
    const stream = await openStreamThroughRelay(
      this.#target,
      {
        path: CLI_TERMINAL_RELAY_PATH,
        body: JSON.stringify(proof),
        session,
        downstreamFraming: "message",
        maxMessageBytes: MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
      },
      signal,
    );
    try {
      assertCurrent();
      if (
        stream.head.status !== 200 ||
        stream.head.contentType.split(";")[0] !== TERMINAL_RECORDS_CONTENT_TYPE
      )
        throw new RemoteComputerFailure("failed");
    } catch (error) {
      stream.close();
      throw error;
    }
    return {
      ...stream,
      async send(bytes) {
        assertCurrent();
        await stream.send(bytes);
      },
      body: (async function* () {
        for await (const bytes of stream.body) {
          assertCurrent();
          yield bytes;
        }
      })(),
    };
  }

  async *agent(
    session: string,
    generation: string,
    source: { id: string; generation: string },
    operation: AgentOperation,
    approvalAware: boolean,
  ): AsyncGenerator<AgentRecord> {
    const { signal, assertCurrent } = this.#options;
    const writing = isAgentWrite(operation);
    const proof = await this.#proof(writing ? "cli-agent-write" : "cli-agent-read", session);
    if (!proof) throw new RemoteComputerFailure("device_revoked");
    assertCurrent();
    let dispatched = false;
    try {
      const response = await requestThroughRelay(
        this.#target,
        {
          path: writing ? CLI_AGENT_WRITE_PATH : CLI_AGENT_READ_PATH,
          body: JSON.stringify({
            ...proof,
            generation,
            source,
            operation,
            ...(writing && approvalAware && { admission: 1 }),
          }),
          session,
        },
        signal,
        () => {
          assertCurrent();
          dispatched = true;
        },
      );
      try {
        if (response.head.status === 401 || response.head.status === 403) {
          yield { kind: "error", code: "device_revoked" };
          return;
        }
        if (response.head.status === 404 || response.head.status === 405) {
          yield { kind: "error", code: "update_daemon" };
          return;
        }
        if (
          response.head.status !== 200 ||
          response.head.contentType.split(";")[0] !== "application/x-ndjson"
        )
          throw new Error("The Computer did not return an Agent stream.");
        for await (const record of readAgentRecords(response.body)) {
          assertCurrent();
          yield record;
        }
      } finally {
        response.close();
      }
    } catch (error: unknown) {
      if (!dispatched || !writing) throw error;
      yield { kind: "agent_error", code: "outcome_unknown" };
    }
  }

  async terminalWrite(
    session: string,
    generation: string,
    source: { id: string; generation: string },
    operation: TerminalWriteOperation,
  ): Promise<TerminalWriteResult> {
    const proof = await this.#proof("cli-terminal-write", session);
    if (!proof) throw new RemoteComputerFailure("device_revoked");
    let dispatched = false;
    try {
      const reply = await this.#request(
        CLI_TERMINAL_WRITE_PATH,
        { ...proof, generation, source, operation },
        session,
        () => {
          dispatched = true;
        },
      );
      if (reply.status === 401 || reply.status === 403)
        return { kind: "error", code: "device_revoked" };
      if (reply.status === 404 || reply.status === 405)
        return { kind: "error", code: "update_daemon" };
      if (reply.status === 400) return { kind: "error", code: "failed" };
      if (reply.status !== 200) return { kind: "terminal_error", code: "outcome_unknown" };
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
      return { kind: "terminal_error", code: "outcome_unknown" };
    } catch (error) {
      if (!dispatched) throw error;
      return { kind: "terminal_error", code: "outcome_unknown" };
    }
  }

  async update(
    session: string,
    generation: string,
    source: { id: string; generation: string },
  ): Promise<void> {
    const proof = await this.#proof("runtime-update", session);
    if (!proof) throw new RemoteComputerFailure("device_revoked");
    let reply: PeerReply;
    try {
      reply = await this.#request(
        REMOTE_RUNTIME_UPDATE_PATH,
        { ...proof, generation, source, admission: 1 },
        session,
      );
    } catch (error) {
      if (error instanceof RemoteComputerFailure) throw error;
      // A dropped reply cannot tell us whether the destination already accepted the update.
      throw new RemoteComputerFailure("unconfirmed");
    }
    if (reply.status === 202) return;
    if (reply.status === 409) throw new RemoteComputerFailure("link_changed");
    if (reply.status === 401) throw new RemoteComputerFailure("device_revoked");
    if (
      reply.status === 403 &&
      typeof reply.body === "object" &&
      reply.body &&
      "error" in reply.body
    ) {
      if (reply.body.error === "remote_write_disabled")
        throw new RemoteComputerFailure("remote_write_disabled");
      if (reply.body.error === "invalid_proof") throw new RemoteComputerFailure("device_revoked");
    }
    throw new RemoteComputerFailure("update_unavailable");
  }
}
