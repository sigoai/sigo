import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { documentEditPath, documentEditSnapshotSchema } from "../../packages/collab/src/schema.ts";
import { startLocalService } from "./account-fixture.ts";
import {
  compiledSigo,
  runHostDaemon,
  runSigoCapture,
  runSigoWithInput,
} from "./host-daemon-fixture.ts";

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(90_000);

async function documentFixture(root: string) {
  const { service } = await startLocalService({
    webOrigin: "https://web.example.test",
    persistRoot: join(root, "service"),
  });
  try {
    const owner = await createTestAccount(await service.d1());
    const headers = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Handbook", key: "HAN", address: "handbook", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const workspace = workspaceSchema.parse(await created.json());
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "CLI Document fixture", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const env = {
      ...process.env,
      HOME: root,
      HC_SOCKET: join(root, "unused-core.sock"),
      SIGO_CORE_SOCKETS: "[]",
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_TOKEN: token,
      SIGO_WORKSPACE: "HAN",
    };
    const document = runSigoCapture(env, ["document", "create", "Field guide", "--json"]);
    expect(document.code, document.output).toBe(0);
    const { id } = z.object({ id: z.uuid() }).parse(JSON.parse(document.stdout));
    const path = documentEditPath(workspace.id, id);
    const read = async () => {
      const snapshot = await service.fetch(path, { headers });
      expect(snapshot.status).toBe(200);
      return documentEditSnapshotSchema.parse(await snapshot.json());
    };
    const save = async (markdown: string) => {
      const { base } = await read();
      const result = await service.fetch(path, {
        headers,
        method: "POST",
        body: JSON.stringify({ base, markdown, decisions: [] }),
      });
      expect(result.status).toBe(200);
    };
    return { service, env, id, path, read, save };
  } catch (error) {
    await service.dispose();
    throw error;
  }
}

function observe(child: ChildProcess) {
  let output = "";
  const collect = (chunk: Buffer) => {
    output += chunk.toString("utf8");
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  return { output: () => output, done: once(child, "exit") };
}

test("compiled Document commands create, list and view Markdown and fail closed on a stdin conflict", async () => {
  const root = mkdtempSync("/tmp/sigo-document-cli-");
  const { service, env, id, path, read, save } = await documentFixture(root);
  let child: ChildProcess | undefined;
  let proxy: ReturnType<typeof createServer> | undefined;
  try {
    const listed = runSigoCapture(env, ["document", "list", "--json"]);
    expect(listed.code, listed.output).toBe(0);
    expect(JSON.parse(listed.stdout)).toMatchObject({ documents: [{ id, title: "Field guide" }] });
    const initialized = runSigoWithInput(
      env,
      "Alpha\n\nBeta",
      "document",
      "edit",
      id,
      "--stdin",
      "--json",
    );
    expect(initialized.code, initialized.output).toBe(0);
    await expect
      .poll(() => runSigoCapture(env, ["document", "view", id]).stdout)
      .toBe("Alpha\n\nBeta\n");

    let delivered!: () => void;
    let failed!: (error: unknown) => void;
    const snapshotDelivered = new Promise<void>((resolve, reject) => {
      delivered = resolve;
      failed = reject;
    });
    proxy = createServer(async (incoming, outgoing) => {
      try {
        const proxyPath = incoming.url ?? "/";
        const headers = Object.fromEntries(
          Object.entries(incoming.headers).flatMap(([key, value]) =>
            typeof value === "string" ? [[key, value]] : [],
          ),
        );
        const chunks: Buffer[] = [];
        for await (const chunk of incoming) if (Buffer.isBuffer(chunk)) chunks.push(chunk);
        const response = await service.fetch(proxyPath, {
          headers,
          ...(incoming.method && { method: incoming.method }),
          ...(chunks.length && { body: Buffer.concat(chunks).toString("utf8") }),
        });
        const bytes = Buffer.from(await response.arrayBuffer());
        outgoing.writeHead(response.status, {
          "Content-Type": response.headers.get("Content-Type") ?? "application/json",
        });
        outgoing.end(bytes);
        if (incoming.method === "GET" && proxyPath === path && response.ok) delivered();
      } catch (error) {
        failed(error);
        outgoing.writeHead(500).end();
      }
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const address = proxy.address();
    if (typeof address !== "object" || !address) throw new Error("Expected a test proxy address.");
    child = spawn(compiledSigo(), ["document", "edit", id, "--stdin", "--json"], {
      env: { ...env, SIGO_SERVICE_ORIGIN: `http://127.0.0.1:${address.port}` },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const observed = observe(child);
    await Promise.race([
      snapshotDelivered,
      observed.done.then(() => {
        throw new Error(observed.output());
      }),
    ]);
    await save("Live Alpha\n\nBeta");
    child.stdin?.end("Draft Alpha\n\nDraft Beta");
    const [code] = await observed.done;
    expect(code, observed.output()).toBe(8);
    expect(JSON.parse(observed.output())).toMatchObject({ error: { code: "document_conflict" } });
    expect((await read()).markdown).toBe("Live Alpha\n\nBeta");
  } finally {
    child?.kill();
    proxy?.close();
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("compiled Document create remains visible through the local outbox while offline", async () => {
  const root = mkdtempSync("/tmp/sigo-document-replica-");
  const { service, env, save } = await documentFixture(root);
  const daemon = runHostDaemon(env, 20_000);
  try {
    await daemon.origin;
    await save("Cached handbook");
    await expect
      .poll(() => runSigoCapture(env, ["document", "view", "Field guide"]).stdout, {
        timeout: 15_000,
      })
      .toBe("Cached handbook\n");
    await service.restart(async () => {
      const queued = runSigoCapture(env, [
        "document",
        "create",
        "Offline draft",
        "--no-wait",
        "--json",
      ]);
      expect(queued.code, queued.output).toBe(0);
      expect(JSON.parse(queued.stdout)).toMatchObject({ queued: true });
      const list = runSigoCapture(env, ["document", "list", "--json"]);
      expect(list.code, list.output).toBe(0);
      expect(JSON.parse(list.stdout)).toMatchObject({
        documents: expect.arrayContaining([expect.objectContaining({ title: "Offline draft" })]),
      });
    });
    const remote = { ...env, SIGO_STATE_DIR: join(root, "remote") };
    await expect
      .poll(() => runSigoCapture(remote, ["document", "list"]).stdout, {
        timeout: 15_000,
      })
      .toContain("Offline draft");
  } finally {
    await daemon.stop();
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

const ptyDriver = `
import errno
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios

pid, master = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 120, 0, 0))
    os.execv(sys.argv[1], sys.argv[1:])

def stop(_signum, _frame):
    try:
        os.killpg(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass

signal.signal(signal.SIGTERM, stop)
inputs = [master, 0]
while True:
    ready, _, _ = select.select(inputs, [], [])
    for fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError as error:
            if fd != master or error.errno != errno.EIO:
                raise
            data = b""
        if fd == master:
            if not data:
                _, status = os.waitpid(pid, 0)
                sys.exit(os.waitstatus_to_exitcode(status))
            os.write(1, data)
        elif data:
            os.write(master, data)
        else:
            inputs.remove(fd)
`;

test("compiled Document editor offers Keep mine and Keep theirs on a terminal", async () => {
  test.skip(
    spawnSync("python3", ["-c", "import pty"]).status !== 0,
    "Requires Python with pseudo-terminal support.",
  );
  const root = mkdtempSync("/tmp/sigo-document-editor-");
  const { service, env, id, read, save } = await documentFixture(root);
  let child: ChildProcess | undefined;
  try {
    await save("Alpha\n\nBeta");
    const opened = join(root, "opened");
    const resume = join(root, "resume");
    const editor = join(root, "edit.sh");
    writeFileSync(
      editor,
      [
        "#!/bin/sh",
        "printf '%s\\n' 'Draft Alpha' '' 'Draft Beta' > \"$1\"",
        'touch "$SIGO_TEST_DOCUMENT_OPENED"',
        'while [ ! -f "$SIGO_TEST_DOCUMENT_RESUME" ]; do sleep 0.05; done',
        "",
      ].join("\n"),
      { mode: 0o700 },
    );
    const args = [compiledSigo(), "document", "edit", id];
    child = spawn("python3", ["-c", ptyDriver, ...args], {
      env: {
        ...env,
        TERM: "xterm-256color",
        EDITOR: editor,
        SIGO_TEST_DOCUMENT_OPENED: opened,
        SIGO_TEST_DOCUMENT_RESUME: resume,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const observed = observe(child);
    await expect.poll(() => existsSync(opened), { timeout: 15_000 }).toBe(true);
    await save("Live Alpha\n\nBeta");
    writeFileSync(resume, "");
    await expect.poll(observed.output, { timeout: 15_000 }).toContain("Keep mine");
    await expect.poll(observed.output, { timeout: 15_000 }).toContain("Keep theirs");
    child.stdin?.write(Buffer.from([27, 91, 66, 13]));
    const [code] = await observed.done;
    expect(code, observed.output()).toBe(0);
    expect((await read()).markdown).toBe("Live Alpha\n\nDraft Beta");
  } finally {
    child?.kill();
    await service.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
