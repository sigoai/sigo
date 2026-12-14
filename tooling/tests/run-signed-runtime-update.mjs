import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "linux" || !process.env.SIGO_TEST_HC)
  throw new Error(
    "Run this fixture on Linux with SIGO_TEST_HC set to the isolated core executable.",
  );

const cwd = fileURLToPath(new URL("../..", import.meta.url));
const versions = { older: "1.0.0", newer: "1.1.0" };
const root = await mkdtemp(join(tmpdir(), "sigo-signed-release-"));
const files = { older: join(root, "older"), newer: join(root, "newer") };
const keys = generateKeyPairSync("ed25519");
const pin = keys.publicKey.export({ format: "jwk" }).x;
const server = createServer();
let running;

async function run(args, env) {
  const process = spawn("pnpm", args, { cwd, env, stdio: "inherit" });
  running = process;
  try {
    const [code, signal] = await once(process, "exit");
    if (code !== 0) throw new Error(`pnpm ${args.join(" ")} failed (${code ?? signal}).`);
  } finally {
    running = undefined;
  }
}

const stop = () => running?.kill();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string" || !pin)
    throw new Error("Could not start release fixture.");
  const origin = `http://127.0.0.1:${address.port}`;
  await run(["build:test", "--filter=@sigo/cli..."], process.env);
  for (const name of ["older", "newer"]) {
    await run(["--filter", "@sigo/cli", "build:binary", files[name]], {
      ...process.env,
      SIGO_RUNTIME_RELEASE_VERSION: versions[name],
      SIGO_RUNTIME_PUBLIC_KEY: pin,
      SIGO_RUNTIME_UPDATE_ORIGIN: origin,
    });
  }

  const artifact = await readFile(files.newer);
  const payload = Buffer.from(
    JSON.stringify({
      version: versions.newer,
      artifacts: [
        {
          platform: process.platform,
          arch: process.arch,
          bytes: artifact.length,
          sha256: createHash("sha256").update(artifact).digest("hex"),
        },
      ],
    }),
  );
  const manifest = JSON.stringify({
    payload: payload.toString("base64url"),
    signature: sign(null, payload, keys.privateKey).toString("base64url"),
  });
  server.on("request", (request, response) => {
    if (request.url === "/cli/latest.json") response.end(manifest);
    else if (request.url === `/cli/releases/${versions.newer}/sigo-linux-${process.arch}`)
      response.end(artifact);
    else response.writeHead(404).end();
  });

  await run(
    [
      "exec",
      "playwright",
      "test",
      "--config",
      "tooling/tests/playwright.config.ts",
      "--project=web",
      "--workers=1",
      "--grep",
      "compiled full-restart upgrade resumes a live terminal|remote Computer admits signed update",
      "tooling/tests/terminal-data-channel.spec.ts",
      "tooling/tests/cli-remote-computer.spec.ts",
    ],
    {
      ...process.env,
      SIGO_TEST_CLI: files.older,
      SIGO_TEST_CLI_UPDATE: files.newer,
    },
  );
} finally {
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
  server.close();
  await rm(root, { recursive: true, force: true });
}
