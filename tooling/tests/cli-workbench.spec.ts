import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

const hc = process.env.SIGO_TEST_HC;
const listedTerminal = z.object({
  name: z.string(),
  title: z.string(),
  address: z.string(),
  target: z.string().nullable(),
  selector: z.string(),
});
const terminalList = z.object({ terminals: z.array(listedTerminal) });
const screen = z.object({ text: z.string() });

test("compiled Local owner commands work without an Account and route a real Remote machine", async ({
  page,
}) => {
  test.skip(!hc, "Requires an isolated herdr-core.");
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-workbench-");
  let local: Awaited<ReturnType<typeof startCore>> | undefined;
  let machine: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    const mainCheckout = join(root, "main");
    const linkedCheckout = join(root, "linked");
    mkdirSync(mainCheckout);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: mainCheckout, stdio: "pipe" });
    git("init", "--initial-branch=main");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-m",
      "Seed acceptance worktrees",
    );
    git("worktree", "add", "-b", "linked", linkedCheckout);
    const nested = join(linkedCheckout, "nested");
    mkdirSync(nested);
    local = await startCore(join(root, "local"), "local-probe", undefined, {
      probeCwd: mainCheckout,
    });
    machine = await startCore(join(root, "machine"), "machine-probe");
    const machineHome = dirname(machine.socketPath);
    const entries = {
      HOME: machineHome,
      XDG_RUNTIME_DIR: machineHome,
      XDG_CONFIG_HOME: machineHome,
      XDG_DATA_HOME: machineHome,
      XDG_STATE_HOME: machineHome,
      XDG_CACHE_HOME: machineHome,
      HC_SOCKET: machine.socketPath,
    };
    const script = join(root, "machine.sh");
    writeFileSync(
      script,
      [
        "#!/bin/sh",
        ...Object.entries(entries).map(([key, value]) => `export ${key}="${value}"`),
        'exec /bin/sh -c "$1"',
        "",
      ].join("\n"),
    );
    chmodSync(script, 0o700);
    const localHome = dirname(local.socketPath);
    const env = {
      PATH: process.env.PATH,
      HOME: localHome,
      XDG_RUNTIME_DIR: localHome,
      XDG_CONFIG_HOME: localHome,
      XDG_DATA_HOME: localHome,
      XDG_STATE_HOME: localHome,
      XDG_CACHE_HOME: localHome,
      HC_SOCKET: local.socketPath,
      SIGO_CORE_SOCKETS: "[]",
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_PORT: "0",
    };
    execFileSync(hc!, ["machine", "add", "--via", script, "--name", "box", "--json"], {
      env,
      timeout: 15_000,
    });

    const launch = (title: string) => [
      "python3",
      "-c",
      `import sys, time; print("\\x1b]2;${title}\\x07", end=""); print("${title}  "); print("  second line"); sys.stdout.flush(); time.sleep(60)`,
    ];
    const address = z.object({ address: z.string() });
    const localAddress = address.parse(
      (
        await coreRpc(local.socketPath, "terminal.run", {
          argv: launch("ABCD"),
          cwd: nested,
          name: "local-width",
          no_parent: true,
          no_notify: true,
        })
      ).result,
    ).address;
    const machineAddress = address.parse(
      (
        await coreRpc(machine.socketPath, "terminal.run", {
          argv: launch("界界"),
          name: "machine-width",
          no_parent: true,
          no_notify: true,
        })
      ).result,
    ).address;
    const layout = (id: string, address: string) => ({
      id,
      name: id,
      tabs: [
        {
          id: "tab",
          name: "Shell",
          root: { id: "pane", type: "block", content: { terminal: address } },
        },
      ],
    });
    await layoutRpc(local.socketPath, "doc.set", {
      version: 0,
      value: { spaces: [layout("decoy", "t7"), layout("chosen", localAddress)] },
    });
    await layoutRpc(machine.socketPath, "doc.set", {
      version: 0,
      value: { spaces: [layout("remote-space", machineAddress)] },
    });
    daemon = runHostDaemon(env, 15_000);
    const origin = await daemon.origin;
    const run = (...args: string[]) => runSigoCapture(env, args);
    let rows: z.infer<typeof terminalList>["terminals"] = [];
    await expect
      .poll(() => {
        const listed = run("terminal", "list", "--json");
        expect(listed.code, listed.output).toBe(0);
        rows = terminalList.parse(JSON.parse(listed.stdout)).terminals;
        return rows.map(({ title }) => title);
      })
      .toEqual(expect.arrayContaining(["ABCD", "界界"]));
    const remote = rows.find(({ name }) => name === "machine-width");
    expect(remote).toMatchObject({ target: "box", address: machineAddress });
    const human = run("terminal", "list");
    expect(human.code, human.output).toBe(0);
    const narrowPadding = /^  ABCD( +)\S/m.exec(human.stdout)?.[1];
    const widePadding = /^  界界( +)\S/m.exec(human.stdout)?.[1];
    expect(narrowPadding).toBeTruthy();
    expect(widePadding).toBe(narrowPadding);

    const expected = screen.parse(
      (await coreRpc(machine.socketPath, "terminal.read", { terminal: machineAddress, lines: 0 }))
        .result,
    ).text;
    expect(expected).toContain("界界");
    expect(expected).toContain("\n");
    const viewed = run("terminal", "view", remote!.selector);
    expect(viewed.code, viewed.output).toBe(0);
    expect(viewed.stdout).toBe(expected);
    const localScreen = screen.parse(
      (await coreRpc(local.socketPath, "terminal.read", { terminal: localAddress, lines: 0 }))
        .result,
    ).text;
    if (process.platform === "darwin" || process.platform === "linux") {
      const opener = join(root, process.platform === "darwin" ? "open" : "xdg-open");
      const launch = join(root, "browser-url");
      writeFileSync(opener, '#!/bin/sh\nprintf "%s" "$1" > "$SIGO_TEST_BROWSER_URL"\n', {
        mode: 0o700,
      });
      const browserEnv = {
        ...env,
        PATH: root + ":" + env.PATH,
        SIGO_TEST_BROWSER_URL: launch,
      };
      const target = rows.find(({ title }) => title === "ABCD");
      const opened = runSigoCapture(browserEnv, [
        "terminal",
        "view",
        target!.selector,
        "--web",
        "--json",
      ]);
      expect(opened.code, opened.output).toBe(0);
      const link = z
        .object({ type: z.literal("web_open"), url: z.url() })
        .parse(JSON.parse(opened.stdout));
      const url = new URL(link.url);
      expect(url.origin).toBe(origin);
      expect(url.pathname).toMatch(new RegExp("/terminals/[^/]+/" + localAddress + "$"));
      expect(url.searchParams.has("token")).toBe(false);
      expect(url.hash).toBe("");
      const handoff = new URL(readFileSync(launch, "utf8"));
      expect(handoff.search).toBe(url.search);
      expect(handoff.hash).toMatch(/^#local-owner=/);
      await page.goto(handoff.href);
      await expect(page.locator('[data-scene-space="chosen"]:not([hidden])')).toBeVisible();
      await expect(page).not.toHaveURL(/local-owner=/);
    }
    const inherited = {
      ...env,
      HC_TERMINAL_SOCKET: local.socketPath,
      HC_TERMINAL_ID: localAddress,
    };
    const inferred = runSigoCapture(inherited, ["terminal", "view"]);
    expect(inferred.code, inferred.output).toBe(0);
    expect(inferred.stdout).toBe(localScreen);

    const selected = execFileSync(compiledSigo(), ["space", "open", "--print", "--json"], {
      env,
      cwd: nested,
      encoding: "utf8",
      timeout: 15_000,
    });
    const url = new URL(z.object({ url: z.string() }).parse(JSON.parse(selected)).url);
    expect(url.origin).toBe(origin);
    expect(url.searchParams.get("space")).toBe("chosen");
    await page.goto(url.href);
    await expect(page.locator('[data-scene-space="chosen"]:not([hidden])')).toBeVisible();
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => local?.stop(),
      () => machine?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
