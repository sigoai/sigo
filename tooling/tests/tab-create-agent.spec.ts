import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { installApiProbe } from "./api-probe.ts";
import { cleanUp, coreRpc, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

async function readSpaces(socket: string, on = {}) {
  const pane = z.object({ id: z.string(), content: z.object({ terminal: z.string() }) });
  const tab = z.object({ id: z.string(), root: z.object({ children: z.array(pane) }) });
  const space = z.object({ id: z.string(), tabs: z.array(tab) });
  const snapshot = z.object({ value: z.object({ spaces: z.array(space) }).nullable() });
  return snapshot.parse((await layoutRpc(socket, "doc.get", on)).result).value?.spaces;
}

test("Create menu checks and starts agents in the focused cwd on two isolated cores", async ({
  page,
}) => {
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires two isolated herdr-core instances.");
  if (!hc) return;
  const root = realpathSync(mkdtempSync("/tmp/s442-"));
  const host = join(root, "host");
  const remote = join(root, "remote");
  const hostShell = join(root, "host-login");
  const remoteShell = join(root, "remote-login");
  const path = `${dirname(hc)}:${process.env.PATH ?? ""}`;
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  for (const { marker, shell, programs } of [
    { marker: "host", shell: hostShell, programs: ["claude", "opencode"] },
    { marker: "remote", shell: remoteShell, programs: ["codex", "agy"] },
  ]) {
    const bin = join(root, marker + "-bin");
    mkdirSync(bin);
    writeFileSync(
      shell,
      `#!/bin/sh
if [ "$#" -eq 0 ] || { [ "$#" -eq 1 ] && [ "$1" = -l ]; }; then
  printf '%s\n%s\n' ${quote(marker)} "$PWD" > ${quote(join(root, "default-shell.log"))}
  exec /bin/sleep 60
fi
[ "$1" = -l ] || exit 2
shift
export MARKER=${quote(marker)}
if [ ! -t 0 ] && [ ! -t 1 ] && [ ! -t 2 ]; then
  export PATH=${quote(bin)}
fi
exec /bin/sh "$@"
`,
      { mode: 0o700 },
    );
    for (const program of programs)
      writeFileSync(
        join(bin, program),
        `#!/bin/sh
[ -t 0 ] && [ -t 1 ] && [ -t 2 ] || exit 3
printf '%s\n%s\n' "$MARKER" "$PWD" > ${quote(join(root, program + ".log"))}
exec /bin/sleep 60
`,
        { mode: 0o700 },
      );
  }
  // This computer's agents come from Host daemon's host runtime discovery (ADR-0057), in the login shell of Host daemon's
  // HOME (`root`): its profiles put only the host agents on PATH, so agents installed on this machine never count.
  for (const profile of [".zprofile", ".bash_profile", ".profile"])
    writeFileSync(
      join(root, profile),
      `export PATH=${quote(join(root, "host-bin"))}:/usr/bin:/bin\n`,
    );
  let source: Awaited<ReturnType<typeof startCore>> | undefined;
  let destination: Awaited<ReturnType<typeof startCore>> | undefined;
  let workbench: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    source = await startCore(host, "host-source", undefined, { loginShell: hostShell });
    destination = await startCore(remote, "remote-source", undefined, { loginShell: remoteShell });
    function coreEnv(coreRoot: string, shell: string) {
      return {
        PATH: path,
        SHELL: shell,
        HOME: coreRoot,
        HC_SOCKET: join(coreRoot, "core.sock"),
        HC_SESSION: coreRoot === host ? "host" : "remote",
        XDG_RUNTIME_DIR: coreRoot,
        XDG_CONFIG_HOME: coreRoot,
        XDG_STATE_HOME: coreRoot,
        XDG_DATA_HOME: coreRoot,
        XDG_CACHE_HOME: coreRoot,
      };
    }
    const via = join(root, "via");
    const remoteEnv = Object.entries(coreEnv(remote, remoteShell))
      .map(([key, value]) => quote(`${key}=${value}`))
      .join(" ");
    writeFileSync(via, `#!/bin/sh\nexec /usr/bin/env -i ${remoteEnv} /bin/sh -c "$1"\n`, {
      mode: 0o700,
    });
    execFileSync(hc, ["machine", "add", "--temp", "--via", via, "--name", "remote"], {
      env: coreEnv(host, hostShell),
      cwd: host,
      timeout: 20_000,
    });

    const socket = source.socketPath;
    for (const target of [
      { name: "Host Space", root: host, on: {} },
      { name: "Remote Space", root: remote, on: { on: "remote" } },
    ]) {
      const cwd = join(target.root, "focused");
      mkdirSync(cwd);
      const terminal = await coreRpc(socket, "terminal.run", {
        ...target.on,
        argv: ["/bin/sleep", "60"],
        cwd,
        no_parent: true,
        no_notify: true,
      });
      const address = z.object({ address: z.string() }).parse(terminal.result).address;
      const terminalAddress = address.split("/").at(-1);
      expect(
        (
          await layoutRpc(socket, "doc.set", {
            ...target.on,
            version: 0,
            value: {
              spaces: [
                {
                  id: "space",
                  name: target.name,
                  folder: target.root,
                  tabs: [
                    {
                      id: "tab",
                      name: "Source",
                      root: {
                        id: "tab",
                        type: "row",
                        children: [
                          {
                            id: "pane",
                            type: "block",
                            content: { terminal: terminalAddress },
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          })
        ).result,
      ).toBeTruthy();
    }
    workbench = await startLocalEnvironment({ root, coreSocket: socket });
    await workbench.signIn(page);
    await page.goto(workbench.href);
    const create = page.getByRole("button", { name: "Create", exact: true });
    const group = page.getByRole("group", { name: "Start an agent" });
    const agentMarks = [
      { name: "Claude Code", id: "claude" },
      { name: "Codex", id: "codex" },
      { name: "OpenCode", id: "opencode" },
      { name: "Antigravity", id: "antigravity" },
    ];

    for (const target of [
      {
        name: "Host Space",
        marker: "host",
        cwd: join(host, "focused"),
        missing: "Codex",
        available: ["Claude Code", "OpenCode"],
        programs: ["claude", "opencode"],
      },
      {
        name: "Remote Space",
        marker: "remote",
        cwd: join(remote, "focused"),
        missing: "Claude Code",
        available: ["Codex", "Antigravity"],
        programs: ["codex", "agy"],
      },
    ]) {
      const spaceRow = page.getByRole("button", { name: target.name });
      await spaceRow.click();
      await expect(spaceRow).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("tab", { name: "Source", exact: true })).toBeVisible();
      await create.click();
      await expect(group).toBeVisible();
      await expect(group.getByRole("menuitem").first()).toHaveText(target.available[0]!);
      const missing = group.getByRole("menuitem", { name: `${target.missing} Not installed` });
      await expect(missing).toHaveAttribute("aria-disabled", "true");
      for (const { name, id } of agentMarks) {
        const row = group.getByRole("menuitem", { name });
        await expect(row.locator(`[data-agent="${id}"] svg[aria-hidden="true"]`)).toBeVisible();
      }
      await page.screenshot({ path: join(evidenceDir("SIGO-442"), `menu-${target.marker}.png`) });
      await page.keyboard.press("Escape");
      const on = target.marker === "host" ? {} : { on: "remote" };
      for (const [index, name] of target.available.entries()) {
        await create.click();
        await group.getByRole("menuitem", { name, exact: true }).click();
        const agent = target.programs[index];
        const log = join(root, agent + ".log");
        await expect
          .poll(() => (existsSync(log) ? readFileSync(log, "utf8") : undefined))
          .toBe(`${target.marker}\n${target.cwd}\n`);
        await expect
          .poll(async () => (await readSpaces(socket, on))?.[0]?.tabs.length)
          .toBe(index + 2);
        const spaces = await readSpaces(socket, on);
        const tab = spaces?.[0]?.tabs[index + 1];
        const pane = tab?.root.children[0];
        if (!tab || !pane) throw new Error("Missing new agent tab or pane");
        await expect(page.locator(`[data-workbench-tab="${tab.id}"]`)).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await expect
          .poll(() =>
            page
              .locator(`[data-layout-pane="${pane.id}"]`)
              .evaluate((element) => element.contains(document.activeElement)),
          )
          .toBe(true);
      }
    }
    const hostSpaces = await readSpaces(socket);
    const remoteSpaces = await readSpaces(socket, { on: "remote" });
    expect(hostSpaces).toHaveLength(1);
    expect(remoteSpaces).toHaveLength(1);
    expect(hostSpaces?.[0]?.tabs).toHaveLength(3);
    expect(remoteSpaces?.[0]?.tabs).toHaveLength(3);

    await create.click();
    await page.getByRole("menuitem", { name: "New Space", exact: true }).click();
    const shellLog = join(root, "default-shell.log");
    await expect
      .poll(() => (existsSync(shellLog) ? readFileSync(shellLog, "utf8") : undefined))
      .toBe(`remote\n${join(remote, "focused")}\n`);
    await expect.poll(async () => (await readSpaces(socket, { on: "remote" }))?.length).toBe(2);
    expect(await readSpaces(socket)).toHaveLength(1);
  } finally {
    await cleanUp(
      () => workbench?.dispose(),
      () => source?.stop(),
      () => destination?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("Create menu keeps keyboard focus during checks and keeps the last known agents after a probe timeout", async ({
  page,
}) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "Uses controlled core probe replies.");
  const root = mkdtempSync("/tmp/s442-fixture-");
  const availabilityPath = "/api/layout/agent-availability";
  let timedOut = false;
  function space(id: string, name: string, cwd: string) {
    return {
      id,
      name,
      folder: cwd,
      tabs: [
        {
          id: "source",
          name: "Source",
          root: {
            id: "source",
            type: "row",
            children: [
              {
                id: "pane",
                type: "block",
                content: { terminal: "t7" },
              },
            ],
          },
        },
      ],
    };
  }
  const cwd = "/remote/focused";
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let workbench: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    core = await startCore(join(root, "core"), "local-probe", undefined, {
      machines: [
        {
          id: "remote-core",
          name: "remote",
          terminals: [{ address: "t7", name: "remote-probe", cwd }],
          document: {
            version: 1,
            value: { spaces: [space("remote-space", "Remote Space", cwd)] },
          },
          exec({ argv }) {
            if (argv[0] === "test") return { code: 0 };
            if (argv[0] === "printenv") return { code: 0, stdout: "/remote" };
            if (argv[0] !== "/bin/sh") return { code: 1 };
            return {
              code: 0,
              timedOut,
              stdout: [
                "Shell startup output",
                "sigo-host-runtime:codex\t/remote/bin/codex\tsign_in_required\tcodex-cli 1.0",
                "sigo-host-runtime:antigravity\t/remote/bin/agy\tready\t1.5.27",
              ].join("\n"),
            };
          },
        },
      ],
    });
    const { socketPath: socket } = core;
    expect(
      (
        await layoutRpc(socket, "doc.set", {
          version: 0,
          value: { spaces: [space("host-space", "Host Space", root)] },
        })
      ).result,
    ).toEqual({ version: 1 });
    await page.route(`**${availabilityPath}`, (route) => {
      if (route.request().postDataJSON().coreId !== "local-probe") return route.fallback();
      return route.fulfill({
        json: {
          claude: "available",
          codex: "missing",
          opencode: "available",
          antigravity: "missing",
        },
      });
    });
    const api = await installApiProbe(page);
    workbench = await startLocalEnvironment({ root, coreSocket: socket });
    await workbench.signIn(page);
    await page.goto(workbench.href);
    const create = page.getByRole("button", { name: "Create", exact: true });
    const group = page.getByRole("group", { name: "Start an agent" });
    const terminal = page.getByRole("menuitem", { name: "Terminal", exact: true });
    await page.getByRole("button", { name: "Host Space", exact: true }).click();

    await api.holdReply(availabilityPath, "local-probe");
    await create.press("Enter");
    await expect(terminal).toBeFocused();
    await expect(group.getByText("Checking…", { exact: true })).toHaveCount(4);
    await expect.poll(api.held).toBe(1);
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await readSpaces(socket))?.[0]?.tabs.length).toBe(2);
    const shellTab = (await readSpaces(socket))?.[0]?.tabs[1];
    if (!shellTab) throw new Error("Missing new shell tab");
    await expect(page.locator(`[data-workbench-tab="${shellTab.id}"]`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(create).toBeEnabled();
    await api.release();

    await api.holdReply(availabilityPath, "local-probe");
    await create.press("Enter");
    await expect.poll(api.held).toBe(1);
    await page.keyboard.press("Escape");
    const remoteSpace = page.getByRole("button", { name: "Remote Space" });
    await remoteSpace.click();
    await expect(remoteSpace).toHaveAttribute("aria-pressed", "true");
    await expect(create).toBeEnabled();
    await api.holdReply(availabilityPath, "remote-core");
    await create.press("Enter");
    await expect(terminal).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: /^New Scratch Terminal/ })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    const claude = group.getByRole("menuitem", { name: /^Claude Code/ });
    await expect(claude).toBeFocused();
    await expect.poll(api.held).toBe(2);
    await api.release();

    await expect(group.getByRole("menuitem")).toHaveText([
      "Codex",
      "Antigravity",
      "Claude CodeNot installed",
      "OpenCodeNot installed",
    ]);
    await expect(claude).toBeFocused();
    await expect(claude).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Enter");
    await expect(group).toBeVisible();
    expect((await readSpaces(socket, { on: "remote" }))?.[0]?.tabs).toHaveLength(1);
    await page.keyboard.press("Escape");

    // A probe that times out keeps the remote machine's last known agents instead of none.
    timedOut = true;
    await create.press("Enter");
    await expect(group.getByRole("menuitem")).toHaveText([
      "Codex",
      "Antigravity",
      "Claude CodeNot installed",
      "OpenCodeNot installed",
    ]);
    const codex = group.getByRole("menuitem", { name: "Codex", exact: true });
    await expect(codex).toBeEnabled();
    await codex.press("Enter");
    await expect
      .poll(async () => (await readSpaces(socket, { on: "remote" }))?.[0]?.tabs.length)
      .toBe(2);
    const address = (await readSpaces(socket, { on: "remote" }))?.[0]?.tabs[1]?.root.children[0]
      ?.content.terminal;
    expect(address).toBeDefined();
    expect(await coreRpc(socket, "terminal.get", { terminal: `remote/${address}` })).toMatchObject({
      result: {
        state: "live",
        cwd,
        argv: ["/bin/sh", "-c", expect.any(String), "sigo-agent", expect.stringContaining("codex")],
      },
    });
  } finally {
    await cleanUp(
      () => workbench?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("Desktop Create menu starts an agent through the local Host daemon @desktop", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC || process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires Electron and an isolated herdr-core.",
  );
  const root = realpathSync(mkdtempSync("/tmp/s442-d-"));
  const coreRoot = join(root, "core");
  const socket = join(coreRoot, "herdr-core", "default.sock");
  const shell = join(root, "login");
  const bin = join(root, "bin");
  const log = join(root, "codex.log");
  mkdirSync(bin);
  writeFileSync(shell, `#!/bin/sh\nexport PATH="${bin}"\nexec /bin/sh "$@"\n`, { mode: 0o700 });
  // Host runtime discovery checks the version and sign-in of the codex its login shell finds; only a launch logs.
  writeFileSync(
    join(bin, "codex"),
    `#!/bin/sh\ncase "$1" in --version|login) exit 0;; esac\nprintf '%s\\n' "$PWD" > "${log}"\nexec /bin/sleep 60\n`,
    { mode: 0o700 },
  );
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(coreRoot, "desktop-agent", socket, { loginShell: shell });
    expect(
      (
        await layoutRpc(socket, "doc.set", {
          version: 0,
          value: {
            spaces: [
              {
                id: "desktop-space",
                name: "Desktop Space",
                folder: root,
                tabs: [
                  {
                    id: "source",
                    name: "Source",
                    root: {
                      id: "source",
                      type: "row",
                      children: [
                        {
                          id: "pane",
                          type: "block",
                          content: { terminal: "t7" },
                        },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        })
      ).result,
    ).toEqual({ version: 1 });
    // Desktop's HOME is `coreRoot`; its login shell profiles put the codex above on PATH.
    for (const profile of [".zprofile", ".bash_profile", ".profile"])
      writeFileSync(join(coreRoot, profile), `export PATH="${bin}:/usr/bin:/bin"\n`);
    app = await launchDesktop(coreRoot, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "Create", exact: true }).press("Enter");
    await page.getByRole("menuitem", { name: "Codex", exact: true }).click();
    await expect
      .poll(() => (existsSync(log) ? readFileSync(log, "utf8") : undefined))
      .toBe(coreRoot + "\n");
    await expect.poll(async () => (await readSpaces(socket))?.[0]?.tabs.length).toBe(2);
    const tab = (await readSpaces(socket))?.[0]?.tabs[1];
    if (!tab) throw new Error("Desktop agent tab was not placed");
    await expect(page.locator(`[data-workbench-tab="${tab.id}"]`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
