// Checks that people can still sign in to every connector of the catalog (ADR-0110).
//
// It sends no credentials, names no user or project, and never registers a client. Everything is a GET
// but one: the address that gives out codes is asked with an empty POST, which names no client.
// `.github/workflows/connector-probe.yml` runs it every week; it is not part of any quality gate.
//
// Usage: node tooling/check/connector-probe.mjs
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { readCatalog } from "./connector-catalog.mjs";

const ATTEMPTS = 3;
const TIMEOUT_MS = 20_000;
const HEADERS = { "user-agent": "mcp-client" };

/** A step of the sign-in that no longer works. */
class StepFailure extends Error {
  constructor(step, reason) {
    super(reason);
    this.step = step;
  }
}

/** A value that a service sent, short and on one line. */
const quoted = (value) => (JSON.stringify(value) ?? "nothing").slice(0, 200);

/** An answer worth another try, because it says nothing about the sign-in itself. */
const isTemporary = (status) => status === 429 || status >= 500;

async function ask(step, url, accept, retryDelayMs, method = "GET") {
  for (let attempt = 1; ; attempt += 1) {
    let problem;
    try {
      const response = await fetch(url, {
        method,
        headers: { ...HEADERS, accept },
        // The Host daemon must reach the address itself, so a redirect is a change to report.
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!isTemporary(response.status)) return response;
      await response.body?.cancel();
      problem = `answered ${response.status}`;
    } catch (error) {
      const { message, cause } = error instanceof Error ? error : new Error(String(error));
      problem = `did not answer (${quoted(cause?.code ?? message)})`;
    }
    if (attempt === ATTEMPTS) throw new StepFailure(step, `${url} ${problem}`);
    await sleep(retryDelayMs * attempt);
  }
}

function unexpectedStatus(step, url, response, expected) {
  const location = response.headers.get("location");
  const target = location ? ` and points to ${quoted(location)}` : "";
  return new StepFailure(
    step,
    `${url} answered ${response.status}${target} instead of ${expected}`,
  );
}

async function getMetadata(step, url, retryDelayMs) {
  const response = await ask(step, url, "application/json", retryDelayMs);
  if (response.status !== 200) throw unexpectedStatus(step, url, response, 200);
  let metadata;
  try {
    metadata = await response.json();
  } catch {
    throw new StepFailure(step, `${url} did not answer with JSON`);
  }
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new StepFailure(step, `${url} did not answer with a JSON object`);
  }
  return metadata;
}

/** An address that a service names. It must not be weaker than the address of the service. */
function serviceUrl(step, field, value, serverUrl) {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
  if (!url || ![new URL(serverUrl).protocol, "https:"].includes(url.protocol)) {
    throw new StepFailure(step, `${field} is ${quoted(value)}, not an https address`);
  }
  return url;
}

/** Whether metadata for `resource` covers the server: the same origin, and its path or a parent. */
function coversServer(resource, serverUrl) {
  const server = new URL(serverUrl);
  const parent = resource.pathname.replace(/\/$/, "");
  const path = server.pathname.replace(/\/$/, "");
  return resource.origin === server.origin && (path === parent || path.startsWith(`${parent}/`));
}

const SERVER_STEP = "authorization server metadata";

/** The metadata of the authorization server that the `401` of the server leads to. */
async function readAuthorizationServer(serverUrl, challenge, retryDelayMs) {
  const resourceStep = "protected resource metadata";
  const named = /\bresource_metadata\s*=\s*(?:"([^"]*)"|([^\s,]+))/i.exec(challenge ?? "");
  if (!named) {
    throw new StepFailure(
      "server answers 401 and names its metadata",
      `the 401 of ${serverUrl} has no resource_metadata in WWW-Authenticate`,
    );
  }
  const metadataUrl = serviceUrl(
    resourceStep,
    "resource_metadata",
    named[1] ?? named[2],
    serverUrl,
  );
  const resource = await getMetadata(resourceStep, metadataUrl.href, retryDelayMs);
  if (
    !coversServer(serviceUrl(resourceStep, "resource", resource.resource, serverUrl), serverUrl)
  ) {
    throw new StepFailure(
      resourceStep,
      `resource is ${quoted(resource.resource)}, which is not ${serverUrl}`,
    );
  }

  const issuerText = resource.authorization_servers?.[0];
  const issuer = serviceUrl(SERVER_STEP, "authorization_servers", issuerText, serverUrl);
  // RFC 8414 section 3.1: the well-known part goes between the host and the path of the issuer.
  const issuerPath = issuer.pathname.replace(/\/$/, "");
  const url = `${issuer.origin}/.well-known/oauth-authorization-server${issuerPath}`;
  const metadata = await getMetadata(SERVER_STEP, url, retryDelayMs);
  if (metadata.issuer !== issuerText) {
    throw new StepFailure(
      SERVER_STEP,
      `issuer is ${quoted(metadata.issuer)}, not ${quoted(issuerText)}`,
    );
  }
  return metadata;
}

function checkOAuth(serverUrl, metadata) {
  for (const field of ["authorization_endpoint", "token_endpoint"]) {
    serviceUrl(SERVER_STEP, field, metadata[field], serverUrl);
  }

  const methods = metadata.code_challenge_methods_supported;
  if (!Array.isArray(methods) || !methods.includes("S256")) {
    throw new StepFailure(
      "PKCE with S256",
      `code_challenge_methods_supported is ${quoted(methods)}`,
    );
  }

  // Dynamic registration is required even beside a client ID metadata document: a self-hosted
  // account service always registers. The endpoint is only read from the metadata, never called.
  const registrationStep = "client registration";
  if (metadata.registration_endpoint === undefined) {
    const document = metadata.client_id_metadata_document_supported === true;
    throw new StepFailure(
      registrationStep,
      document
        ? "only client ID metadata documents are left, so self-hosted services cannot sign in"
        : "neither dynamic registration nor client ID metadata documents are offered",
    );
  }
  serviceUrl(registrationStep, "registration_endpoint", metadata.registration_endpoint, serverUrl);
}

/**
 * Whether codes are still given out where the catalog says. An OAuth endpoint refuses a request that
 * names no client with a JSON `error`; an address that moved answers with a page.
 */
async function probeDeviceSignIn({ codeUrl, tokenUrl }, metadata, retryDelayMs) {
  for (const [field, url] of [
    ["device_authorization_endpoint", codeUrl],
    ["token_endpoint", tokenUrl],
  ]) {
    if (metadata[field] !== url) {
      throw new StepFailure(SERVER_STEP, `${field} is ${quoted(metadata[field])}, not ${url}`);
    }
  }
  const step = "device code address";
  const response = await ask(step, codeUrl, "application/json", retryDelayMs, "POST");
  const answer = await response.json().catch(() => null);
  if (typeof answer?.error !== "string") {
    throw new StepFailure(
      step,
      `${codeUrl} answered ${response.status} without an OAuth error to a request without a client`,
    );
  }
}

async function probeEntry({ serverUrl, signIn, deviceSignIn }, retryDelayMs) {
  const usesOAuth = signIn.includes("oauth");
  const namesMetadata = usesOAuth || deviceSignIn !== undefined;
  const step = namesMetadata ? "server answers 401 and names its metadata" : "server answers 401";
  const response = await ask(step, serverUrl, "application/json, text/event-stream", retryDelayMs);
  await response.body?.cancel();
  if (response.status !== 401) throw unexpectedStatus(step, serverUrl, response, 401);
  // A pasted token needs no metadata, so the entry ends here.
  if (!namesMetadata) return;
  const challenge = response.headers.get("www-authenticate");
  const metadata = await readAuthorizationServer(serverUrl, challenge, retryDelayMs);
  if (usesOAuth) checkOAuth(serverUrl, metadata);
  if (deviceSignIn) await probeDeviceSignIn(deviceSignIn, metadata, retryDelayMs);
}

/** The first step that fails for each entry, or `null` where everything still works. */
export function probeCatalog(connectors, { retryDelayMs = 5000 } = {}) {
  return Promise.all(
    connectors.map(async (entry) => {
      try {
        await probeEntry(entry, retryDelayMs);
        return { id: entry.id, failure: null };
      } catch (error) {
        if (!(error instanceof StepFailure)) throw error;
        return { id: entry.id, failure: { step: error.step, reason: error.message } };
      }
    }),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { connectors, violations } = readCatalog(fileURLToPath(new URL("../..", import.meta.url)));
  if (violations.length > 0) throw new Error(violations.join("\n"));
  const failures = [];
  for (const { id, failure } of await probeCatalog(connectors)) {
    if (failure) failures.push(`${id}: step "${failure.step}" failed: ${failure.reason}`);
    else console.log(`${id}: ok`);
  }
  if (failures.length > 0) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
    // The report job puts these lines into a code block of the issue for maintainers.
    if (process.env.GITHUB_OUTPUT) {
      const end = randomUUID();
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `failures<<${end}\n${failures.join("\n")}\n${end}\n`,
      );
    }
  }
}
