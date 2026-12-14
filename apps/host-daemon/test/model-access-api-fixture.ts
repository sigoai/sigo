import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BotApiTransport } from "@sigo/bots/client";
import type { ModelAccessApiTransport } from "@sigo/model-access/client";
import { afterEach, beforeEach, expect } from "vitest";

import { startHostDaemon, type HostDaemon, type HostDaemonOptions } from "../src/daemon.ts";

export interface StartedModelAccessTestDaemon {
  readonly hostDaemon: HostDaemon;
  readonly rawPost: (
    path: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<Response>;
  readonly botTransport: BotApiTransport;
  readonly modelTransport: ModelAccessApiTransport;
}

export interface StartModelAccessTestDaemonOptions {
  readonly stateDirectory?: string;
  readonly modelAccess?: HostDaemonOptions["modelAccess"];
}

/**
 * Registers per-test temp state directory + Host daemon cleanup hooks and returns a starter helper
 * that exchanges the local owner token for a session cookie and exposes bot/model transports.
 */
export function useModelAccessTestDaemon(): {
  startTestHostDaemon(
    options?: StartModelAccessTestDaemonOptions,
  ): Promise<StartedModelAccessTestDaemon>;
} {
  let root = "";
  let assets = "";
  const running: HostDaemon[] = [];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sigo-host-daemon-models-"));
    assets = join(root, "web");
    mkdirSync(join(assets, "assets"), { recursive: true });
    writeFileSync(
      join(assets, "index.html"),
      "<!doctype html><html><head></head><body></body></html>",
    );
    writeFileSync(join(assets, "assets", "app.js"), "console.log(1)");
    writeFileSync(
      join(assets, "_headers"),
      "/*\n  Referrer-Policy: no-referrer\n  Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'\n",
    );
  });

  afterEach(async () => {
    for (const hostDaemon of running.splice(0)) await hostDaemon.stop();
    rmSync(root, { recursive: true, force: true });
  });

  async function startTestHostDaemon(
    options?: StartModelAccessTestDaemonOptions,
  ): Promise<StartedModelAccessTestDaemon> {
    const stateDirectory = options?.stateDirectory ?? join(root, "state");
    const started = await startHostDaemon({
      host: "cli",
      stateDirectory,
      coreSockets: [join(root, "missing-core.sock")],
      port: 0,
      webAssets: assets,
      ...(options?.modelAccess !== undefined && { modelAccess: options.modelAccess }),
    });
    if (started.kind !== "started") throw new Error("Host daemon failed to start.");
    running.push(started.hostDaemon);

    const launchUrl = started.hostDaemon.localWorkbenchUrl();
    const origin = launchUrl.origin;
    const token = launchUrl.searchParams.get("token");
    if (!token) throw new Error("Expected local owner launch token.");

    const exchange = await fetch(`${origin}/api/local/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ token }),
    });
    expect(exchange.status).toBe(200);
    const setCookie = exchange.headers.get("set-cookie");
    if (!setCookie) throw new Error("Expected local owner session cookie.");
    const cookie = setCookie.split(";")[0] ?? "";

    async function rawPost(path: string, body: Record<string, unknown>, signal?: AbortSignal) {
      return fetch(`${origin}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: origin,
          Cookie: cookie,
        },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
    }

    const botTransport: BotApiTransport = {
      async postJson(path, body, signal) {
        const response = await rawPost(path, body, signal);
        if (!response.ok) throw new Error(`HTTP ${response.status} on ${path}`);
        return response.json();
      },
      async openStream(path, body, signal) {
        return rawPost(path, body, signal);
      },
    };

    const modelTransport: ModelAccessApiTransport = {
      async postJson(path, body, signal) {
        const response = await rawPost(path, body, signal);
        if (!response.ok) {
          const errBody = await response.text();
          throw new Error(`HTTP ${response.status} on ${path}: ${errBody}`);
        }
        return response.json();
      },
    };

    return { hostDaemon: started.hostDaemon, rawPost, botTransport, modelTransport };
  }

  return { startTestHostDaemon };
}
