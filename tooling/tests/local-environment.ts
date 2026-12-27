import { join } from "node:path";

import type { Page } from "@playwright/test";

import { startAccountWebHost } from "./account-web-host.ts";
import { installScriptedCodingAgent } from "./fake-coding-agent.ts";
import { runHostDaemon, trustNewDevices } from "./host-daemon-fixture.ts";
import {
  connectProtoLocalDaemon,
  defaultProtoBackendRegistry,
  encodeProtoOwnerCookie,
} from "./proto-backend/index.ts";
import { seedTerminalKeyboardCalibration } from "./terminal-keyboard-fixture.ts";

// Local Rust Host daemon fixture: starts a real Host daemon over its local Unix domain socket (`daemon.sock`)
// alongside a static Miniflare Web host serving `apps/web/dist` for Group A Web specs.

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
  /** Static Web origin serving `apps/web/dist`. */
  origin: string;
  environmentId: string;
  /** Base Web URL for this test host. */
  href: string;
  /** Prepare page state before navigation. */
  signIn(page: Page): Promise<void>;
  /** Node-side local owner: dispatches over the Rust Host daemon Unix socket (`daemon.sock`). */
  owner(): Promise<LocalOwnerFetch>;
  dispose(): Promise<void>;
}

/** Node-side local owner request: `POST <path>`, JSON body (default `{}`), returns Web `Response` (raw stream). */
export type LocalOwnerFetch = ((
  path: string,
  body?: unknown,
  signal?: AbortSignal,
) => Promise<Response>) & {
  /** Encoded state-directory token for Unix-socket proto-backend dispatch. */
  readonly cookie: string;
};

/**
 * Node-side local owner client talking directly to the Rust Host daemon over `daemon.sock`.
 */
export async function localOwnerFetch(
  stateDirectory: string,
  origin: string,
): Promise<LocalOwnerFetch> {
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

/** Read the local Environment ID from the Rust Host daemon over `daemon.sock`. */
export async function readLocalEnvironmentId(origin: string) {
  const stateDirectory = defaultProtoBackendRegistry.resolveStateDirectoryForOrigin(origin);
  if (!stateDirectory) {
    throw new Error(`No registered Host daemon state directory for origin ${origin}.`);
  }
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

export async function startLocalEnvironment(
  options: LocalEnvironmentOptions,
): Promise<LocalEnvironment> {
  const { root } = options;
  const stateDirectory = join(root, "state");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...options.env,
    HOME: root,
    SIGO_STATE_DIR: stateDirectory,
    HC_SOCKET: options.coreSocket,
    SIGO_CORE_SOCKETS: JSON.stringify(options.coreSockets ?? []),
  };
  delete env.SIGO_RELAY_ORIGIN;
  if (options.scriptedCodingAgent) installScriptedCodingAgent(root);
  // New-device approval has its own specs, which use the linked fixture's default.
  trustNewDevices(env);
  const hostDaemon = runHostDaemon(env, undefined, false, options.daemonExecutable);
  const webHost = startAccountWebHost();
  try {
    await hostDaemon.origin;
    const origin = await webHost.ready;
    defaultProtoBackendRegistry.registerLocalOrigin(origin, stateDirectory);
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
      href: new URL("/", origin).href,
      async signIn(page) {
        if (!options.uncalibratedKeyboard) await seedTerminalKeyboardCalibration(page, origin);
      },
      owner: () => localOwnerFetch(stateDirectory, origin),
      async dispose() {
        await Promise.allSettled([webHost.dispose(), hostDaemon.stop()]);
      },
    };
  } catch (error) {
    await Promise.allSettled([webHost.dispose(), hostDaemon.stop()]);
    throw error;
  }
}
