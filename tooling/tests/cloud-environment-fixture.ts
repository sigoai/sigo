import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect } from "@playwright/test";

import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { getBot, listBots, type BotApiTransport } from "../../contexts/bots/src/client.ts";
import type { RoutineApiTransport } from "../../contexts/routines/src/client.ts";
import type { startLocalService } from "./account-fixture.ts";
import { installScriptedCodingAgent } from "./fake-coding-agent.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";
import { localOwnerFetch, type LocalOwnerFetch } from "./local-environment.ts";

export interface BlackBoxDaemonHarness {
  readonly environmentId: string;
  readonly stateDir: string;
  readonly origin: string;
  readonly botTransport: BotApiTransport;
  readonly routineTransport: RoutineApiTransport;
  readonly owner: LocalOwnerFetch;
  postOwner(path: string, body?: unknown): Promise<{ status: number; json: unknown }>;
  close(): Promise<void>;
}

const FAILING_CODEX_SHIM = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
PROMPT=$(cat)
case "$PROMPT" in
  *"Nightly Billing Audit"*|*"Check billing anomalies."*)
    printf '%s\\n' '{"type":"item.completed","item":{"type":"agent_message","text":"Billing anomaly detected: invoice #9012"}}'
    printf '%s\\n' '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
    exit 0
    ;;
  *SECRET_PROMPT_CHECK_BILLING*)
    echo "error: upstream gateway disconnected" >&2
    exit 1
    ;;
esac
printf '%s\\n' '{"type":"item.completed","item":{"type":"agent_message","text":"Billing anomaly detected: invoice #9012"}}'
printf '%s\\n' '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
exit 0
`;

export async function createPatToken(
  service: Awaited<ReturnType<typeof startLocalService>>["service"],
  sessionToken: string,
): Promise<string> {
  const issued = await service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "Cloud integration black-box", expiresInDays: 30 }),
  });
  expect(issued.status).toBe(200);
  return createdPersonalAccessTokenSchema.parse(await issued.json()).token;
}

export async function startBlackBoxDaemonLinkedToRelay(options: {
  readonly root: string;
  readonly name: string;
  readonly relayOrigin: string;
  readonly patToken: string;
  readonly hotWindowSize?: number | undefined;
  readonly archivePageSize?: number | undefined;
  readonly failingCodex?: boolean | undefined;
  readonly extraEnv?: NodeJS.ProcessEnv | undefined;
}): Promise<BlackBoxDaemonHarness> {
  const home = join(options.root, options.name.replaceAll(/\s+/g, "-"));
  const stateDir = join(home, "state");
  mkdirSync(home, { recursive: true, mode: 0o700 });

  if (options.failingCodex) {
    const fakeBin = join(home, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(join(fakeBin, "codex"), FAILING_CODEX_SHIM, { mode: 0o755 });
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(home, profile), `export PATH="${fakeBin}:$PATH"\n`);
    }
  } else {
    installScriptedCodingAgent(home);
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    SIGO_STATE_DIR: stateDir,
    SIGO_SERVICE_ORIGIN: options.relayOrigin,
    HC_SOCKET: join(home, "missing-core.sock"),
    SIGO_CORE_SOCKETS: "[]",
    SIGO_PORT: "0",
    SIGO_BOT_SNAPSHOT_DEBOUNCE_MS: "10000",
    ...(options.hotWindowSize !== undefined && {
      SIGO_BOT_SNAPSHOT_HOT_WINDOW: String(options.hotWindowSize),
    }),
    ...(options.archivePageSize !== undefined && {
      SIGO_BOT_SNAPSHOT_ARCHIVE_PAGE_SIZE: String(options.archivePageSize),
    }),
    ...options.extraEnv,
  };
  delete env.SIGO_RELAY_ORIGIN;

  const link = runSigoCapture({ ...env, SIGO_TOKEN: options.patToken }, [
    "computer",
    "link",
    "--json",
  ]);
  expect(link.code, link.output).toBe(0);

  const daemon = runHostDaemon(env, 20_000);
  let origin: string;
  try {
    origin = await daemon.origin;
  } catch (error) {
    await daemon.stop();
    throw error;
  }

  const owner = await localOwnerFetch(stateDir, origin);
  async function postOwner(path: string, body: unknown = {}) {
    const res = await owner(path, body);
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as unknown) : undefined };
  }

  const botTransport: BotApiTransport = {
    async postJson(path, body, signal) {
      const res = await owner(path, body, signal);
      if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}: ${await res.text()}`);
      return res.json();
    },
    async openStream(path, body, signal) {
      return owner(path, body, signal);
    },
  };

  const routineTransport: RoutineApiTransport = {
    async postJson(path, body, signal) {
      const res = await owner(path, body, signal);
      if (!res.ok) throw new Error(`HTTP ${res.status} on ${path}: ${await res.text()}`);
      return res.json();
    },
  };

  const detectRes = await postOwner("/api/models/cli/detect", {});
  expect(detectRes.status).toBe(200);

  const listed = await listBots(botTransport);
  return {
    environmentId: listed.environmentId,
    stateDir,
    origin,
    botTransport,
    routineTransport,
    owner,
    postOwner,
    async close() {
      await daemon.stop();
    },
  };
}

export async function waitForBotIdle(transport: BotApiTransport, botId: string): Promise<void> {
  await expect
    .poll(async () => (await getBot(transport, botId)).activeTurn, { timeout: 20_000 })
    .toBeNull();
}
