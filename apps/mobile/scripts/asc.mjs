#!/usr/bin/env node
// Read-only App Store Connect queries for the TestFlight flow. Auth reuses the API key from
// eas.json `submit.production.ios`, so no Apple ID is needed.
//
//   pnpm asc builds   # latest 10 builds: number, version, processing state, upload time
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { submitIos } from "./ship-ios-config.mjs";

const API = "https://api.appstoreconnect.apple.com/v1";
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ios = submitIos(JSON.parse(readFileSync(join(mobileRoot, "eas.json"), "utf8")));

const command = process.argv[2];
if (command !== "builds") {
  console.error("Usage: pnpm asc builds");
  process.exit(1);
}

const builds = await get(
  `/builds?filter[app]=${ios.ascAppId}&sort=-uploadedDate&limit=10&include=preReleaseVersion`,
);
const versions = new Map(
  (builds.included ?? []).map((item) => [item.id, item.attributes?.version ?? "?"]),
);
for (const build of builds.data) {
  const { version, processingState, uploadedDate } = build.attributes;
  const marketing = versions.get(build.relationships?.preReleaseVersion?.data?.id) ?? "?";
  console.log(`${marketing} (${version})\t${processingState}\t${uploadedDate}`);
}
if (builds.data.length === 0) console.log("No builds uploaded yet.");

async function get(path) {
  const response = await fetch(`${API}${path}`, { headers: { Authorization: bearer() } });
  const json = await response.json();
  if (!response.ok)
    throw new Error(`ASC ${response.status}: ${JSON.stringify(json.errors ?? json)}`);
  return json;
}

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function bearer() {
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: "ES256", kid: ios.ascApiKeyId, typ: "JWT" });
  const payload = encode({
    iss: ios.ascApiKeyIssuerId,
    iat: now,
    exp: now + 600,
    aud: "appstoreconnect-v1",
  });
  const signer = createSign("sha256");
  signer.update(`${header}.${payload}`);
  const key = readFileSync(resolve(mobileRoot, ios.ascApiKeyPath));
  const signature = signer.sign({ key, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `Bearer ${header}.${payload}.${signature}`;
}
