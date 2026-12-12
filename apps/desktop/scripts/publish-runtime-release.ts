import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  createS3R2Transport,
  resolveS3R2ConfigFromEnv,
  type R2Transport,
} from "./r2-s3-transport.ts";

const targets = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"];
const hash = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");

async function publish(transport: R2Transport, stage: string, version: string) {
  const filename = `cli/releases/${version}`;
  const files = new Map<string, string>([
    ...targets.map((target): [string, string] => [
      `${filename}/sigo-${target}`,
      "application/octet-stream",
    ]),
    [`${filename}/manifest.json`, "application/json"],
    [`${filename}/sigo`, "text/plain; charset=utf-8"],
    [`${filename}/sigo.rb`, "text/plain; charset=utf-8"],
    ["cli/install.sh", "text/plain; charset=utf-8"],
    ["cli/latest.json", "application/json"],
  ]);
  for (const [key, contentType] of files) {
    const body = await readFile(join(stage, key));
    if (body.byteLength === 0) throw new Error(`Empty CLI release object: ${key}`);
    const immutable = key.startsWith(filename + "/");
    const metadata = immutable ? await transport.headObject(key) : undefined;
    if (metadata) {
      const prior = await transport.getObject(key);
      if (!prior || hash(prior.body) !== hash(body))
        throw new Error(`An immutable CLI release object already exists: ${key}`);
      continue;
    }
    await transport.putObject({
      key,
      body,
      contentType,
      cacheControl: immutable
        ? "public, max-age=31536000, immutable"
        : "public, max-age=60, must-revalidate",
    });
    if ((await transport.headObject(key))?.contentLength !== body.byteLength)
      throw new Error(`Could not verify the uploaded CLI release object: ${key}`);
  }
}

const [stage, version] = process.argv.slice(2);
if (
  !stage ||
  !version ||
  !/^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/.test(version)
)
  throw new Error("Usage: publish-runtime-release.ts STAGE VERSION");
await publish(createS3R2Transport(resolveS3R2ConfigFromEnv(process.env)), stage, version);
