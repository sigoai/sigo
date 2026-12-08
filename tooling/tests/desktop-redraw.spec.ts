import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey, type Modifier } from "./desktop-keyboard.ts";

// Append one line with current cols x rows on each SIGWINCH to count actual size changes received by the process.
const WINCH_COUNTER = `
import os, signal, sys
log = sys.argv[1]
def on_winch(_s, _f):
    cols, rows = os.get_terminal_size(0)
    with open(log, "a") as f:
        f.write(f"{cols}x{rows}\\n")
signal.signal(signal.SIGWINCH, on_winch)
print("ready", flush=True)
while True:
    signal.pause()
`;

test("desktop redraw shortcut triggers one row-shrink and restore SIGWINCH cycle @desktop", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC || process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires an Electron graphical session and isolated hc.",
  );
  const temp = mkdtempSync("/tmp/sk-redraw-");
  const root = join(temp, "core");
  const socket = join(root, "herdr-core", "default.sock");
  const log = join(temp, "winch.log");
  const mods: Modifier[] = process.platform === "darwin" ? ["meta"] : ["control", "shift"];
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(root, "redraw-probe", socket);
    const run = await coreRpc(socket, "terminal.run", {
      argv: ["python3", "-c", WINCH_COUNTER, log],
      cwd: root,
      no_parent: true,
      no_notify: true,
    });
    const { address } = z.object({ address: z.string() }).parse(run.result);
    expect(
      (
        await layoutRpc(socket, "doc.set", {
          version: 0,
          value: {
            spaces: [
              {
                id: "sp-redraw",
                name: "Redraw",
                folder: "",
                tabs: [
                  {
                    id: "tb-redraw",
                    name: "Main",
                    root: {
                      id: "tb-redraw",
                      type: "row",
                      children: [{ id: "p-redraw", type: "block", content: { terminal: address } }],
                    },
                  },
                ],
              },
            ],
          },
        })
      ).result,
    ).toEqual({ version: 1 });

    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    const output = page.getByRole("region", { name: "Terminal screen" });
    await expect(output).toHaveCount(1);
    await output.focus();
    const lines = () => {
      try {
        return readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
      } catch {
        // Process has not received any size change yet, so the log file does not exist yet.
        return [];
      }
    };
    // Opening takes control (ADR-0016): wait for this pane's size to settle and the menu item to enable before pressing keys.
    await expect.poll(() => lines().length).toBeGreaterThan(0);
    await expect
      .poll(() =>
        app!.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("redraw-terminal")?.enabled,
        ),
      )
      .toBe(true);
    const settled = lines().at(-1);
    const [cols, rows] = (settled ?? "").split("x").map(Number);
    expect(cols).toBeGreaterThan(0);
    expect(rows).toBeGreaterThan(1);
    const before = lines().length;

    await nativeKey(app, "R", mods);

    await expect.poll(() => lines().slice(before)).toEqual([`${cols}x${rows! - 1}`, settled]);
    // Redraw sends no extra resize and does not restart the process.
    await page.waitForTimeout(500);
    expect(lines().slice(before)).toHaveLength(2);
    await expect(
      page.getByText("Type in this terminal first to take control before redrawing."),
    ).toHaveCount(0);
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});
