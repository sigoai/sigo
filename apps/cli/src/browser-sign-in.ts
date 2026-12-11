import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { AccountApi } from "@sigo/accounts/client";
import {
  CLI_CALLBACK_PATH,
  CLI_SIGN_IN_PATH,
  decodePkceAuthorizationCode,
} from "@sigo/accounts/contract";

import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";

const callbackPage = `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Sigo CLI sign-in</title>
<p id="status">Returning to Sigo CLI...</p>
<script>
const body = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
const status = document.getElementById("status");
fetch(location.pathname, { method: "POST", body: new URLSearchParams(body) }).then(
  response => { status.textContent = response.ok
    ? "Return to your terminal to finish signing in."
    : "This sign-in callback is invalid. Try again from your terminal."; },
  () => { status.textContent = "Sigo CLI is no longer waiting. Try again from your terminal."; }
);
</script></html>`;
const scriptHash = createHash("sha256")
  .update(
    callbackPage.slice(callbackPage.indexOf("<script>") + 8, callbackPage.indexOf("</script>")),
  )
  .digest("base64");

async function launchBrowser(url: string): Promise<boolean> {
  if (process.platform !== "darwin" && process.platform !== "linux") return false;
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  const processResult = spawn(command, [url], {
    stdio: "ignore",
    signal: AbortSignal.timeout(5000),
  });
  const [code] = await once(processResult, "exit").catch(() => [1]);
  return code === 0;
}

async function readCallback(request: IncomingMessage, state: string) {
  let body = "";
  for await (const chunk of request.setEncoding("utf8")) {
    body += chunk;
    if (body.length > 2048) return;
  }
  const params = new URLSearchParams(body);
  if (params.get("error") === state && !params.has("code")) return { kind: "denied" } as const;
  const code = decodePkceAuthorizationCode(params.get("code") ?? "");
  if (code?.state === state) return { kind: "code", code: code.identifier } as const;
}

function handleCallback(
  request: IncomingMessage,
  response: ServerResponse,
  origin: URL,
  state: string,
  settle: (value: NonNullable<Awaited<ReturnType<typeof readCallback>>>) => void,
) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (request.headers.host !== origin.host || request.url !== CLI_CALLBACK_PATH) {
    response.writeHead(404).end();
    return;
  }
  if (request.method === "GET") {
    response
      .writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
      })
      .end(callbackPage);
    return;
  }
  if (request.method !== "POST" || request.headers.origin !== origin.origin) {
    response.writeHead(403).end();
    return;
  }
  void readCallback(request, state).then(
    (result) => {
      if (!result) {
        response.writeHead(400).end();
        return;
      }
      response.writeHead(204, { Connection: "close" }).end(() => settle(result));
    },
    () => response.destroy(),
  );
}

async function waitForBrowser(
  context: CliContext,
  service: URL,
  challenge: string,
  noBrowser: boolean,
) {
  const server = createServer();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing sign-in listener.");
    const origin = new URL(`http://127.0.0.1:${address.port}`);
    const state = `cli-${address.port}-${randomBytes(32).toString("base64url")}`;
    const callback = new Promise<NonNullable<Awaited<ReturnType<typeof readCallback>>>>(
      (resolve) => {
        const timer = setTimeout(() => resolve({ kind: "denied" }), 300_000);
        server.on("request", (request, response) => {
          handleCallback(request, response, origin, state, (result) => {
            clearTimeout(timer);
            resolve(result);
          });
        });
      },
    );
    const url = new URL(CLI_SIGN_IN_PATH, service);
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", challenge);
    if (noBrowser || !(await launchBrowser(url.href))) {
      context.output.progress(`Open this URL in a browser that can reach ${origin.origin}:
${url.href}`);
    } else {
      context.output.progress("Finish signing in in your browser.");
    }
    return { result: await callback, state };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

export async function browserSignIn(context: CliContext, service: URL, noBrowser: boolean) {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const api = new AccountApi(service, { bearer: () => undefined, redirect: "error" });
  const pending = await waitForBrowser(context, service, challenge, noBrowser).catch(() => {
    throw new CliFailure("failed", "Could not start browser sign-in.", "sigo login");
  });
  if (pending.result.kind === "denied")
    throw new CliFailure("failed", "Browser sign-in was denied or timed out.", "sigo login");
  const session = await api
    .exchangeBrowserCode(pending.result.code, pending.state, verifier)
    .catch(() => undefined);
  if (!session) throw new CliFailure("failed", "Could not complete browser sign-in.", "sigo login");
  return session;
}
