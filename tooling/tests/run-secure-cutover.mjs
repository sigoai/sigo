import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:https";
import { join, resolve } from "node:path";

import { verifyRuntimeManifest } from "../../apps/cli/src/runtime-manifest.ts";
import { verifyBundledRuntimeRelease } from "../../apps/cli/src/runtime-update.ts";

const [previous, candidate, previousManifest, candidateManifest, publicPin, tls, mode = "legacy"] =
  process.argv.slice(2);
if (
  !previous ||
  !candidate ||
  !previousManifest ||
  !candidateManifest ||
  !publicPin ||
  !tls ||
  (mode !== "legacy" && mode !== "v2") ||
  process.platform !== "linux" ||
  !process.env.SIGO_TEST_HC
)
  throw new Error(
    "Run inside the isolated Linux guest with SIGO_TEST_HC and PREVIOUS CANDIDATE PREVIOUS_MANIFEST CANDIDATE_MANIFEST PUBLIC_PIN TLS_DIRECTORY [legacy|v2].",
  );

const addresses = await lookup("updates.sigo.sh", { all: true });
if (!addresses.length || addresses.some(({ address }) => address !== "127.0.0.1"))
  throw new Error("The disposable guest must resolve the pinned update feed to 127.0.0.1.");

const prior = JSON.parse(await readFile(previousManifest, "utf8"));
const signed = await readFile(candidateManifest, "utf8");
const envelope = JSON.parse(signed);
const { version } = verifyRuntimeManifest(envelope, publicPin);
const { version: previousVersion } = verifyRuntimeManifest(prior, publicPin);
if (mode === "legacy" && previousVersion !== "0.1.9")
  throw new Error("The legacy rehearsal starts with 0.1.9.");
await verifyBundledRuntimeRelease(previous, prior, publicPin, previousVersion);
await verifyBundledRuntimeRelease(candidate, envelope, publicPin, version);

const artifactPath = `/cli/releases/${version}/sigo-linux-${process.arch}`;
let downloads = 0;
const server = createServer(
  {
    cert: await readFile(join(tls, "server.pem")),
    key: await readFile(join(tls, "server.key")),
  },
  (request, response) => {
    if (request.method === "GET" && request.url === "/cli/latest.json") {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(signed);
    } else if (request.method === "GET" && request.url === artifactPath) {
      downloads++;
      createReadStream(candidate).pipe(response);
    } else response.writeHead(404).end();
  },
);

await new Promise((done, fail) => {
  server.on("error", fail);
  server.listen(443, "127.0.0.1", done);
});
try {
  const child = spawn(
    "pnpm",
    [
      "exec",
      "playwright",
      "test",
      "--config",
      "tooling/tests/playwright.config.ts",
      "--project=web",
      "--workers=1",
      "--grep",
      mode === "legacy"
        ? "signed legacy update"
        : "signed v2 update rolls back|remote Computer admits signed update",
      "tooling/tests/cli-secure-cutover.spec.ts",
      "tooling/tests/cli-remote-computer.spec.ts",
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        SIGO_TEST_CLI: resolve(previous),
        SIGO_TEST_CLI_UPDATE: resolve(candidate),
        SIGO_TEST_CUTOVER_VERSION: version,
        SIGO_TEST_CUTOVER_PREVIOUS_VERSION: previousVersion,
        SSL_CERT_FILE: resolve(tls, "ca.pem"),
      },
    },
  );
  const stop = () => child.kill();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const code = await new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", done);
  });
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
  const expectedDownloads = mode === "legacy" ? 1 : 2;
  if (code !== 0 || downloads !== expectedDownloads)
    throw new Error(
      `Cutover suite exited with ${code} and downloaded ${downloads} candidate copies.`,
    );
  console.log(`Observed ${downloads} downloads of the verified signed candidate ${version}.`);
} finally {
  server.closeAllConnections();
  await new Promise((done, fail) => server.close((error) => (error ? fail(error) : done())));
}
