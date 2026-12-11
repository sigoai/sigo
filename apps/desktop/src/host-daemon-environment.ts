import {
  ACCOUNT_LINK_PATH,
  ACCOUNT_LINK_STATUS_PATH,
  accountLinkStatusSchema,
  LOCAL_ENVIRONMENT_PATH,
  localEnvironmentSchema,
  type AccountLinkStatus,
  type LocalEnvironment,
} from "@sigo/environment/contract";
import {
  TERMINAL_SCREENSHOT_STAGE_PATH,
  terminalScreenshotStageReplySchema,
  type TerminalReference,
} from "@sigo/terminals/contract";
import type { z } from "zod";

import type { OwnerSession } from "./host-daemon-client.ts";

// Environment info and account linking for the main process go through the Local owner API to Host daemon (ADR-0014): the main process never reads or writes the environment state directory.
// Account linking shares the same implementation as the local page and `sigo login`; once linked, Host daemon reconnects to Relay on its own (without host messages).
// Independent of Electron; unit tests run directly against a real Host daemon.

/** Maximum time to wait for account linking (Host daemon waits at most 10s for the account Service). */
const LINK_TIMEOUT_MS = 20_000;

export class HostDaemonRefused extends Error {
  constructor(path: string, status: number) {
    super(`Host daemon ${path} ${status}`);
    this.name = "HostDaemonRefused";
  }
}

async function post<T>(
  session: OwnerSession,
  path: string,
  json: unknown,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  const response = await session.fetch({
    method: "POST",
    path,
    contentType: "application/json",
    body: new TextEncoder().encode(JSON.stringify(json)),
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new HostDaemonRefused(path, response.status);
  }
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) throw new HostDaemonRefused(path, response.status);
  return parsed.data;
}

/** This Computer's Environment (accessed via a Local owner session to the Host daemon serving the state directory). */
export class HostDaemonEnvironment {
  readonly #session: OwnerSession;
  #local: Promise<LocalEnvironment> | undefined;

  constructor(session: OwnerSession) {
    this.#session = session;
  }

  /** Environment ID and name: immutable per state directory, cached once fetched; failures are not cached and will be retried next time. */
  local(): Promise<LocalEnvironment> {
    this.#local ??= post(
      this.#session,
      LOCAL_ENVIRONMENT_PATH,
      {},
      localEnvironmentSchema,
      AbortSignal.timeout(LINK_TIMEOUT_MS),
    ).catch((error: unknown) => {
      this.#local = undefined;
      throw error;
    });
    return this.#local;
  }

  async stageScreenshot(
    target: TerminalReference,
    name: string,
    bytes: Uint8Array,
    signal: AbortSignal,
  ): Promise<string> {
    const { path } = await post(
      this.#session,
      TERMINAL_SCREENSHOT_STAGE_PATH,
      { target, name, base64: Buffer.from(bytes).toString("base64") },
      terminalScreenshotStageReplySchema,
      signal,
    );
    return path;
  }

  /** The Account currently linked to this Computer (`linked`) and the result of the latest link attempt. */
  linkStatus(signal: AbortSignal): Promise<AccountLinkStatus> {
    return post(this.#session, ACCOUNT_LINK_STATUS_PATH, {}, accountLinkStatusSchema, signal);
  }

  /** Link this Computer to the Account using the desktop Account session; by the time this responds, the attempt has finished and Host daemon is already reconnecting to Relay if linked. */
  link(service: URL, bearer: string): Promise<AccountLinkStatus> {
    return post(
      this.#session,
      ACCOUNT_LINK_PATH,
      { service: service.origin, bearer },
      accountLinkStatusSchema,
      AbortSignal.timeout(LINK_TIMEOUT_MS),
    );
  }
}
