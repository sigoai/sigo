import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";

import { app } from "electron";

import type { DesktopAccount } from "./account.ts";
import {
  agentExpiryWarning,
  agentFailureMessage,
  agentReadyLine,
  signInWithToken,
  type AgentAccount,
  type AgentLaunch,
} from "./agent-session.ts";
import { host, scheme } from "./main-constants.ts";

/** Name Desktop reports when enrolling as a device on other Environments: this computer's hostname (same source as in "My computers"). */
export type AgentRuntime = Extract<AgentLaunch, { ok: true }>;

export function deviceName() {
  return hostname().slice(0, 64) || "Sigo";
}

export function isWorkbench(url: string) {
  const parsed = URL.parse(url);
  return (
    parsed?.protocol === scheme + ":" &&
    parsed.host === host &&
    !parsed.username &&
    !parsed.password
  );
}

export function testRestartDelay(envName: string): number | undefined {
  if (app.isPackaged) return undefined;
  const raw = process.env[envName];
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 30_000 ? parsed : undefined;
}

/** Verify SIGO_TOKEN with the Service before anything else starts; exits non-zero when it is rejected or unreachable. */
export async function agentSignIn(launch: Extract<AgentLaunch, { ok: true }>) {
  const signedIn = await signInWithToken(launch.service, launch.token);
  if (!signedIn.ok) {
    console.error(agentFailureMessage(signedIn.reason, launch.service));
    app.exit(1);
    return undefined;
  }
  const warning = agentExpiryWarning(signedIn.expiresAt, Date.now());
  if (warning) console.warn(warning);
  return signedIn.account;
}

/** CDP endpoint of this run: the explicit `--remote-debugging-port`, or the port Chromium picked (written to DevToolsActivePort). */
export async function agentCdpEndpoint(): Promise<string> {
  const explicit = Number(app.commandLine.getSwitchValue("remote-debugging-port"));
  if (Number.isInteger(explicit) && explicit > 0) return `http://127.0.0.1:${explicit}`;
  const file = join(app.getPath("userData"), "DevToolsActivePort");
  for (let attempt = 0; attempt < 50; attempt++) {
    const port = Number(
      (await readFile(file, "utf8").catch(() => "")).split("\n", 1)[0]?.trim() || Number.NaN,
    );
    if (Number.isInteger(port) && port > 0) return `http://127.0.0.1:${port}`;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("DevToolsActivePort was not written.");
}

/** Link this Computer, then print the single READY line (never the token); exits non-zero when linking fails. */
export async function announceAgent(
  account: DesktopAccount,
  service: URL,
  signedIn: AgentAccount,
) {
  const linked = await account.linkAgent();
  if (linked.outcome !== "linked") {
    console.error(`ERROR Could not link this computer to the Account (${linked.outcome}).`);
    app.exit(1);
    return;
  }
  const cdp = await agentCdpEndpoint();
  console.log(agentReadyLine({ service, account: signedIn, cdp }));
}
