// Local acceptance environment for the Account path (used by verify-mobile and verify-web skills):
// local API and Relay Workers (each on its own port, ADR-0040), static Web site on its own port, fakeGitHub, and a real Host daemon
// linked to the same Account via `sigo login`. Does not hit real OAuth.
//
//   node tooling/tests/mobile-account-site.ts
//
// Environment variables: HC_SOCKET (isolated core, required), SIGO_STATE_DIR (Host daemon state dir, required),
// MOBILE_SERVICE_PORT (API port exposed to the App, default 8788), MOBILE_RELAY_PORT (Relay port the App learns from discovery,
// default 8790), WEB_PORT (static Web port, default 8789), 0 picks a free port;
// MOBILE_SITE_EXPLAINERS=1 enables the local Explainers API for reader verification.
// MOBILE_SITE_COMPUTER=none (skip pre-linking a computer to verify the "No computers yet" empty state, then confirm `sigo login` code on mobile);
// MOBILE_SITE_SECOND_COMPUTER=<name> links a second computer (multi-computer Inbox aggregation), also requiring
// MOBILE_SITE_SECOND_CORE (second isolated core socket) and MOBILE_SITE_SECOND_STATE (second Host daemon state dir);
// MOBILE_SITE_NEW_DEVICES=default stores no New-device approval choice, so a phone waits for approval; otherwise computers trust it.
// `kill -USR1 <pid>` stops / restarts the second computer's Host daemon (or the primary Host daemon when no second computer is configured).
// When a computer is linked, also prints `ADD_PHONE sigo://add?...` matching Desktop's "Add phone" QR payload
// (a host-issued ticket + one-time login handoff for the fake Account); inject via `xcrun simctl openurl` when the simulator
// has no camera; `kill -USR2 <pid>` issues a fresh link. When building the App set
// EXPO_PUBLIC_SIGO_SERVICE_ORIGIN=http://127.0.0.1:<port>; Android also needs `adb reverse` on that port and the Relay port.
// Lock-screen Live Activities (SIGO-82): when APNS_KEY_ID, APNS_TEAM_ID, APNS_PRIVATE_KEY_FILE (.p8 path), and APNS_ORIGIN
// (local tooling/apns-forwarder URL, since local workerd cannot speak HTTP/2 to APNs) are set, they are passed to the Worker
// and outbound requests to APNS_ORIGIN are allowed.
//
// The system browser's jump to GitHub authorization is rewritten by this script's front proxy: when the Service sends
// the browser to github.com's authorize page, it rewrites the redirect to the callback with an auth code, simulating
// the user clicking "Authorize" on GitHub. All other requests and WebSockets are forwarded to the Worker verbatim.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import { fakeGitHub, GITHUB_AUTHORIZE_URL } from "../../apps/server/test/fake-github.ts";
import { CookieJar, startService } from "../../apps/server/test/service.ts";
import { addDeviceLink } from "../../contexts/access/src/contract.ts";
import { issueAddDeviceCode } from "../../contexts/environment/src/client/owner-access.ts";
import { loginEnvironment } from "../../contexts/environment/src/infrastructure/account-login.ts";
import { runHostDaemon, runLogin, trustNewDevices } from "./host-daemon-fixture.ts";
import { connectProtoLocalDaemon } from "./proto-backend/local-client.ts";

const MOBILE_ORIGIN = "sigo://";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}.`);
  return value;
}

async function freePort() {
  const server = createTcpServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (!address || typeof address === "string") throw new Error("No free port.");
  return address.port;
}

const coreSocket = required("HC_SOCKET");
const stateDir = required("SIGO_STATE_DIR");
// Pick a free port from the OS when 0 is given (used when running multiple verifications in parallel).
const port = Number(process.env.MOBILE_SERVICE_PORT ?? 8788) || (await freePort());
const front = `http://127.0.0.1:${port}`;
const apnsOrigin = process.env.APNS_ORIGIN;
const apns =
  apnsOrigin && process.env.APNS_KEY_ID && process.env.APNS_TEAM_ID
    ? {
        APNS_KEY_ID: process.env.APNS_KEY_ID,
        APNS_TEAM_ID: process.env.APNS_TEAM_ID,
        APNS_PRIVATE_KEY: await readFile(required("APNS_PRIVATE_KEY_FILE"), "utf8"),
        APNS_ORIGIN: apnsOrigin,
      }
    : undefined;
const internal = await freePort();
const relayPort = Number(process.env.MOBILE_RELAY_PORT ?? 8790) || (await freePort());
const github = fakeGitHub();
const webPort = Number(process.env.WEB_PORT ?? 8789) || (await freePort());
const webOrigin = `http://127.0.0.1:${webPort}`;
const service = await startService({
  origin: front,
  port: internal,
  relayPort,
  webOrigin,
  outbound: (request) =>
    apnsOrigin && new URL(request.url).origin === new URL(apnsOrigin).origin
      ? fetch(request)
      : github.outbound(request),
  bindings: {
    ...apns,
    ...(process.env.MOBILE_SITE_EXPLAINERS === "1" && { SIGO_EXPLAINERS_ENABLED: "true" }),
  },
});

// Web workbench: static site hosted separately from Service (apps/web/dist; run pnpm build first).
const webRoot = fileURLToPath(new URL("../../apps/web/dist/", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};
const web = createServer((incoming, outgoing) => {
  const path = normalize(new URL(incoming.url ?? "/", webOrigin).pathname).replace(/^\/+/, "");
  const file = join(webRoot, path.startsWith("..") || !path ? "index.html" : path);
  readFile(file)
    .catch(() => readFile(join(webRoot, "index.html")))
    .then(
      (body) => {
        outgoing.writeHead(200, {
          "Content-Type": TYPES[extname(file)] ?? "text/html; charset=utf-8",
          "Referrer-Policy": "no-referrer",
          "Cross-Origin-Opener-Policy": "same-origin",
          "Cross-Origin-Embedder-Policy": "require-corp",
          "Cross-Origin-Resource-Policy": "same-origin",
        });
        outgoing.end(body);
      },
      () => outgoing.writeHead(404).end(),
    );
});
await new Promise<void>((resolve) => web.listen(webPort, "127.0.0.1", resolve));

/** Rewrite redirects to GitHub's authorize page into callbacks carrying an authorization code. */
function rewriteLocation(location: string | undefined) {
  if (!location?.startsWith(GITHUB_AUTHORIZE_URL)) return location;
  const authorize = new URL(location);
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  callback.searchParams.set("code", github.authorize());
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
  return callback.href;
}

let stopHostDaemon: () => Promise<unknown> = async () => undefined;

const proxy = createServer((incoming, outgoing) => {
  const forward = httpRequest(
    {
      host: "127.0.0.1",
      port: internal,
      method: incoming.method,
      path: incoming.url,
      headers: incoming.headers,
    },
    (response) => {
      const headers = { ...response.headers };
      const location = rewriteLocation(response.headers.location);
      if (location) headers.location = location;
      outgoing.writeHead(response.statusCode ?? 502, headers);
      response.pipe(outgoing);
    },
  );
  forward.on("error", () => outgoing.destroy());
  incoming.pipe(forward);
});
// Forward WebSocket upgrades (Host daemon ingress, mobile tunnel) as raw bytes.
proxy.on("upgrade", (incoming, socket, head) => {
  const upstream = connect(internal, "127.0.0.1", () => {
    let raw = `${incoming.method} ${incoming.url} HTTP/1.1\r\n`;
    for (let index = 0; index < incoming.rawHeaders.length; index += 2)
      raw += `${incoming.rawHeaders[index]}: ${incoming.rawHeaders[index + 1]}\r\n`;
    upstream.write(raw + "\r\n");
    upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});
await new Promise<void>((resolve) => proxy.listen(port, "127.0.0.1", resolve));

/** Run mobile sign-in once as the fake GitHub user (same expo flow as the App) and return the Account Bearer. */
async function signInAsGitHubUser() {
  const app = new CookieJar();
  const started = await fetch(`${front}/api/auth/sign-in/social`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "expo-origin": MOBILE_ORIGIN },
    body: JSON.stringify({ provider: "github", callbackURL: "sigo://auth" }),
  });
  app.store(started);
  const { url } = (await started.json()) as { url: string };
  const browser = new CookieJar();
  let next = new URL(
    `/api/auth/expo-authorization-proxy?${new URLSearchParams({ authorizationURL: url })}`,
    front,
  );
  while (next.origin === front) {
    const response = await fetch(next, {
      redirect: "manual",
      headers: { cookie: browser.header() },
    });
    browser.store(response);
    next = new URL(response.headers.get("location") ?? "", front);
  }
  const cookie = next.searchParams.get("cookie") ?? "";
  const match = /better-auth\.session_token=([^;,\s]+)/.exec(cookie);
  if (!match?.[1]) throw new Error(`Sign-in failed: ${next.href}`);
  return match[1];
}

const env: NodeJS.ProcessEnv = {
  ...process.env,
  SIGO_STATE_DIR: stateDir,
  SIGO_SERVICE_ORIGIN: front,
};
delete env.SIGO_RELAY_ORIGIN;
/** Web entry URL: separately hosted workbench with the Service origin query parameter. */
function webEntry() {
  const entry = new URL("/", webOrigin);
  entry.searchParams.set("service", front);
  return entry.href;
}
if (process.env.MOBILE_SITE_COMPUTER === "none") {
  console.log(
    `READY service=${front} relay=${service.relayOrigin.origin} web=${webEntry()} computer=none`,
  );
} else {
  await linkComputer();
}

/** Link via `sigo login` to the fake Account and start Host daemon so one online computer appears under "My computers". */
async function linkComputer() {
  const bearer = await signInAsGitHubUser();
  const login = runLogin(env);
  const userCode = (await login.verification).searchParams.get("user_code") ?? "";
  const authorization = { Authorization: `Bearer ${bearer}` };
  await fetch(`${front}/api/auth/device?user_code=${userCode}`, { headers: authorization });
  const approved = await fetch(`${front}/api/auth/device/approve`, {
    method: "POST",
    headers: { ...authorization, "Content-Type": "application/json" },
    body: JSON.stringify({ userCode }),
  });
  if (!approved.ok) throw new Error(`Device approval failed: ${approved.status}`);
  const result = await login.exit;
  if (result.code !== 0) throw new Error(`sigo login failed:\n${result.output}`);

  if (process.env.MOBILE_SITE_NEW_DEVICES !== "default") trustNewDevices(env);
  let primary: ReturnType<typeof runHostDaemon> | undefined;
  async function startPrimary() {
    primary = runHostDaemon({ ...env, HC_SOCKET: coreSocket, SIGO_PORT: "0" });
    return primary.origin;
  }
  const hostDaemonOrigin = await startPrimary();
  console.log(
    `READY service=${front} relay=${service.relayOrigin.origin} web=${webEntry()} host-daemon=${hostDaemonOrigin}`,
  );
  stopHostDaemon = async () => {
    await primary?.stop();
  };
  // Benchmark script retrieves the fake Account session over parent-child IPC to avoid writing sessions to logs.
  if (process.env.MOBILE_SITE_BENCHMARK === "1") {
    if (!process.send) throw new Error("基准模式需要父进程 IPC。");
    process.send({ service: front, webOrigin, origin: hostDaemonOrigin, bearer });
    return;
  }
  if (process.env.MOBILE_SITE_SECOND_COMPUTER) {
    await linkSecondComputer(bearer);
  } else {
    process.on("SIGUSR1", () => {
      if (primary) {
        const stopping = primary;
        primary = undefined;
        void stopping.stop().then(() => console.log("HOST_DAEMON stopped"));
      } else {
        void startPrimary().then((origin) =>
          console.log(`HOST_DAEMON started host-daemon=${origin}`),
        );
      }
    });
  }
  await printAddPhoneLink(bearer);
  process.on("SIGUSR2", () => void printAddPhoneLink(bearer));
}

/** Second computer: register under the given name on the same Account and start its own Host daemon; USR1 stops or restarts it (to test offline and recovery). */
async function linkSecondComputer(bearer: string) {
  const name = required("MOBILE_SITE_SECOND_COMPUTER");
  const secondEnv: NodeJS.ProcessEnv = {
    ...env,
    HC_SOCKET: required("MOBILE_SITE_SECOND_CORE"),
    SIGO_STATE_DIR: required("MOBILE_SITE_SECOND_STATE"),
    // Its own label, so that it does not take the place of the first computer (ADR-0100).
    SIGO_COMPUTER_NAME: name,
    SIGO_PORT: "0",
  };
  const authorization = { Authorization: `Bearer ${bearer}` };
  let showCode: (code: string) => void = () => undefined;
  const userCode = new Promise<string>((resolve) => (showCode = resolve));
  const login = loginEnvironment({
    service: new URL(front),
    stateDirectory: required("MOBILE_SITE_SECOND_STATE"),
    name,
    // Stands in for a second computer; the daemon started below reports its own origin when it connects.
    origin: { kind: "installed", hostKey: randomBytes(32).toString("base64url") },
    onCode: (code) => showCode(code.user_code),
  });
  // Same as the first computer: fake Account confirms the short code on the "web". An idle connection may have been closed by the proxy, so retry once on a fresh connection on failure.
  const approve = async (code: string) => {
    await fetch(`${front}/api/auth/device?user_code=${code}`, { headers: authorization });
    const approved = await fetch(`${front}/api/auth/device/approve`, {
      method: "POST",
      headers: { ...authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ userCode: code }),
    });
    if (!approved.ok) throw new Error(`Device approval failed: ${approved.status}`);
  };
  const code = await userCode;
  await approve(code).catch(() => approve(code));
  const outcome = await login;
  if (outcome.kind !== "linked") throw new Error(`Second computer login failed: ${outcome.kind}`);
  if (process.env.MOBILE_SITE_NEW_DEVICES !== "default") trustNewDevices(secondEnv);
  let second: ReturnType<typeof runHostDaemon> | undefined;
  async function start() {
    second = runHostDaemon(secondEnv);
    console.log(`SECOND started ${name} host-daemon=${await second.origin}`);
  }
  await start();
  const stopFirst = stopHostDaemon;
  stopHostDaemon = async () => {
    await second?.stop();
    await stopFirst();
  };
  process.on("SIGUSR1", () => {
    if (second) {
      const stopping = second;
      second = undefined;
      void stopping.stop().then(() => console.log(`SECOND stopped ${name}`));
    } else void start();
  });
}

/** Same payload as Desktop's "Add phone" QR code: host-signed ticket plus a one-time login handoff signed by the fake Account. */
async function printAddPhoneLink(bearer: string) {
  const authorization = { Authorization: `Bearer ${bearer}` };
  const listed = (await (
    await fetch(`${front}/v1/account/environments`, { headers: authorization })
  ).json()) as { environments: { id: string; name: string; publicKey: string }[] };
  const [computer] = listed.environments;
  if (!computer) throw new Error("Missing linked computer.");
  const login = (await (
    await fetch(`${front}/api/auth/add-device-login/issue`, {
      method: "POST",
      headers: { ...authorization, "Content-Type": "application/json" },
      body: "{}",
    })
  ).json()) as { token: string };
  const local = await connectProtoLocalDaemon(stateDir);
  const issued = await issueAddDeviceCode(local.rpc).finally(() => local.close());
  if (issued.environmentId !== computer.id) throw new Error("Unexpected local Computer.");

  const link = addDeviceLink({
    service: front,
    environmentId: computer.id,
    fingerprint: issued.fingerprint,
    code: issued.code,
    login: login.token,
    account: "Ada Lovelace",
    provider: "github",
    computer: computer.name.slice(0, 64),
    computers: listed.environments.length,
  });
  console.log(`ADD_PHONE ${link}`);
}

async function stop() {
  await stopHostDaemon();
  proxy.close();
  web.close();
  await service.dispose();
  process.exit(0);
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
