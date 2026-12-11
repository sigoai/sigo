import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, it } from "vitest";

import { checkBoundary } from "../boundaries.mjs";

it("allows client stores and rejects client state dependencies in server and React-free code", () => {
  const root = process.cwd();
  const reason = (path, specifier) => checkBoundary(root, resolve(path), specifier);
  for (const path of [
    "contexts/access/src/contract.ts",
    "contexts/access/src/server.ts",
    "apps/host-daemon/src/daemon.ts",
    "apps/cli/src/main.ts",
    "apps/desktop/src/main.ts",
    "apps/server/src/index.ts",
    "apps/relay/src/index.ts",
    "apps/self-host/src/index.ts",
    "apps/turbo-cache/src/index.ts",
  ]) {
    for (const name of ["zustand/vanilla", "react", "@tanstack/react-query", "@sigo/state"]) {
      expect(reason(path, name), `${path}: ${name}`).toBeTruthy();
    }
  }
  expect(reason("contexts/access/src/client.ts", "@sigo/state")).toBeNull();
  expect(reason("contexts/access/src/client.ts", "@sigo/state/react")).toBeTruthy();
  expect(reason("contexts/access/src/client.ts", "zustand/react/shallow")).toBeTruthy();
  expect(reason("contexts/access/src/headless/index.ts", "@sigo/state/react")).toBeNull();
  expect(reason("apps/web/src/main.tsx", "@sigo/state/testing")).toBeTruthy();
  expect(reason("apps/web/src/main.test.tsx", "@sigo/state/testing")).toBeNull();
});

it("reports state anti-patterns through the enabled oxlint plugin", () => {
  const directory = mkdtempSync(join(tmpdir(), "sigo-state-lint-"));
  try {
    const source = join(directory, "client.ts");
    const config = join(directory, "lint.json");
    writeFileSync(
      source,
      `
import { create as make } from "zustand";
import { persist as save } from "zustand/middleware";
import { useStore as select } from "@sigo/state/react";
import * as Query from "@tanstack/react-query";
import { QueryClient as Client } from "@tanstack/react-query";
import React, { useSyncExternalStore as subscribe } from "react";
export const bad = [make, save, select(store), new Query.QueryClient(), new Client()];
export const raw = [subscribe(sub, read), React["useSyncExternalStore"](sub, read)];
const { useSyncExternalStore: extracted } = React;
export const snapshot = extracted(sub, read);
export const good = select(store, (state) => state.count);
`,
    );
    writeFileSync(
      config,
      JSON.stringify({
        jsPlugins: [resolve("tooling/oxlint-plugin-sigo.mjs")],
        rules: { "sigo/state": "error" },
      }),
    );
    const result = spawnSync(
      resolve("node_modules/.bin/oxlint"),
      ["--config", config, "--format", "json", source],
      { cwd: directory, encoding: "utf8" },
    );
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 1, stderr: "" });
    const diagnostics = JSON.parse(result.stdout).diagnostics;
    expect(diagnostics.filter(({ code }) => code === "sigo(state)")).toHaveLength(8);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
