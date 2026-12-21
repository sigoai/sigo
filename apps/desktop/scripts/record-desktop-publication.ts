import process from "node:process";

import { semverSchema } from "./nsh-update-manifest.ts";
import { IMMUTABLE_CACHE_CONTROL, NSH_FEED_PREFIX } from "./publish-nsh-update.ts";
import { createR2TransportFromEnv } from "./r2-nsh-transport.ts";

const [requested, commit, run] = process.argv.slice(2);
const version = semverSchema.parse(requested);
if (!commit || !/^[0-9a-f]{40}$/.test(commit) || !run || !/^[0-9]+$/.test(run)) {
  throw new Error("Provide the verified Desktop release version, commit and Actions run ID.");
}

const transport = createR2TransportFromEnv();
const key = `${NSH_FEED_PREFIX}/releases/v${version}/publication.json`;
const body = Buffer.from(JSON.stringify({ version, commit, run }) + "\n");
const existing = await transport.getObject(key);
if (existing && !Buffer.from(existing.body).equals(body)) {
  throw new Error(`Publication receipt differs from the recorded release: ${key}.`);
}
if (!existing) {
  await transport.putObject({
    key,
    body,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
    contentType: "application/json; charset=utf-8",
  });
}
const stored = await transport.headObject(key);
if (stored?.contentLength !== body.length) {
  throw new Error(`Publication receipt verification failed: ${key}.`);
}
