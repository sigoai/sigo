import { join } from "node:path";

import type { BrowserContext, Page } from "@playwright/test";

import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import { installScriptedCodingAgent } from "./fake-coding-agent.ts";
import { runHostDaemon } from "./host-daemon-fixture.ts";
import {
  connectProtoLocalDaemon,
  defaultProtoBackendRegistry,
  encodeProtoOwnerCookie,
  isProtoTestBackend,
} from "./proto-backend/index.ts";
import { seedTerminalKeyboardCalibration } from "./terminal-keyboard-fixture.ts";

// Environment on the local workbench (ADR-0014): a real Host daemon started by `sigo start`, unlinked from any Account or Relay.
// The browser enters as the local owner: like `sigo open`, it reads the local credential from the state directory
// to sign a one-time token, exchanges it at `/api/local/session` for an HttpOnly cookie in the page's BrowserContext,
// and opens the workbench URL directly. Use this by default for browser-centric tests (Observing, Take control,
// Spaces, Inbox, command palette, Panes, layouts); use `linked-environment.ts` for Account, Relay, and Trusted device tests.

/** Take-control calls sent over the data channel from this page (`sigoLocalTakes` test hook), in send order. */
export async function localTakes(
  page: Page,
): Promise<{ address: string; cols: number; rows: number }[]> {
  return page.evaluate(() => {
    const takes: unknown = Reflect.get(globalThis, "sigoLocalTakes");
    return Array.isArray(takes) ? structuredClone(takes) : [];
  });
}

/** Presize calls (SIGO-299, take-control on background mount) recorded by `sigoLocalPresizes`, in send order. */
export async function localPresizes(
  page: Page,
): Promise<{ address: string; cols: number; rows: number }[]> {
  return page.evaluate(() => {
    const presizes: unknown = Reflect.get(globalThis, "sigoLocalPresizes");
    return Array.isArray(presizes) ? structuredClone(presizes) : [];
  });
}

/** Terminals mounted over the data channel on this page (test-build hook `sigoLocalMounts`, SIGO-339), in mount order. */
export async function localMounts(page: Page): Promise<{ address: string; mountId: number }[]> {
  return page.evaluate(() => {
    const mounts: unknown = Reflect.get(globalThis, "sigoLocalMounts");
    return Array.isArray(mounts) ? structuredClone(mounts) : [];
  });
}

export interface LocalEnvironmentOptions {
  /** Test root directory: Host daemon state is placed in `<root>/state`, and HOME points here. */
  root: string;
  /** Host daemon HC_SOCKET. */
  coreSocket: string;
  /** Use the pinned executable when exercising an already installed Host daemon. */
  daemonExecutable?: string;
  /** Additional core sockets (SIGO_CORE_SOCKETS). */
  coreSockets?: string[];
  /** Extra environment variables passed through to Host daemon. */
  env?: NodeJS.ProcessEnv;
  /** Start calibration tests from real initial preferences. */
  uncalibratedKeyboard?: boolean;
  /**
   * Put the scripted coding agent on the login shell's PATH (ADR-0057: Host daemon has no scripted
   * model), so Codex is Ready and every new Bot answers with the scripted Bot replies.
   */
  scriptedCodingAgent?: boolean;
}

export interface LocalEnvironment {
  /** Environment variables shared by Host daemon and CLI (including the state directory). */
  env: NodeJS.ProcessEnv;
  hostDaemon: ReturnType<typeof runHostDaemon>;
  /** Local listener origin (local workbench page and same-origin `/api`). */
  origin: string;
  environmentId: string;
  /** Workbench URL for this computer `/computers/<environmentId>` (absolute URL). */
  href: string;
  /** Sign the page's BrowserContext in as the local owner (call before opening href; one take-control scope per context). */
  signIn(page: Page): Promise<void>;
  /** Node-side local owner: redeems a new session and returns a POST helper with cookie and Origin targeting the local listener directly. */
  owner(): Promise<LocalOwnerFetch>;
  dispose(): Promise<void>;
}

/**
 * Redeem a local-owner cookie for a BrowserContext. Each redemption creates a new session, i.e. an independent
 * take-control scope: two "devices" each use their own BrowserContext. `stateDirectory` is Host daemon's `SIGO_STATE_DIR`.
 */
export async function signInLocalOwner(
  context: BrowserContext,
  stateDirectory: string,
  origin: string,
) {
  const credential = readLocalCredential(stateDirectory);
  if (!credential) throw new Error(`没有本机凭据：${stateDirectory}`);
  const response = await context.request.post(new URL("/api/local/session", origin).href, {
    headers: { Origin: origin },
    data: { token: issueLocalOwnerToken(credential) },
  });
  if (response.status() !== 200) throw new Error(`本机 token 兑换失败：${response.status()}`);
}

/** Node-side local owner request: `POST <path>`, JSON body (default `{}`), returns Web `Response` (raw stream). */
export type LocalOwnerFetch = ((
  path: string,
  body?: unknown,
  signal?: AbortSignal,
) => Promise<Response>) & {
  /** Session cookie (attach when opening the `/api/terminal/records` data channel). */
  readonly cookie: string;
};

/**
 * Node-side local owner client: like `sigo open`, reads the local credential, signs a one-time token,
 * exchanges it for a cookie, and sends requests directly to the local listener (matching contract loopback transport).
 * Each call redeems a fresh session.
 */
export async function localOwnerFetch(
  stateDirectory: string,
  origin: string,
): Promise<LocalOwnerFetch> {
  if (isProtoTestBackend()) {
    defaultProtoBackendRegistry.registerLocalOrigin(origin, stateDirectory);
    const cookie = encodeProtoOwnerCookie(stateDirectory);
    const post = (path: string, body: unknown = {}, signal?: AbortSignal) =>
      defaultProtoBackendRegistry.dispatchLocalOwner(
        { stateDirectory, origin, ...(signal && { signal }) },
        path,
        body,
      );
    return Object.assign(post, { cookie });
  }
  const credential = readLocalCredential(stateDirectory);
  if (!credential) throw new Error(`没有本机凭据：${stateDirectory}`);
  const redeemed = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
  });
  if (redeemed.status !== 200) throw new Error(`本机 token 兑换失败：${redeemed.status}`);
  const cookie = redeemed.headers.getSetCookie()[0]?.split(";")[0];
  if (!cookie) throw new Error("兑换没有下发 cookie。");
  const post = (path: string, body: unknown = {}, signal?: AbortSignal) =>
    fetch(new URL(path, origin), {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(body),
      ...(signal && { signal }),
    });
  return Object.assign(post, { cookie });
}

/** Local Environment ID embedded in the local page SPA shell (`<meta name="sigo-local-environment">`). */
export async function readLocalEnvironmentId(origin: string) {
  if (isProtoTestBackend()) {
    const stateDirectory = defaultProtoBackendRegistry.resolveStateDirectoryForOrigin(origin);
    if (stateDirectory) {
      const client = await connectProtoLocalDaemon(stateDirectory);
      try {
        const hello = await client.hello();
        const id = hello.daemon?.environmentId;
        if (!id) throw new Error("Proto daemon HelloResponse omitted daemon.environmentId.");
        return id;
      } finally {
        client.close();
      }
    }
  }
  const html = await (await fetch(new URL("/", origin))).text();
  const id = /<meta name="sigo-local-environment" content="([^"]+)"/.exec(html)?.[1];
  if (!id) throw new Error("本机页面没有标记环境 id。");
  return id;
}

export async function startLocalEnvironment(
  options: LocalEnvironmentOptions,
): Promise<LocalEnvironment> {
  const { root } = options;
  const stateDirectory = join(root, "state");
  // Same environment as linked-environment (inherits test process SHELL, LANG, etc. needed by login shells in new Terminals),
  // overriding only HOME, state directory, and core to point at this run's root; unlinked from Account and Relay.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...options.env,
    HOME: root,
    SIGO_STATE_DIR: stateDirectory,
    HC_SOCKET: options.coreSocket,
    SIGO_CORE_SOCKETS: JSON.stringify(options.coreSockets ?? []),
    SIGO_PORT: "0",
  };
  delete env.SIGO_RELAY_ORIGIN;
  if (options.scriptedCodingAgent) installScriptedCodingAgent(root);
  const hostDaemon = runHostDaemon(env, undefined, false, options.daemonExecutable);
  try {
    const origin = await hostDaemon.origin;
    if (isProtoTestBackend()) {
      defaultProtoBackendRegistry.registerLocalOrigin(origin, stateDirectory);
    }
    const environmentId = await readLocalEnvironmentId(origin);
    if (options.scriptedCodingAgent) {
      // Discovery runs before any Bot exists, so a new Bot picks the scripted Codex.
      const owner = await localOwnerFetch(stateDirectory, origin);
      const detected = await owner("/api/models/cli/detect", {});
      if (!detected.ok) throw new Error(`Coding plan discovery failed: ${detected.status}`);
    }
    return {
      env,
      hostDaemon,
      origin,
      environmentId,
      href: new URL(`/computers/${environmentId}`, origin).href,
      async signIn(page) {
        if (!options.uncalibratedKeyboard) await seedTerminalKeyboardCalibration(page, origin);
        await signInLocalOwner(page.context(), stateDirectory, origin);
      },
      owner: () => localOwnerFetch(stateDirectory, origin),
      dispose: () => hostDaemon.stop(),
    };
  } catch (error) {
    await hostDaemon.stop();
    throw error;
  }
}
