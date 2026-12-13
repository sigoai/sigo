#!/usr/bin/env node
import { spawn } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  issueLocalOwnerToken,
  readLocalCredential,
  type LocalCredential,
} from "@sigo/access/server";

import { devHome } from "./dev-core.ts";
import { listInstances, type DevInstance } from "./instances.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// `pnpm dev:open` / `pnpm dev:api`: Local owner access to the running dev instance in the current worktree.
// Signs a fresh one-time token from the local credential in the state directory so browsers without a cookie
// (or agents) can authenticate without hand-crafting HMACs or guessing cookies.
// `--print` prints the URL only for manual copying or script consumption.

const STATE_DIRECTORY = join(repositoryRoot, ".scratch/dev/state");

const USAGE = `Usage:
  pnpm dev:open [--print]
  pnpm dev:api <path> [--core <coreId>] [--body <json>]

  dev:open   Open this worktree's dev instance; --print prints the one-time token URL without opening a browser
  dev:api    POST to /api/* on the dev instance as local owner; /api/layout defaults to the first core when --core is omitted

State directory: .scratch/dev/state (resolved within the current worktree only)`;

export interface ApiArguments {
  path: string;
  core?: string;
  body?: Record<string, unknown>;
}

export function selectInstance(
  instances: readonly DevInstance[],
  worktree: string,
): DevInstance | undefined {
  return instances.findLast((instance) => instance.worktree === worktree);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function firstCoreId(value: unknown): string | undefined {
  if (!isRecord(value) || !Array.isArray(value.cores)) return undefined;
  for (const core of value.cores) {
    if (isRecord(core) && typeof core.coreId === "string") return core.coreId;
  }
  return undefined;
}

export function parseApiArguments(argv: readonly string[]): ApiArguments | { error: string } {
  const [path, ...rest] = argv;
  if (!path || !/^\/api\/[A-Za-z0-9/_-]+$/.test(path))
    return { error: `Invalid API path: ${path ?? ""}` };
  let core: string | undefined;
  let body: Record<string, unknown> | undefined;
  for (let index = 0; index < rest.length; index++) {
    const argument = rest[index];
    if (argument === "--core" || argument === "--body") {
      const value = rest[++index];
      if (!value || value.startsWith("--")) return { error: `${argument} is missing a value` };
      if (argument === "--core") {
        if (!/^[A-Za-z0-9_-]+$/.test(value)) return { error: `Invalid coreId: ${value}` };
        core = value;
        continue;
      }
      try {
        const parsed: unknown = JSON.parse(value);
        if (!isRecord(parsed)) return { error: "--body must be a JSON object" };
        body = parsed;
      } catch {
        return { error: "--body is not valid JSON" };
      }
      continue;
    }
    return { error: `Unknown argument: ${argument}` };
  }
  return {
    path,
    ...(core && { core }),
    ...(body && { body }),
  };
}

interface DevTarget {
  instance: DevInstance;
  credential: LocalCredential;
}

function target(): DevTarget {
  const instance = selectInstance(listInstances(devHome()), repositoryRoot);
  if (!instance) throw new Error("No running dev instance found; run pnpm dev first.");
  const credential = readLocalCredential(STATE_DIRECTORY);
  if (!credential)
    throw new Error(
      "Dev instance has no local credential yet; wait for Host daemon to start or restart pnpm dev.",
    );
  if (new URL(credential.origin).port !== String(instance.companionPort))
    throw new Error(
      "Dev instance registration and local credential ports disagree; restart pnpm dev.",
    );
  return { instance, credential };
}

function entryUrl({ instance, credential }: DevTarget): URL {
  const entry = new URL(instance.page);
  entry.searchParams.set("token", issueLocalOwnerToken(credential));
  return entry;
}

function openInBrowser(url: string): void {
  const [command, ...args] = process.platform === "darwin" ? ["open", url] : ["xdg-open", url];
  if (!command) return;
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
}

async function exchangeCookie(target: DevTarget): Promise<{ cookie: string; origin: string }> {
  const origin = new URL(target.instance.page).origin;
  const token = issueLocalOwnerToken(target.credential);
  const response = await fetch(new URL("/api/local/session", target.credential.origin), {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ token }),
  });
  if (!response.ok) throw new Error(`Local session exchange failed: HTTP ${response.status}`);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("Local session response did not include a cookie.");
  return { cookie, origin };
}

async function post(
  target: DevTarget,
  session: { cookie: string; origin: string },
  path: string,
  body: Record<string, unknown>,
): Promise<{ response: Response; text: string }> {
  const response = await fetch(new URL(path, target.credential.origin), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: session.cookie,
      origin: session.origin,
    },
    body: JSON.stringify(body),
  });
  return { response, text: await response.text() };
}

async function runApi(target: DevTarget, args: ApiArguments): Promise<number> {
  const session = await exchangeCookie(target);
  const body: Record<string, unknown> = args.body ? { ...args.body } : {};
  if (args.core) body.coreId = args.core;
  if (args.path === "/api/layout" && typeof body.coreId !== "string") {
    const directory = await post(target, session, "/api/terminals", {});
    if (!directory.response.ok) {
      process.stderr.write(
        `Failed to read terminal directory: HTTP ${directory.response.status}\n${directory.text}\n`,
      );
      return 1;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(directory.text);
    } catch {
      process.stderr.write("Terminal directory response is not valid JSON.\n");
      return 1;
    }
    const coreId = firstCoreId(parsed);
    if (!coreId) {
      process.stderr.write("No core found in terminal directory.\n");
      return 1;
    }
    body.coreId = coreId;
  }
  const { response, text } = await post(target, session, args.path, body);
  process.stdout.write(`${response.status} ${response.statusText}\n`);
  try {
    process.stdout.write(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
  } catch {
    process.stdout.write(`${text}\n`);
  }
  return response.ok ? 0 : 1;
}

export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "open") {
    if (rest.length > 1 || (rest[0] && rest[0] !== "--print")) {
      process.stderr.write(`${USAGE}\n`);
      return 2;
    }
    const dev = target();
    const url = entryUrl(dev);
    process.stdout.write(`${url.href}\n`);
    if (!rest.includes("--print")) openInBrowser(url.href);
    return 0;
  }
  if (command === "api") {
    const parsed = parseApiArguments(rest);
    if ("error" in parsed) {
      process.stderr.write(`${parsed.error}\n${USAGE}\n`);
      return 2;
    }
    return runApi(target(), parsed);
  }
  process.stderr.write(`${USAGE}\n`);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  });
}
