import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { coreRpc, readProbe } from "./core-fixture.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";
import { withComputers } from "./remote-computer-fixture.ts";

const terminals = z.object({
  terminals: z.array(
    z.object({
      selector: z.string(),
      name: z.string(),
      address: z.string(),
      targetId: z.string(),
    }),
  ),
});

test("compiled terminal exec preserves argv, cwd, output and a nonzero command exit", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.setTimeout(120_000);
  await withComputers(async ({ from, run, sourceSocket }) => {
    const listed = run(from, "terminal", "list");
    expect(listed.code, listed.output).toBe(0);
    const terminal = terminals
      .parse(JSON.parse(listed.stdout))
      .terminals.find(({ name }) => name === "source-terminal");
    expect(terminal).toBeDefined();
    const result = run(
      from,
      "terminal",
      "exec",
      terminal!.selector,
      "--",
      "/bin/sh",
      "-c",
      'printf "%s\\n" "$1"; printf "%s\\n" "$2" >&2; pwd -P; exit 23',
      "sigo-probe",
      "中文　測試",
      "--json",
    );
    expect(result.code, result.output).toBe(23);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schemaVersion: 1,
      type: "terminal_exec",
      stdout: expect.stringMatching(/^中文　測試\n.*\/src\n$/u),
      stderr: "--json\n",
      exitCode: 23,
      timedOut: false,
      truncated: false,
    });

    const output = run(
      from,
      "terminal",
      "exec",
      terminal!.selector,
      "--",
      "/usr/bin/awk",
      'BEGIN { for (i = 0; i < 530000; i++) printf "x" }',
    );
    expect(output.code, output.stderr).toBe(0);
    const truncated = z
      .object({ stdout: z.string(), truncated: z.boolean() })
      .parse(JSON.parse(output.stdout));
    expect(truncated).toEqual({ stdout: "x".repeat(512 * 1024), truncated: true });

    const monitor = join(dirname(sourceSocket), "probe.sock");
    const before = (await readProbe(monitor)).keys;
    const sent = run(from, "terminal", "send", terminal!.selector, "--", "--json");
    expect(sent.code, sent.output).toBe(0);
    expect(JSON.parse(sent.stdout)).toMatchObject({ type: "terminal_send" });
    await expect.poll(async () => (await readProbe(monitor)).keys).toBe(before + "2d2d6a736f6e");
  });
});

test("compiled remote Terminal writes check both computers and deliver only the requested bytes", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.setTimeout(120_000);
  await withComputers(
    async ({
      from,
      to,
      id,
      sourceSocket,
      destinationSocket,
      run,
      clientEnv,
      runAsync,
      restartSource,
      restartDestination,
      stopDestination,
    }) => {
      expect(sourceSocket).not.toBe(destinationSocket);
      const pending = run(from, "computer", "connect", id);
      expect(pending.code, pending.output).toBe(6);
      const { pending: requests } = z
        .object({
          pending: z.array(z.object({ deviceId: z.string() })),
        })
        .parse(JSON.parse(run(to, "device", "list").stdout));
      expect(requests).toHaveLength(1);
      expect(run(to, "device", "approve", requests[0]!.deviceId, "--yes").code).toBe(0);

      const listed = run(from, "terminal", "list", "--computer", id);
      expect(listed.code, listed.output).toBe(0);
      const terminal = terminals
        .parse(JSON.parse(listed.stdout))
        .terminals.find(({ name }) => name === "destination-terminal");
      expect(terminal).toBeDefined();

      const probe = (socket: string) => readProbe(join(dirname(socket), "probe.sock"));
      const text = "输入：繁體字　かな🙂";
      const original = (await probe(destinationSocket)).keys;
      const originalSource = (await probe(sourceSocket)).keys;
      const send = () => run(from, "terminal", "send", terminal!.selector, text);
      const exec = () =>
        run(
          from,
          "terminal",
          "exec",
          terminal!.selector,
          "--",
          "/bin/sh",
          "-c",
          'printf "%s\n" "$1"; pwd -P; exit 37',
          "sigo-probe",
          text,
        );
      const raw = () =>
        runSigoCapture(
          clientEnv(from),
          ["--json", "api", "terminalWrite"],
          JSON.stringify({
            scope: "remote",
            computer: id,
            operation: {
              action: "exec",
              reference: {
                environmentId: id,
                coreId: terminal!.targetId,
                address: terminal!.address,
              },
              argv: ["/bin/sh", "-c", 'printf "%s\n" "$1"; pwd -P; exit 37', "sigo-probe", text],
            },
          }),
        );
      const expectDisabled = () => {
        for (const result of [send(), exec(), raw()]) {
          expect(result.code, result.output).toBe(7);
          expect(JSON.parse(result.stdout)).toMatchObject({
            type: "error",
            error: { code: "remote_write_disabled" },
          });
        }
      };

      const disabled = { SIGO_ALLOW_REMOTE_WRITES: "0" };
      await restartSource({ ...from, ...disabled });
      expectDisabled();
      await restartDestination({ ...to, ...disabled });
      await restartSource();
      expectDisabled();
      expect((await probe(destinationSocket)).keys).toBe(original);

      await restartDestination();
      const sent = send();
      expect(sent.code, sent.output).toBe(0);
      expect(JSON.parse(sent.stdout)).toMatchObject({ type: "terminal_send" });
      await expect
        .poll(async () => (await probe(destinationSocket)).keys)
        .toBe(original + Buffer.from(text, "utf8").toString("hex"));
      expect((await probe(sourceSocket)).keys).toBe(originalSource);

      const executed = exec();
      expect(executed.code, executed.output).toBe(37);
      expect(JSON.parse(executed.stdout)).toMatchObject({
        schemaVersion: 1,
        type: "terminal_exec",
        stdout: expect.stringMatching(/^输入：繁體字　かな🙂\n.*\/dst\n$/u),
        stderr: "",
        exitCode: 37,
      });

      const rawExecuted = raw();
      expect(rawExecuted.code, rawExecuted.output).toBe(37);
      const rawResult = z
        .object({
          type: z.literal("api_result"),
          procedure: z.literal("terminalWrite"),
          result: z.object({
            kind: z.literal("executed"),
            stdout: z.base64(),
            exitCode: z.literal(37),
          }),
        })
        .parse(JSON.parse(rawExecuted.stdout));
      expect(Buffer.from(rawResult.result.stdout, "base64").toString("utf8")).toMatch(
        /^输入：繁體字　かな🙂\n.*\/dst\n$/u,
      );

      expect((await probe(destinationSocket)).keys).toBe(
        original + Buffer.from(text, "utf8").toString("hex"),
      );

      const effect = join(dirname(destinationSocket), "unconfirmed-exec");
      const pendingExec = runAsync(
        from,
        "terminal",
        "exec",
        terminal!.selector,
        "--",
        "/bin/sh",
        "-c",
        'printf x >> "$1"; /bin/sleep 10',
        "sigo-probe",
        effect,
      );
      try {
        await expect.poll(() => existsSync(effect)).toBe(true);
        await stopDestination();
        const unconfirmed = await pendingExec.exit;
        expect(unconfirmed.code, unconfirmed.output).toBe(1);
        expect(JSON.parse(unconfirmed.stdout)).toMatchObject({
          type: "error",
          error: { message: "The Terminal write could not be confirmed." },
        });
        expect(readFileSync(effect, "utf8")).toBe("x");
      } finally {
        pendingExec.stop();
        await pendingExec.exit;
      }
      await restartDestination({ ...to, SIGO_ALLOW_REMOTE_WRITES: "1" });

      await coreRpc(destinationSocket, "terminal.kill", { terminal: "t7" });
      await expect
        .poll(async () => {
          const reply = await coreRpc(destinationSocket, "terminal.get", { terminal: "t7" });
          return z.object({ state: z.string() }).safeParse(reply.result).data?.state;
        })
        .toBe("finished");
      await coreRpc(destinationSocket, "terminal.rm", { terminal: "t7" });
      const vanished = send();
      expect(vanished.code, vanished.output).toBe(1);
      expect(JSON.parse(vanished.stdout)).toMatchObject({
        type: "error",
        error: { code: "failed" },
      });

      await stopDestination();
      await expect.poll(() => send().code, { timeout: 20_000 }).toBe(5);
      const offline = exec();
      expect(offline.code, offline.output).toBe(5);
      expect(JSON.parse(offline.stdout)).toMatchObject({
        type: "error",
        error: { code: "computer_offline" },
      });
    },
  );
});
