// Browserless Relay/account protocol fixture for ADR-0093 idle/recovery mobile scenarios
// (SIGO-1144, SIGO-1138). It links an isolated Host daemon to a disposable local Service + Relay
// and holds a real trusted-device encrypted Relay channel open as a mobile-style client. It does
// not launch the native Mobile app binary; callers must record that limitation in evidence.
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";

import { z } from "zod";

import { fakeGitHub } from "../../../../apps/server/test/fake-github.ts";
import { startService, type TestService } from "../../../../apps/server/test/service.ts";
import { signInOnWeb } from "../../../../apps/server/test/web-sign-in.ts";
import {
  createDevice,
  environmentRequest,
  proveGrant,
  type EnvironmentTarget,
  type TestEnvironmentChannel,
} from "../../../tests/environment-client.ts";
import { relayPort } from "../../../tests/relay-port.ts";

const environmentListSchema = z.object({
  environments: z.array(
    z.object({
      id: z.string().min(1),
      publicKey: z.string().min(1),
      online: z.boolean(),
    }),
  ),
});
const grantSchema = z.object({ grant: z.string().min(1) });
const accountTokenSchema = z.object({ token: z.string().min(1) });

export interface IdleAccountService {
  readonly service: TestService;
  readonly github: ReturnType<typeof fakeGitHub>;
  dispose(): Promise<void>;
}

export interface IdleLinkedAccount {
  readonly bearer: string;
  readonly environmentId: string;
  readonly publicKey: string;
}

export interface IdleMobileRelayClient {
  readonly clientKind: "relay-account-protocol-fixture";
  readonly limitation: string;
  readonly session: TestEnvironmentChannel;
  ping(): Promise<boolean>;
  close(): void;
}

/** Starts a disposable local API + Relay Service backed by fake GitHub OAuth. */
export async function startIdleAccountService(): Promise<IdleAccountService> {
  const port = await relayPort();
  const relayListenPort = await relayPort();
  const address = new URL(`http://127.0.0.1:${port}`);
  const github = fakeGitHub();
  const service = await startService({
    origin: address.origin,
    port,
    relayPort: relayListenPort,
    webOrigin: "http://127.0.0.1:1",
    outbound: (request) => github.outbound(request),
  });
  return {
    service,
    github,
    async dispose() {
      await service.dispose();
    },
  };
}

async function readEnvironments(service: TestService, bearer: string) {
  const response = await service.fetch("/v1/account/environments", {
    headers: { Authorization: `Bearer ${bearer}` },
  });
  if (response.status !== 200) {
    throw new Error(`Listing account environments failed with status ${response.status}.`);
  }
  return environmentListSchema.parse(await response.json()).environments;
}

/** Links the isolated state directory to the disposable Account via device-code login. */
export async function linkIdleAccountEnvironment(params: {
  readonly account: IdleAccountService;
  readonly sigoBin: string;
  readonly root: string;
  readonly stateDir: string;
  readonly coreSocket: string;
}): Promise<IdleLinkedAccount> {
  const { account, sigoBin, root, stateDir, coreSocket } = params;
  const bearer = await signInOnWeb(account.service, account.github);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
    SIGO_STATE_DIR: stateDir,
    HC_SOCKET: coreSocket,
    SIGO_SERVICE_ORIGIN: account.service.origin.origin,
    SIGO_PORT: "0",
  };
  delete env.SIGO_RELAY_ORIGIN;
  const child = spawn(sigoBin, ["computer", "link", "--device-code"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let settled = false;
  const verification = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Timed out waiting for device-code login:\n${output}`));
      }
    }, 20_000);
    const read = (chunk: string) => {
      output += chunk;
      const match = /^(https?:\/\/\S+user_code=\S+)$/m.exec(output);
      if (match?.[1] && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(new URL(match[1]).searchParams.get("user_code") ?? "");
      }
    };
    child.stdout?.setEncoding("utf8").on("data", read);
    child.stderr?.setEncoding("utf8").on("data", read);
    child.once("error", (error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(error);
      }
    });
  });
  const exit = once(child, "exit").then(([code]) => code);
  const userCode = await verification;
  if (!userCode) {
    child.kill("SIGTERM");
    throw new Error(`Device-code login did not print a user_code:\n${output}`);
  }
  const authorization = { Authorization: `Bearer ${bearer}` };
  const check = await account.service.fetch(`/api/auth/device?user_code=${userCode}`, {
    headers: authorization,
  });
  if (!check.ok) {
    child.kill("SIGTERM");
    throw new Error(`Device code check failed with status ${check.status}.`);
  }
  const approved = await account.service.fetch("/api/auth/device/approve", {
    method: "POST",
    headers: { ...authorization, "Content-Type": "application/json" },
    body: JSON.stringify({ userCode }),
  });
  if (!approved.ok) {
    child.kill("SIGTERM");
    throw new Error(`Device code approval failed with status ${approved.status}.`);
  }
  const code = await exit;
  if (code !== 0) {
    throw new Error(`sigo computer link failed (${String(code)}):\n${output}`);
  }
  // The mobile-style device connects without a person to approve it.
  await promisify(execFile)(sigoBin, ["device", "approval", "off", "--yes"], { env });
  const environments = await readEnvironments(account.service, bearer);
  const environment = environments[0];
  if (!environment) {
    throw new Error("Linked account has no registered computer environment.");
  }
  return { bearer, environmentId: environment.id, publicKey: environment.publicKey };
}

async function waitUntilEnvironmentOnline(
  service: TestService,
  bearer: string,
  environmentId: string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const online = (await readEnvironments(service, bearer)).find(
      (environment) => environment.id === environmentId,
    )?.online;
    if (online) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(`Environment ${environmentId} did not come online on Relay.`);
}

/** Opens a real trusted-device encrypted Relay channel as a mobile-style client fixture. */
export async function connectIdleMobileRelayClient(params: {
  readonly account: IdleAccountService;
  readonly linked: IdleLinkedAccount;
}): Promise<IdleMobileRelayClient> {
  const { account, linked } = params;
  await waitUntilEnvironmentOnline(account.service, linked.bearer, linked.environmentId, 20_000);
  const tokenResponse = await account.service.fetch("/api/auth/token", {
    headers: { Authorization: `Bearer ${linked.bearer}` },
  });
  if (tokenResponse.status !== 200) {
    throw new Error(`Reading account token failed with status ${tokenResponse.status}.`);
  }
  const accountToken = accountTokenSchema.parse(await tokenResponse.json()).token;
  const target: EnvironmentTarget = {
    relay: account.service.relayOrigin,
    webOrigin: account.service.webOrigin,
    environmentId: linked.environmentId,
    pin: linked.publicKey,
    accountToken,
    account: { service: account.service.origin, session: linked.bearer },
  };
  const device = await createDevice();
  const grantResponse = await account.service.fetch(
    `/v1/account/environments/${linked.environmentId}/grant`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${linked.bearer}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key: device.key }),
    },
  );
  if (grantResponse.status !== 200) {
    throw new Error(`Environment grant failed with status ${grantResponse.status}.`);
  }
  const { grant } = grantSchema.parse(await grantResponse.json());
  const proof = await proveGrant(target, device);
  const reply = await environmentRequest(target, "/api/grant", {
    ...proof,
    grant,
    device: { name: "Idle benchmark mobile-style fixture", kind: "phone" },
  });
  if (reply.status !== 200 || !reply.session) {
    throw new Error(`Trusted Relay channel grant failed with status ${reply.status}.`);
  }
  const session = reply.session;
  let closed = false;
  const ping = async () => {
    if (closed) return false;
    try {
      const response = await environmentRequest(target, "/api/approval", {}, session);
      return response.status === 200;
    } catch {
      return false;
    }
  };
  if (!(await ping())) {
    session.close();
    throw new Error("Trusted Relay mobile-style fixture channel is not serving.");
  }
  return {
    clientKind: "relay-account-protocol-fixture",
    limitation:
      "Connected via real local Relay/account protocol fixture (trusted-device encrypted Relay channel), not the native Mobile app binary or Mobile UI screen.",
    session,
    ping,
    close() {
      closed = true;
      session.close();
    },
  };
}
