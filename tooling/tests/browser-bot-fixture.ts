import { join } from "node:path";

import type { Browser, Page } from "@playwright/test";

import { installScriptedCodingAgent } from "./fake-coding-agent.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { localOwnerFetch, type LocalOwnerFetch } from "./local-environment.ts";

export interface BrowserBotEnvironmentOptions {
  readonly browser: Browser;
  readonly root: string;
  readonly coreSocket: string;
  readonly coreSockets?: string[];
  readonly env?: NodeJS.ProcessEnv;
  readonly scriptedCodingAgent?: boolean;
}

export interface BrowserBotEnvironment {
  readonly linked: LinkedEnvironment;
  readonly origin: string;
  readonly environmentId: string;
  /** Group A Computer URL over Relay (`/computers/<environmentId>?service=...`). */
  readonly href: string;
  /** Group A Bot conversation URL over Relay (`/computers/<environmentId>/bots/<botId>?service=...`). */
  botHref(botId: string): string;
  /** Group A Settings modal URL on this Computer (`/computers/<environmentId>?service=...&settings=<section>`). */
  settingsHref(section: string): string;
  signIn(page: Page): Promise<void>;
  owner(): Promise<LocalOwnerFetch>;
  dispose(): Promise<void>;
}

/**
 * Post-ADR-0087 browser test environment for Group A Computer features (Bots, Models, Connectors,
 * Routines, Right rail): connects the browser to a real Rust Host daemon over the Relay Secure Channel
 * while exposing `owner()` over `daemon.sock` for deterministic test setup and verification.
 */
export async function startBrowserBotEnvironment(
  options: BrowserBotEnvironmentOptions,
): Promise<BrowserBotEnvironment> {
  const stateDirectory = join(options.root, "state");
  if (options.scriptedCodingAgent) installScriptedCodingAgent(options.root);
  const linked = await startLinkedEnvironment({
    browser: options.browser,
    root: options.root,
    coreSocket: options.coreSocket,
    ...(options.coreSockets && { coreSockets: options.coreSockets }),
    ...(options.env && { env: options.env }),
  });
  const daemonSocket = await linked.hostDaemon.origin;
  const owner = () => localOwnerFetch(stateDirectory, daemonSocket);
  if (options.scriptedCodingAgent) {
    const post = await owner();
    const detected = await post("/api/models/cli/detect", {});
    if (!detected.ok) {
      await linked.dispose();
      throw new Error(`Coding plan discovery failed: ${detected.status}`);
    }
  }
  const serviceParam = linked.site.service.origin.origin;
  const environmentId = linked.target.environmentId;
  return {
    linked,
    origin: linked.site.webOrigin,
    environmentId,
    href: linked.remoteHref,
    botHref(botId: string) {
      const url = new URL(`/computers/${environmentId}/bots/${botId}`, linked.site.webOrigin);
      url.searchParams.set("service", serviceParam);
      return url.href;
    },
    settingsHref(section: string) {
      const url = new URL(linked.remoteHref);
      url.searchParams.set("settings", section);
      return url.href;
    },
    signIn: (page) => linked.signIn(page),
    owner,
    dispose: () => linked.dispose(),
  };
}
