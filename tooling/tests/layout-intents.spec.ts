// Black-box layout intent verification against a real isolated `herdr-core` and compiled daemon
// (SIGO-841, ADR-0072): drives `POST /api/layout` and `POST /api/layout/edit` via public protocol
// test helpers (never importing Host daemon or context server modules) and verifies 100% parity
// against `packages/golden-vectors/vectors/layout/intents.json` (ordered JSON + unknown fields).
// Skipped when SIGO_TEST_HC is unset.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import {
  layoutEditSchema,
  layoutReceiptSchema,
  versionedLayoutSchema,
  type LayoutIntent,
} from "../../contexts/layout/src/contract.ts";
import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { startProtocolFixture } from "./core-fixture/server.ts";
import { createFixtureState } from "./core-fixture/state.ts";
import { runHostDaemon } from "./host-daemon-fixture.ts";
import { localOwnerFetch } from "./local-environment.ts";

const hc = process.env.SIGO_TEST_HC;

interface GoldenCase {
  readonly name: string;
  readonly description?: string;
  readonly intent: LayoutIntent;
  readonly version: number;
  readonly outcome:
    | { readonly kind: "conflict" }
    | {
        readonly kind: "settled";
        readonly obsolete: boolean;
        readonly createdTabId?: string;
        readonly createdPaneId?: string;
        readonly focusedPaneId?: string;
      };
  readonly after: unknown;
}

interface GoldenVectorFile {
  readonly documentVersion: number;
  readonly before: Record<string, unknown>;
  readonly cases: readonly GoldenCase[];
}

function loadLayoutGoldenVectors(): GoldenVectorFile {
  const here = dirname(fileURLToPath(import.meta.url));
  const vectorPath = resolve(here, "../../packages/golden-vectors/vectors/layout/intents.json");
  return JSON.parse(readFileSync(vectorPath, "utf8")) as GoldenVectorFile;
}

function daemonEnv(root: string, coreSocket: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    HC_SOCKET: coreSocket,
    SIGO_PORT: "0",
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
}

async function resolveCoreId(coreSocket: string): Promise<string> {
  const status = await coreRpc(coreSocket, "server.status", {});
  const coreId =
    status.result &&
    typeof status.result === "object" &&
    "core" in status.result &&
    status.result.core &&
    typeof status.result.core === "object" &&
    "id" in status.result.core &&
    typeof status.result.core.id === "string"
      ? status.result.core.id
      : undefined;
  if (!coreId)
    throw new Error(`Unable to read core.id from server.status: ${JSON.stringify(status)}`);
  return coreId;
}

test("protocol fixture black-box: layout golden vectors preserve exact key order and unknown fields byte-for-byte", async () => {
  const vectors = loadLayoutGoldenVectors();
  const nonCreateCases = vectors.cases.filter((c) => c.intent.kind !== "create-terminal");
  expect(nonCreateCases.length).toBeGreaterThanOrEqual(20);

  const root = mkdtempSync("/tmp/hb-layout-order-golden-");
  const coreRoot = join(root, basename(root));
  mkdirSync(coreRoot, { mode: 0o700 });
  const core = await startProtocolFixture(
    createFixtureState(coreRoot, "layout-order-golden"),
    join(coreRoot, "core.sock"),
  );
  const env = daemonEnv(root, core.socketPath);
  const daemon = runHostDaemon(env, 15_000, false);
  try {
    const origin = await daemon.origin;
    const owner = await localOwnerFetch(env.SIGO_STATE_DIR!, origin);
    const coreId = "layout-order-golden";
    await expect
      .poll(async () => (await owner("/api/layout", { coreId })).status, { timeout: 10_000 })
      .toBe(200);

    let currentVersion = 0;
    for (const vector of nonCreateCases) {
      const setReply = await layoutRpc(core.socketPath, "doc.set", {
        version: currentVersion,
        value: vectors.before,
      });
      currentVersion = (setReply.result as { version: number }).version;

      const requestedVersion =
        vector.version === vectors.documentVersion ? currentVersion : currentVersion - 1;
      const payload = layoutEditSchema.parse({
        coreId,
        version: requestedVersion,
        intent: vector.intent,
      });

      const response = await owner("/api/layout/edit", payload);
      if (vector.outcome.kind === "conflict") {
        expect(response.status, `case ${vector.name}`).toBe(409);
        const conflict = versionedLayoutSchema.parse(await response.json());
        expect(conflict.version, `case ${vector.name}`).toBe(currentVersion);
        continue;
      }

      expect(response.status, `case ${vector.name}`).toBe(200);
      const receipt = layoutReceiptSchema.parse(await response.json());
      expect(receipt.obsolete, `case ${vector.name}`).toBe(vector.outcome.obsolete);
      if (vector.outcome.createdPaneId !== undefined) {
        expect(receipt.createdPaneId, `case ${vector.name}`).toBe(vector.outcome.createdPaneId);
      }
      if (vector.outcome.focusedPaneId !== undefined) {
        expect(receipt.focusedPaneId, `case ${vector.name}`).toBe(vector.outcome.focusedPaneId);
      }

      const persisted = (await layoutRpc(core.socketPath, "doc.get")).result as {
        version: number;
        value: unknown;
      };
      if (vector.after === null) {
        expect(persisted.version, `case ${vector.name} should not write`).toBe(currentVersion);
        expect(receipt.snapshot.version, `case ${vector.name}`).toBe(currentVersion);
      } else {
        currentVersion += 1;
        expect(persisted.version, `case ${vector.name}`).toBe(currentVersion);
        expect(receipt.snapshot.version, `case ${vector.name}`).toBe(currentVersion);
        // Protocol fixture preserves JS object key order, proving the daemon preserves key order byte-for-byte.
        expect(JSON.stringify(persisted.value), `ordered JSON mismatch in ${vector.name}`).toBe(
          JSON.stringify(vector.after),
        );
      }
    }
  } finally {
    await cleanUp(
      () => daemon.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("real core black-box: layout golden vectors preserve all unknown fields and structure", async () => {
  test.skip(!hc, "Requires isolated herdr-core (SIGO_TEST_HC).");
  const vectors = loadLayoutGoldenVectors();
  const nonCreateCases = vectors.cases.filter((c) => c.intent.kind !== "create-terminal");
  expect(nonCreateCases.length).toBeGreaterThanOrEqual(20);

  const root = mkdtempSync("/tmp/hb-layout-golden-");
  const core = await startCore(join(root, basename(root)), "layout-golden-probe");
  const env = daemonEnv(root, core.socketPath);
  const daemon = runHostDaemon(env, 15_000, false);
  try {
    const origin = await daemon.origin;
    const owner = await localOwnerFetch(env.SIGO_STATE_DIR!, origin);
    const coreId = await resolveCoreId(core.socketPath);
    await expect
      .poll(async () => (await owner("/api/layout", { coreId })).status, { timeout: 10_000 })
      .toBe(200);

    let currentVersion = 0;
    for (const vector of nonCreateCases) {
      // Reset the core document to the exact golden `before` fixture for each case.
      const setReply = await layoutRpc(core.socketPath, "doc.set", {
        version: currentVersion,
        value: vectors.before,
      });
      currentVersion = (setReply.result as { version: number }).version;

      const requestedVersion =
        vector.version === vectors.documentVersion ? currentVersion : currentVersion - 1;
      const payload = layoutEditSchema.parse({
        coreId,
        version: requestedVersion,
        intent: vector.intent,
      });

      const response = await owner("/api/layout/edit", payload);
      if (vector.outcome.kind === "conflict") {
        expect(response.status, `case ${vector.name}`).toBe(409);
        const conflict = versionedLayoutSchema.parse(await response.json());
        expect(conflict.version, `case ${vector.name}`).toBe(currentVersion);
        continue;
      }

      expect(response.status, `case ${vector.name}`).toBe(200);
      const receipt = layoutReceiptSchema.parse(await response.json());
      expect(receipt.obsolete, `case ${vector.name}`).toBe(vector.outcome.obsolete);
      if (vector.outcome.createdPaneId !== undefined) {
        expect(receipt.createdPaneId, `case ${vector.name}`).toBe(vector.outcome.createdPaneId);
      }
      if (vector.outcome.focusedPaneId !== undefined) {
        expect(receipt.focusedPaneId, `case ${vector.name}`).toBe(vector.outcome.focusedPaneId);
      }

      const persisted = (await layoutRpc(core.socketPath, "doc.get")).result as {
        version: number;
        value: unknown;
      };
      if (vector.after === null) {
        expect(persisted.version, `case ${vector.name} should not write`).toBe(currentVersion);
        expect(receipt.snapshot.version, `case ${vector.name}`).toBe(currentVersion);
      } else {
        currentVersion += 1;
        expect(persisted.version, `case ${vector.name}`).toBe(currentVersion);
        expect(receipt.snapshot.version, `case ${vector.name}`).toBe(currentVersion);
        // Real herdr-core canonicalizes JSON object key order on storage; verify full structural & unknown-field equality.
        expect(persisted.value, `golden vector mismatch in ${vector.name}`).toEqual(vector.after);
      }
    }
  } finally {
    await cleanUp(
      () => daemon.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("real core black-box: CAS version conflict returns 409 with latest snapshot and reorder-spaces noop skips write", async () => {
  test.skip(!hc, "Requires isolated herdr-core (SIGO_TEST_HC).");
  const root = mkdtempSync("/tmp/hb-layout-cas-");
  const core = await startCore(join(root, basename(root)), "layout-cas-probe");
  const env = daemonEnv(root, core.socketPath);
  const daemon = runHostDaemon(env, 15_000, false);
  try {
    const origin = await daemon.origin;
    const owner = await localOwnerFetch(env.SIGO_STATE_DIR!, origin);
    const coreId = await resolveCoreId(core.socketPath);
    await expect
      .poll(async () => (await owner("/api/layout", { coreId })).status, { timeout: 10_000 })
      .toBe(200);

    const seed = {
      spaces: [
        {
          id: "sp-main",
          name: "sigo",
          folder: "/repo",
          futureSpace: "keep",
          tabs: [
            {
              id: "tb-1",
              name: "Work",
              root: {
                id: "tb-1",
                type: "row",
                children: [{ id: "p-1", type: "block", content: { terminal: "t7" } }],
              },
            },
          ],
        },
        { id: "sp-note", name: "Notes", folder: "/notes", tabs: [] },
      ],
      futureLayout: { keep: true },
    };

    expect(
      (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed })).result,
    ).toEqual({ version: 1 });

    // Read layout through daemon.
    const readResp = await owner("/api/layout", { coreId });
    expect(readResp.status).toBe(200);
    const initial = versionedLayoutSchema.parse(await readResp.json());
    expect(initial.version).toBe(1);

    // Reorder spaces -> version advances to 2 and unknown fields survive.
    const reorderResp = await owner(
      "/api/layout/edit",
      layoutEditSchema.parse({
        coreId,
        version: 1,
        intent: { kind: "reorder-spaces", order: ["sp-note", "sp-main"] },
      }),
    );
    expect(reorderResp.status).toBe(200);
    const reordered = layoutReceiptSchema.parse(await reorderResp.json());
    expect(reordered.obsolete).toBe(false);
    expect(reordered.snapshot.version).toBe(2);
    expect(reordered.snapshot.value?.spaces.map((s) => s.id)).toEqual(["sp-note", "sp-main"]);
    expect(reordered.snapshot.value).toMatchObject({ futureLayout: { keep: true } });

    // Same order again -> noop, version stays 2.
    const noopResp = await owner(
      "/api/layout/edit",
      layoutEditSchema.parse({
        coreId,
        version: 2,
        intent: { kind: "reorder-spaces", order: ["sp-note", "sp-main"] },
      }),
    );
    expect(noopResp.status).toBe(200);
    expect(layoutReceiptSchema.parse(await noopResp.json()).snapshot.version).toBe(2);

    // External writer advances version to 3 directly on core.
    const docBefore = (await layoutRpc(core.socketPath, "doc.get")).result as {
      version: number;
      value: { spaces: { id: string; name?: string }[] };
    };
    const modified = structuredClone(docBefore.value);
    modified.spaces[1]!.name = "External Rename";
    expect(
      (await layoutRpc(core.socketPath, "doc.set", { version: 2, value: modified })).result,
    ).toEqual({ version: 3 });

    // Stale version 2 edit is rejected with 409 + latest snapshot (version 3), without overwriting.
    const staleResp = await owner(
      "/api/layout/edit",
      layoutEditSchema.parse({
        coreId,
        version: 2,
        intent: { kind: "close-tab", spaceId: "sp-main", tabId: "tb-1" },
      }),
    );
    expect(staleResp.status).toBe(409);
    const conflict = versionedLayoutSchema.parse(await staleResp.json());
    expect(conflict.version).toBe(3);
    expect(conflict.value?.spaces.find((s) => s.id === "sp-main")?.name).toBe("External Rename");
    expect(conflict.value?.spaces.find((s) => s.id === "sp-main")?.tabs).toHaveLength(1);
  } finally {
    await cleanUp(
      () => daemon.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
