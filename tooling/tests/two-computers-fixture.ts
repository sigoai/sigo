import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp } from "./core-fixture.ts";
import {
  blockedAgent,
  isolatedCore,
  makeRepository,
  probeScript,
  space,
  writeSpaces,
} from "./cross-computer-fixture.ts";
import { ComputersAutomationClient } from "./desktop-native-computers-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo, runDevices, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

/** The compiled `sigo`, or `undefined` when it is not built. */
export function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

function probeArgv(base: string, index: number): string[] {
  return [
    "/bin/sh",
    "-c",
    "printf '\\033]7501;state=blocked:kind=question\\033\\\\'; exec python3 -u \"$@\"",
    "probe",
    probeScript,
    join(base, index % 2 === 0 ? "scene.sock" : "scene-side.sock"),
    "scene",
    String(index),
  ];
}

export interface TwoComputersEnv {
  root: string;
  localRoot: string;
  remoteRoot: string;
  local: ReturnType<typeof isolatedCore>;
  remote: ReturnType<typeof isolatedCore>;
  remoteRepo: string;
  remoteEnv: NodeJS.ProcessEnv;
  remoteEnvId: string;
  alphaAgent: string;
  betaAgent: string;
  site: AccountSite;
  github: ReturnType<typeof fakeGitHub>;
  remoteDaemon: ReturnType<typeof runHostDaemon>;
  stopRemoteDaemon(): Promise<void>;
  /** Starts the Host daemon of vps-tokyo again, or `executable` in its place. */
  restartRemoteDaemon(executable?: string, env?: Record<string, string>): Promise<void>;
  launchDesktop(
    extraEnv?: Record<string, string>,
  ): Promise<{ desktop: NativeDesktopSession; computers: ComputersAutomationClient }>;
  /** Nothing answers for the Service any more, as without a network. */
  stopService(): Promise<void>;
  cleanup(): Promise<void>;
}

/** This computer and a linked remote one, vps-tokyo, each with a core of its own and one Space. */
export async function setupTwoComputers(options: {
  approval?: boolean;
  probes?: boolean;
}): Promise<TwoComputersEnv> {
  const sigoBin = resolveSigoBin();
  if (!sigoBin) throw new Error("Missing compiled sigo binary.");

  const root = realpathSync(mkdtempSync("/tmp/sigo-n1055-"));
  chmodSync(root, 0o700);
  const localRoot = join(root, "local");
  mkdirSync(join(localRoot, "herdr-core"), { recursive: true, mode: 0o700 });
  const local = isolatedCore(
    join(localRoot, "core"),
    join(localRoot, "herdr-core", "default.sock"),
  );
  local.start();
  const alphaAgent = local.run(
    "alpha-agent",
    localRoot,
    ...(options.probes ? probeArgv(localRoot, 0) : blockedAgent()),
  );
  await writeSpaces(local.socket, [space("sp-alpha", "alpha", alphaAgent)]);

  const remoteRoot = join(root, "remote");
  const remote = isolatedCore(join(remoteRoot, "core"), join(remoteRoot, "core", "core.sock"));
  const remoteRepo = makeRepository(remote, join(remoteRoot, "core"), "beta");
  remote.start();
  const betaAgent = remote.run(
    "beta-agent",
    remoteRepo,
    ...(options.probes ? probeArgv(remoteRoot, 4) : blockedAgent()),
  );
  await writeSpaces(remote.socket, [space("sp-beta", "beta", betaAgent)]);

  const github = fakeGitHub();
  const site = await startAccountSite({ github });
  const webBearer = await signInOnWeb(site.service, github);
  const patRes = await site.service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: { Authorization: `Bearer ${webBearer}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "remote-computer", expiresInDays: 7 }),
  });
  expect(patRes.status).toBe(200);
  const pat = createdPersonalAccessTokenSchema.parse(await patRes.json());

  const remoteEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: remoteRoot,
    XDG_RUNTIME_DIR: remoteRoot,
    XDG_CONFIG_HOME: remoteRoot,
    XDG_STATE_HOME: remoteRoot,
    XDG_DATA_HOME: remoteRoot,
    XDG_CACHE_HOME: remoteRoot,
    SIGO_STATE_DIR: join(remoteRoot, "state"),
    SIGO_SERVICE_ORIGIN: site.service.origin.origin,
    HC_SOCKET: remote.socket,
    SIGO_CORE_SOCKETS: "[]",
    SIGO_PORT: "0",
  };
  delete remoteEnv.SIGO_RELAY_ORIGIN;

  const linked = runSigoCapture(
    remoteEnv,
    ["computer", "link", "--token", "--json"],
    `${pat.token}\n`,
  );
  expect(linked.code, linked.output).toBe(0);

  // Distinguish remote computer from local computer on the same macOS host.
  const db = await site.service.d1();
  await db.prepare("UPDATE environment_links SET name = 'vps-tokyo'").run();
  const row = await db
    .prepare("SELECT environment_id FROM environment_links WHERE name = 'vps-tokyo' LIMIT 1")
    .first<{ environment_id: string }>();
  if (!row?.environment_id) throw new Error("Missing linked remote environment_id in D1.");
  const remoteEnvId = row.environment_id;

  if (options.approval) {
    expect(runDevices(remoteEnv, "approval", "on").code).toBe(0);
  }

  let remoteDaemon = runHostDaemon(remoteEnv);
  await remoteDaemon.origin;

  let activeDesktop: NativeDesktopSession | undefined;
  let serviceStopped: Promise<void> | undefined;
  const stopService = () => (serviceStopped ??= site.dispose());

  return {
    root,
    localRoot,
    remoteRoot,
    local,
    remote,
    remoteRepo,
    remoteEnv,
    remoteEnvId,
    alphaAgent,
    betaAgent,
    site,
    github,
    get remoteDaemon() {
      return remoteDaemon;
    },
    async stopRemoteDaemon() {
      await remoteDaemon.stop();
    },
    async restartRemoteDaemon(executable, env) {
      remoteDaemon = runHostDaemon({ ...remoteEnv, ...env }, undefined, false, executable);
      await remoteDaemon.origin;
    },
    async launchDesktop(extraEnv?: Record<string, string>) {
      if (activeDesktop) await activeDesktop.close();
      activeDesktop = await launchNativeDesktop(localRoot, {
        serviceOrigin: site.service.origin.origin,
        coreSocket: local.socket,
        env: {
          SIGO_HOST_DAEMON_BIN: sigoBin,
          SIGO_COMPUTER_NAME: "Studio MacBook",
          ...extraEnv,
        },
      });
      return {
        desktop: activeDesktop,
        computers: new ComputersAutomationClient(activeDesktop.client),
      };
    },
    stopService,
    async cleanup() {
      await cleanUp(
        () => activeDesktop?.close(),
        () => remoteDaemon.stop(),
        stopService,
        () => local.stop(),
        () => remote.stop(),
      );
      rmSync(root, { recursive: true, force: true });
    },
  };
}
