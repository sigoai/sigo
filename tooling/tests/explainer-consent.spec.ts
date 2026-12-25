import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  DecidePublicationConsentRequest_Choice,
  ExplainerPublicationService,
} from "../../packages/daemon-protocol/src/index.ts";
import { cleanUp, coreRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";
import { connectProtoLocalDaemon } from "./proto-backend/index.ts";

// No client shows this question yet: the browser lost its card with SIGO-1063. This covers what the
// Host daemon keeps, and that the terminal of the agent learns nothing of the question.
test("asks before the first Explainer, and keeps it on this computer without touching the terminal", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires the isolated real herdr-core.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-consent-");
  const core = await startCore(join(root, "core"), "explainer-consent");
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  const draft = join(root, "draft.html");
  const authored = "<!doctype html><h1>终端</h1>";
  const title = "A local Explainer";
  const release = join(root, "publish-now");
  const inputProof = join(root, "input-proof");
  const nativeStatus = join(root, "native-status");
  const agent = join(root, "codex");
  try {
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const state = join(root, "state");
    // A linked Account is sufficient for a local approval; no Service credential is needed to decline.
    {
      using db = new DatabaseSync(join(state, "environment.sqlite"), { timeout: 5000 });
      db.exec(`
        CREATE TABLE IF NOT EXISTS environment (
          singleton INTEGER PRIMARY KEY, id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS account_link (
          singleton INTEGER PRIMARY KEY, service TEXT NOT NULL, account_id TEXT NOT NULL,
          linked_at INTEGER NOT NULL, unlinked_at INTEGER
        );
        INSERT INTO account_link(singleton, service, account_id, linked_at, unlinked_at)
        VALUES (1, 'http://127.0.0.1:1', 'fixture-account', 1, NULL);
      `);
      db.prepare("INSERT OR IGNORE INTO environment VALUES (1, ?)").run(local.environmentId);
    }
    writeFileSync(draft, authored);
    writeFileSync(
      agent,
      `#!/usr/bin/env python3
import os, subprocess, sys, time, tty
from pathlib import Path
tty.setraw(sys.stdin.fileno())
os.write(1, b"\\x1b]7501;state=working:app=codex\\x1b\\\\")
os.write(1, b"Ready to publish\\r\\n")
while not Path(${JSON.stringify(release)}).exists():
    time.sleep(0.05)
env = dict(os.environ)
env["SIGO_STATE_DIR"] = ${JSON.stringify(state)}
env.pop("SIGO_SERVICE_ORIGIN", None)
env.pop("SIGO_TOKEN", None)
code = subprocess.run([${JSON.stringify(compiledSigo())}, "explainer", "publish",
  ${JSON.stringify(draft)}, "--title", ${JSON.stringify(title)}, "--source-note",
  "Based on the isolated consent fixture."], env=env).returncode
Path(${JSON.stringify(nativeStatus)}).write_text(str(code))
Path(${JSON.stringify(inputProof)}).write_text(os.read(sys.stdin.fileno(), 1).hex())
while True:
    time.sleep(1)
`,
      { mode: 0o700 },
    );
    const launched = await coreRpc(core.socketPath, "terminal.run", {
      argv: [agent],
      cwd: root,
      no_parent: true,
    });
    const { address } = z.object({ address: z.string() }).parse(launched.result);
    await seedSinglePaneSpace(core.socketPath, address);
    writeFileSync(release, "");
    await expect
      .poll(() => existsSync(nativeStatus) && readFileSync(nativeStatus, "utf8"))
      .toBe("0");

    const owner = await connectProtoLocalDaemon(state);
    try {
      const { getPublicationConsent, decidePublicationConsent } =
        ExplainerPublicationService.method;
      const pending = async () =>
        (await owner.rpc.unary(getPublicationConsent, {})).pending?.id ?? "";
      await expect.poll(pending).not.toBe("");
      await owner.rpc.unary(decidePublicationConsent, {
        id: await pending(),
        choice: DecidePublicationConsentRequest_Choice.KEEP_ON_COMPUTER,
      });
      await expect.poll(pending).toBe("");
    } finally {
      owner.close();
    }
    expect(existsSync(inputProof), "the terminal got no input").toBe(false);
    expect(readFileSync(draft, "utf8")).toBe(authored);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
