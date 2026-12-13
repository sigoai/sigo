// SIGO-156 Relay benchmark. Run from the repo root; requires Node.js per .nvmrc, hc, Python 3, and pnpm build.
//
// Direct loopback and local Worker (same machine):
//   node tooling/bench/relay-latency.ts local \
//     --site 'City / Local' --output .scratch/relay-local.json
//
// Deployed Worker: confirm the CLI short code on the Host daemon machine with a dedicated test account and save the output target descriptor.
//   node tooling/bench/relay-latency.ts deployed-host \
//     --service https://relay.example.com --site 'City / Host daemon Network' \
//     --deployment 'Cloudflare deployment version' --output .scratch/relay-target.json
// Keep the host process running and copy the descriptor file to the vantage point. Set
// SIGO_BENCH_ACCOUNT_BEARER from the same test account's Web Bearer session (see report), then run from the vantage point:
//   node tooling/bench/relay-latency.ts deployed-client \
//     --target .scratch/relay-target.json --site 'City / ISP' --output .scratch/relay-remote.json
// Use a fresh probe per vantage point. Keep the same host machine and Worker version to compare vantage points; Ctrl+C when done.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { arch, platform, release } from "node:os";
import { dirname } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";

import { z } from "zod";

import { AccountApi } from "#test-fixtures/accounts-client";
import { SERVICE_METADATA_PATH, serviceMetadataSchema } from "#test-fixtures/accounts-contract";

import { runHostDaemon, runLogin } from "../tests/host-daemon-fixture.ts";
import {
  findProbe,
  loopbackClient,
  newDevice,
  probeNameSchema,
  relayClient,
} from "./relay-connection.ts";
import { revision, startCore, startLocalRelay } from "./relay-host.ts";
import { measureRelay } from "./relay-measure.ts";

const args = parseArgs({
  allowPositionals: true,
  options: {
    site: { type: "string" },
    output: { type: "string" },
    target: { type: "string" },
    service: { type: "string" },
    deployment: { type: "string" },
  },
});
const label = z.string().trim().min(1).max(160);
const origin = z.url().refine((value) => new URL(value).origin === value);
const httpsOrigin = origin.refine((value) => value.startsWith("https://"));
const targetSchema = z.object({
  service: httpsOrigin,
  probe: probeNameSchema,
  environmentId: z.uuid(),
  site: label,
  deployment: label,
  host: z.object({
    core: z.string(),
    revision: z.string(),
    workingTreeDirty: z.boolean(),
    coreSocket: z.string(),
    runtime: z.string(),
    os: z.string(),
  }),
});

async function writeJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}

function machine() {
  return {
    ...revision(),
    runtime: process.version,
    os: `${platform()} ${release()} ${arch()}`,
  };
}

async function relayTarget(
  account: AccountApi,
  environmentId: string | undefined,
  signal: AbortSignal,
) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  while (true) {
    const { environments } = await account.readEnvironments(deadline);
    const matches = environments.filter(
      ({ id }) => environmentId === undefined || id === environmentId,
    );
    if (matches.length !== 1 || !matches[0]) throw new Error("测试账号中找不到唯一的目标环境。");
    const [target] = matches;
    if (target.online) return { environmentId: target.id, pin: target.publicKey };
    await setTimeout(300, undefined, { signal: deadline });
  }
}

async function captureMeasurement(
  open: Parameters<typeof measureRelay>[0],
  probe: string,
  signal: AbortSignal,
) {
  try {
    const result = await measureRelay(open, probe, signal);
    const failure = result.burst.failure ?? result.loaded?.failure ?? result.loaded?.echoFailure;
    return { result, ...(failure && { failure }) };
  } catch (error) {
    signal.throwIfAborted();
    return { result: null, failure: error instanceof Error ? error.message : "测量中断。" };
  }
}

async function local(site: string, output: string, signal: AbortSignal) {
  const core = startCore();
  try {
    const directProbe = await core.probe(signal);
    const relayProbe = await core.probe(signal);
    const relay = startLocalRelay(core.env, signal);
    try {
      const { service, webOrigin, origin, bearer } = await relay.ready();
      const account = new AccountApi(new URL(service), { bearer: () => bearer, redirect: "error" });
      const target = await relayTarget(account, undefined, signal);
      const relayOrigin = await account.readRelay(signal);
      console.error("测量本机直连…");
      const direct = await captureMeasurement(
        (current) => loopbackClient(origin, core.stateDirectory, current),
        directProbe,
        signal,
      );
      console.error("测量本地 Worker…");
      const open = relayClient(account, { ...target, relay: relayOrigin, webOrigin });
      const device = await newDevice();
      const localRelay = await captureMeasurement(
        (current, first) => open(device, current, first),
        relayProbe,
        signal,
      );
      await writeJson(output, {
        measuredAt: new Date().toISOString(),
        site,
        machine: machine(),
        core: core.version,
        coreSocket: core.socket,
        service,
        webOrigin,
        direct: direct.result,
        localRelay: localRelay.result,
        ...(direct.failure && { directFailure: direct.failure }),
        ...(localRelay.failure && { localRelayFailure: localRelay.failure }),
      });
      if (direct.failure || localRelay.failure) process.exitCode = 1;
    } finally {
      await relay.stop();
    }
  } finally {
    core.stop();
  }
}

async function deployedHost(site: string, output: string, signal: AbortSignal) {
  const service = httpsOrigin.parse(args.values.service);
  const deployment = label.parse(args.values.deployment);
  const core = startCore();
  try {
    const probe = await core.probe(signal);
    const env = { ...core.env, SIGO_SERVICE_ORIGIN: service };
    signal.throwIfAborted();
    const login = runLogin(env);
    const stopLogin = () => login.stop();
    signal.addEventListener("abort", stopLogin, { once: true });
    try {
      console.error(`请用专用测试账号打开并确认短码：${await login.verification}`);
      if ((await login.exit).code !== 0)
        throw new Error("The isolated Host daemon could not sign in.");
    } finally {
      signal.removeEventListener("abort", stopLogin);
      login.stop();
    }
    signal.throwIfAborted();
    const hostDaemon = runHostDaemon(env);
    const stopHostDaemon = () => void hostDaemon.stop();
    signal.addEventListener("abort", stopHostDaemon, { once: true });
    try {
      const endpoint = await hostDaemon.origin;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      const client = await loopbackClient(endpoint, core.stateDirectory, deadline);
      const { environmentId } = await findProbe(client, probe, deadline);
      await writeJson(output, {
        service,
        site,
        probe,
        environmentId,
        deployment,
        host: { ...machine(), core: core.version, coreSocket: core.socket },
      });
      console.error(`已写入 ${output}。保持本进程运行，完成观测后按 Ctrl+C。`);
      await setTimeout(2 ** 31 - 1, undefined, { signal });
    } finally {
      signal.removeEventListener("abort", stopHostDaemon);
      await hostDaemon.stop();
    }
  } finally {
    core.stop();
  }
}

async function deployedClient(site: string, output: string, signal: AbortSignal) {
  const file = args.values.target;
  if (!file) throw new Error("deployed-client 需要 --target <描述文件>。");
  const target = targetSchema.parse(JSON.parse(await readFile(file, "utf8")));
  const bearer = process.env.SIGO_BENCH_ACCOUNT_BEARER?.trim();
  if (!bearer) throw new Error("缺少 SIGO_BENCH_ACCOUNT_BEARER。");
  const service = new URL(target.service);
  const metadata = await fetch(new URL(SERVICE_METADATA_PATH, service), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    redirect: "error",
  });
  const cfRay = metadata.headers.get("cf-ray");
  if (!metadata.ok || !cfRay) throw new Error("配置的地址未返回 Cloudflare Sigo 服务元数据。");
  const { web, version, relay: relayOrigin } = serviceMetadataSchema.parse(await metadata.json());
  if (!web) throw new Error("Service metadata is missing a configured Web origin.");
  const account = new AccountApi(service, { bearer: () => bearer, redirect: "error" });
  const relay = await relayTarget(account, target.environmentId, signal);
  const open = relayClient(account, {
    ...relay,
    relay: new URL(relayOrigin),
    webOrigin: new URL(web).origin,
  });
  const device = await newDevice();
  const deployedRelay = await captureMeasurement(
    (current, first) => open(device, current, first),
    target.probe,
    signal,
  );
  await writeJson(output, {
    measuredAt: new Date().toISOString(),
    site,
    machine: machine(),
    target,
    metadata: { cfRay, version },
    deployedRelay: deployedRelay.result,
    ...(deployedRelay.failure && { failure: deployedRelay.failure }),
  });
  if (deployedRelay.failure) process.exitCode = 1;
}

const stop = new AbortController();
function abort() {
  stop.abort(new Error("基准已中止。"));
}
process.once("SIGINT", abort);
process.once("SIGTERM", abort);
try {
  const [mode] = z
    .tuple([z.enum(["local", "deployed-host", "deployed-client"])])
    .parse(args.positionals);
  const site = label.parse(args.values.site);
  const output = z.string().min(1).parse(args.values.output);
  if (mode === "local") await local(site, output, stop.signal);
  else if (mode === "deployed-host") await deployedHost(site, output, stop.signal);
  else await deployedClient(site, output, stop.signal);
  console.error(`原始数据已写入 ${output}。`);
} catch (error) {
  if (!stop.signal.aborted) console.error(error);
  process.exitCode = stop.signal.aborted ? 130 : 1;
} finally {
  process.off("SIGINT", abort);
  process.off("SIGTERM", abort);
}
