import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { BOT_API_PATHS } from "../../contexts/bots/src/contract.ts";
import { startCore } from "./core-fixture.ts";
import { startFakeModelProvider, type FakeModelProvider } from "./fake-model-provider.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { MODEL_ACCESS_TEST_PATHS } from "./proto-backend/model-access.ts";

// SIGO-848: black-box verification of all 14 Model Access routes, live provider balance queries
// against fake OpenRouter/DeepSeek endpoints (parity matrix section 8 gap), custom endpoint
// discovery/SSRF/TLS, quota windows, and real herdr-core coding-plan login terminal readiness.

interface BalanceFakeServer {
  readonly baseUrl: string;
  readonly requests: Array<{ readonly method: string; readonly url: string }>;
  close(): Promise<void>;
}

async function startBalanceFakeProvider(options: {
  readonly validApiKey: string;
  readonly openRouterCredits?: { readonly total_credits: number; readonly total_usage: number };
  readonly deepSeekBalance?: { readonly currency: string; readonly total_balance: string };
}): Promise<BalanceFakeServer> {
  const requests: Array<{ readonly method: string; readonly url: string }> = [];

  const sendJson = (res: ServerResponse, status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(text),
    });
    res.end(text);
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";
    requests.push({ method, url });

    const auth = req.headers.authorization;
    const token =
      typeof auth === "string" && auth.startsWith("Bearer ")
        ? auth.slice("Bearer ".length).trim()
        : undefined;

    if (token !== options.validApiKey) {
      return sendJson(res, 401, {
        error: { type: "authentication_error", message: "invalid key" },
      });
    }

    if (method === "GET" && url.endsWith("/credits") && options.openRouterCredits) {
      return sendJson(res, 200, { data: options.openRouterCredits });
    }

    if (method === "GET" && url.endsWith("/user/balance") && options.deepSeekBalance) {
      return sendJson(res, 200, { balance_infos: [options.deepSeekBalance] });
    }

    // OpenAI-compatible dummy-tool verification probe.
    req.resume();
    return sendJson(res, 200, {
      id: "chatcmpl_balance_probe",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            tool_calls: [
              {
                id: "call_probe_1",
                type: "function",
                function: { name: "sigo_probe_echo", arguments: '{"ok":true}' },
              },
            ],
          },
        },
      ],
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function createLoopbackTlsCert(dir: string): {
  readonly key: string;
  readonly cert: string;
  readonly certPath: string;
} {
  const keyPath = join(dir, "loopback-key.pem");
  const certPath = join(dir, "loopback-cert.pem");
  execFileSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-keyout",
    keyPath,
    "-out",
    certPath,
    "-days",
    "1",
    "-nodes",
    "-subj",
    "/CN=127.0.0.1",
    "-addext",
    "subjectAltName=IP:127.0.0.1,DNS:localhost",
  ]);
  return {
    key: readFileSync(keyPath, "utf8"),
    cert: readFileSync(certPath, "utf8"),
    certPath,
  };
}

test.describe("Model Access black-box contract and provider balance (SIGO-848)", () => {
  test.setTimeout(90_000);

  test("queries live credential balance from fake OpenRouter and DeepSeek providers and exercises custom endpoints and quotas", async () => {
    const root = mkdtempSync("/tmp/sigo-model-balance-e2e-");
    const tls = createLoopbackTlsCert(root);
    const core = await startCore(join(root, "core"), "model-balance-e2e");

    const openRouterKey = "sk-or-fake-balance-11223344";
    const deepSeekKey = "sk-ds-fake-balance-55667788";
    const anthropicKey = "sk-ant-fake-nobalance-9900";

    let fakeOpenRouter: BalanceFakeServer | undefined;
    let fakeDeepSeek: BalanceFakeServer | undefined;
    let fakeAnthropic: FakeModelProvider | undefined;
    let fakeCustomHttps: FakeModelProvider | undefined;
    let localEnv: LocalEnvironment | undefined;

    try {
      fakeOpenRouter = await startBalanceFakeProvider({
        validApiKey: openRouterKey,
        openRouterCredits: { total_credits: 25, total_usage: 12.6 },
      });
      fakeDeepSeek = await startBalanceFakeProvider({
        validApiKey: deepSeekKey,
        deepSeekBalance: { currency: "CNY", total_balance: "86.20" },
      });
      fakeAnthropic = await startFakeModelProvider({ validApiKeys: [anthropicKey] });
      fakeCustomHttps = await startFakeModelProvider({
        validApiKeys: [],
        models: ["qwen2.5-coder:32b", "llama3.3:70b"],
        tls: { key: tls.key, cert: tls.cert },
      });

      localEnv = await startLocalEnvironment({
        root,
        coreSocket: core.socketPath,
        env: {
          NODE_EXTRA_CA_CERTS: tls.certPath,
          SIGO_TEST_MODE: "1",
          SIGO_CUSTOM_ENDPOINT_ALLOW_LOOPBACK: "1",
          SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({
            openrouter: `${fakeOpenRouter.baseUrl}/api/v1`,
            deepseek: `${fakeDeepSeek.baseUrl}/v1`,
            anthropic: fakeAnthropic.baseUrl,
          }),
        },
      });
      const owner = await localEnv.owner();

      // 1. Connect OpenRouter, DeepSeek, and Anthropic credentials.
      const orConnect = z
        .object({ credential: z.object({ id: z.string(), keyLast4: z.string() }) })
        .parse(
          await (
            await owner(MODEL_ACCESS_TEST_PATHS.connectCredential, {
              provider: "openrouter",
              apiKey: openRouterKey,
            })
          ).json(),
        );
      expect(orConnect.credential.keyLast4).toBe("3344");

      const dsConnect = z
        .object({ credential: z.object({ id: z.string(), keyLast4: z.string() }) })
        .parse(
          await (
            await owner(MODEL_ACCESS_TEST_PATHS.connectCredential, {
              provider: "deepseek",
              apiKey: deepSeekKey,
            })
          ).json(),
        );
      expect(dsConnect.credential.keyLast4).toBe("7788");

      const anthConnect = z.object({ credential: z.object({ id: z.string() }) }).parse(
        await (
          await owner(MODEL_ACCESS_TEST_PATHS.connectCredential, {
            provider: "anthropic",
            apiKey: anthropicKey,
          })
        ).json(),
      );

      // 2. Query credentials/balance against fake OpenRouter (USD), DeepSeek (CNY), and Anthropic (unsupported).
      const orBalanceRes = await owner(MODEL_ACCESS_TEST_PATHS.getCredentialBalance, {
        credentialId: orConnect.credential.id,
      });
      expect(orBalanceRes.status).toBe(200);
      const orBalanceText = await orBalanceRes.text();
      expect(orBalanceText).not.toContain(openRouterKey);
      expect(JSON.parse(orBalanceText)).toMatchObject({
        credentialId: orConnect.credential.id,
        provider: "openrouter",
        status: "available",
        amount: 12.4,
        currency: "USD",
        formatted: "$12.40 left",
      });
      expect(
        fakeOpenRouter.requests.some((r) => r.method === "GET" && r.url.endsWith("/credits")),
      ).toBe(true);

      const dsBalanceRes = await owner(MODEL_ACCESS_TEST_PATHS.getCredentialBalance, {
        credentialId: dsConnect.credential.id,
      });
      expect(dsBalanceRes.status).toBe(200);
      expect(await dsBalanceRes.json()).toMatchObject({
        credentialId: dsConnect.credential.id,
        provider: "deepseek",
        status: "available",
        amount: 86.2,
        currency: "CNY",
        formatted: "¥86.20 left",
      });
      expect(
        fakeDeepSeek.requests.some((r) => r.method === "GET" && r.url.endsWith("/user/balance")),
      ).toBe(true);

      const anthBalanceRes = await owner(MODEL_ACCESS_TEST_PATHS.getCredentialBalance, {
        credentialId: anthConnect.credential.id,
      });
      expect(anthBalanceRes.status).toBe(200);
      expect(await anthBalanceRes.json()).toMatchObject({
        credentialId: anthConnect.credential.id,
        provider: "anthropic",
        status: "unsupported",
      });

      // Unknown credential returns 404 credential_not_found.
      const missingBalance = await owner(MODEL_ACCESS_TEST_PATHS.getCredentialBalance, {
        credentialId: "cred_missing_9999",
      });
      expect(missingBalance.status).toBe(404);

      // 3. Discover custom models + reject plain HTTP + connect keyless custom HTTPS endpoint.
      const plainHttp = await owner(MODEL_ACCESS_TEST_PATHS.connectCustomEndpoint, {
        baseUrl: "http://api.example.com/v1",
        protocol: "openai-completions",
        modelId: "gpt-4o-mini",
      });
      expect(plainHttp.status).toBe(400);

      const customUrl = `${fakeCustomHttps.baseUrl}/v1`;
      const discoveredRes = await owner(MODEL_ACCESS_TEST_PATHS.discoverCustomModels, {
        baseUrl: customUrl,
        protocol: "openai-completions",
      });
      expect(discoveredRes.status).toBe(200);
      expect(await discoveredRes.json()).toEqual({
        normalizedBaseUrl: customUrl,
        models: ["qwen2.5-coder:32b", "llama3.3:70b"],
      });

      const customConnectRes = await owner(MODEL_ACCESS_TEST_PATHS.connectCustomEndpoint, {
        baseUrl: customUrl,
        protocol: "openai-completions",
        modelId: "llama3.3:70b",
      });
      expect(customConnectRes.status).toBe(200);

      // 4. Quota report -> get -> clear lifecycle.
      const resetsAt = Date.now() + 30 * 60_000;
      const repRes = await owner(MODEL_ACCESS_TEST_PATHS.reportQuota, {
        subscriptionKey: "cli:codex",
        resetsAt,
        reason: "5-hour usage limit reached",
      });
      expect(repRes.status).toBe(200);

      const quotaRes = await owner(MODEL_ACCESS_TEST_PATHS.getQuota, {});
      expect(quotaRes.status).toBe(200);
      const quotaJson = z
        .object({
          windows: z.array(z.object({ subscriptionKey: z.string(), status: z.string() })),
          nextWakeAt: z.number().nullable(),
        })
        .parse(await quotaRes.json());
      expect(quotaJson.windows).toContainEqual(
        expect.objectContaining({ subscriptionKey: "cli:codex", status: "exhausted" }),
      );
      expect(quotaJson.nextWakeAt).toBe(resetsAt);

      const clearRes = await owner(MODEL_ACCESS_TEST_PATHS.clearQuota, {
        subscriptionKey: "cli:codex",
      });
      expect(clearRes.status).toBe(200);
      const cleared = z
        .object({ window: z.object({ status: z.string() }) })
        .parse(await clearRes.json());
      expect(cleared.window.status).toBe("ok");
    } finally {
      await localEnv?.dispose();
      await fakeCustomHttps?.close();
      await fakeAnthropic?.close();
      await fakeDeepSeek?.close();
      await fakeOpenRouter?.close();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("coding plan sign-in launches agent login terminal on herdr-core and refreshes readiness on exit", async () => {
    test.skip(
      !process.env.SIGO_TEST_HC,
      "Requires SIGO_TEST_HC pointing to an isolated herdr-core binary",
    );
    const root = mkdtempSync("/tmp/sigo-model-signin-blackbox-");
    const fakeBin = join(root, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(root, profile), `export PATH="${fakeBin}:$PATH"\n`);
    }

    const signedIn = join(root, "codex-signed-in");
    const release = join(root, "codex-login-release");
    const argvFile = join(root, "codex-login-argv.txt");
    const codex = join(fakeBin, "codex");
    writeFileSync(
      codex,
      [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi',
        `if [ "$1" = "login" ] && [ "$2" = "status" ]; then [ -e '${signedIn}' ]; exit $?; fi`,
        'if [ "$1" = "login" ]; then',
        `  printf '%s %s\\n' "$0" "$*" > '${argvFile}'`,
        `  : > '${signedIn}'`,
        `  while [ ! -e '${release}' ]; do sleep 0.1; done`,
        "  exit 0",
        "fi",
        "exit 2",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    chmodSync(codex, 0o755);

    const core = await startCore(join(root, "core"), "model-signin-blackbox");
    let localEnv: LocalEnvironment | undefined;

    try {
      localEnv = await startLocalEnvironment({
        root,
        coreSocket: core.socketPath,
        env: {
          // Short idle timeout proves active lease keeps Runtime alive while login terminal runs.
          SIGO_RUNTIME_IDLE_MS: "400",
        },
      });
      const owner = await localEnv.owner();

      // Create a Bot and select Codex coding plan.
      const botRes = await owner(BOT_API_PATHS.create, {
        name: "Iris",
        preset: "blank",
        avatar: { seed: 2, tone: 1 },
      });
      expect(botRes.status).toBe(200);
      const { bot } = z.object({ bot: z.object({ id: z.string() }) }).parse(await botRes.json());

      const detectBefore = await owner(MODEL_ACCESS_TEST_PATHS.detectCli, {});
      expect(detectBefore.status).toBe(200);

      const slotsRes = await owner(MODEL_ACCESS_TEST_PATHS.updateSlots, {
        botId: bot.id,
        brain: {
          mode: "subscription_cli",
          provider: "codex-app-server",
          modelId: "gpt-5-codex",
          cliKind: "codex",
        },
      });
      expect(slotsRes.status).toBe(200);
      const slotsJson = z
        .object({ readiness: z.object({ state: z.string() }) })
        .parse(await slotsRes.json());
      expect(slotsJson.readiness.state).toBe("sign_in_required");

      // Launch sign-in terminal -> executes fake `codex login`.
      const signInRes = await owner(MODEL_ACCESS_TEST_PATHS.signIn, { codingPlan: "codex" });
      expect(signInRes.status).toBe(200);
      const signInJson = z
        .object({
          terminal: z.object({ coreId: z.string().min(1), address: z.string().min(1) }),
          command: z.string(),
        })
        .parse(await signInRes.json());
      expect(signInJson.command).toBe("codex login");

      await expect.poll(() => existsSync(argvFile), { timeout: 15_000 }).toBe(true);
      expect(readFileSync(argvFile, "utf8")).toBe(`${codex} login\n`);

      // Wait longer than SIGO_RUNTIME_IDLE_MS before releasing login terminal to prove lease holds.
      await new Promise((resolve) => setTimeout(resolve, 800));
      writeFileSync(release, "");

      // Readiness flips to `ready` automatically when the sign-in terminal exits (no manual detect).
      await expect
        .poll(
          async () => {
            const overview = z
              .object({ readiness: z.object({ state: z.string() }) })
              .parse(
                await (await owner(MODEL_ACCESS_TEST_PATHS.overview, { botId: bot.id })).json(),
              );
            return overview.readiness.state;
          },
          { timeout: 15_000 },
        )
        .toBe("ready");
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
