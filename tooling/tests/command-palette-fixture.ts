// Command palette fixture: isolated core probe, Space seeding, palette helpers, and native key sequences.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";

import { layoutRpc } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";

const hc = process.env.SIGO_TEST_HC;

export const PROBE = String.raw`
import sys
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
for line in sys.stdin:
    command = line.strip()
    if command == 'b': report('state=blocked:kind=question')
    elif command == 'w': report('state=working')
    elif command == 'q': sys.exit(0)
`;

export function isolatedCore(root: string, socket: string) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: root, encoding: "utf8", timeout: 15_000 });
  writeFileSync(join(root, "probe.py"), PROBE);
  return {
    core,
    start() {
      core("server", "start");
      const probe = JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "palette-agent",
          "python3",
          "-u",
          join(root, "probe.py"),
        ),
      ) as { address: string };
      const shell = JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          "palette-shell",
          "/bin/sleep",
          "120",
        ),
      ) as { address: string };
      return { agent: probe.address, shell: shell.address };
    },
    report(address: string, command: string) {
      core("keys", address, command, "enter");
    },
    stop() {
      core("server", "stop");
    },
  };
}

export function space(id: string, name: string, terminal: string, tabName = "Main") {
  return {
    id,
    name,
    folder: "",
    tabs: [
      {
        id: `tb-${id}`,
        name: tabName,
        root: {
          type: "row",
          id: `tb-${id}`,
          children: [{ id: `p-${id}`, type: "block", content: { terminal } }],
        },
      },
    ],
  };
}

export async function writeSpaces(socketPath: string, spaces: object[]) {
  const read = await layoutRpc(socketPath, "doc.get");
  const version = (read.result as { version: number }).version;
  const reply = await layoutRpc(socketPath, "doc.set", { version, value: { spaces } });
  expect(reply.result).toEqual({ version: version + 1 });
}

export const paletteOf = (page: Page) => page.getByRole("dialog", { name: "Command palette" });

export async function openPalette(page: Page) {
  await page
    .getByRole("complementary", { name: "Sidebar" })
    .getByRole("button", { name: "Jump to terminal or Space" })
    .click();
  const palette = paletteOf(page);
  await expect(palette).toBeVisible();
  return palette;
}

export async function searchPalette(page: Page, query: string) {
  const palette = await openPalette(page);
  await palette.getByPlaceholder("Search or run a command").fill(query);
  return palette;
}

export async function expectModalAxe(page: Page, selector: string) {
  const violations = await page.evaluate(async (target) => {
    const { axe } = window as typeof window & {
      axe: { run(context: string, options: unknown): Promise<{ violations: unknown[] }> };
    };
    const { violations } = await axe.run(target, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return violations;
  }, selector);
  expect(violations).toEqual([]);
}

export type NativeKeyEvent = readonly [
  type: "keyDown" | "keyUp",
  keyCode: string,
  ...modifiers: string[],
];

/** Raw native key events through the main-process input path, so Cmd can stay held across presses. */
export async function nativeKeys(
  app: Awaited<ReturnType<typeof launchDesktop>>,
  events: readonly NativeKeyEvent[],
) {
  await app.evaluate(({ BrowserWindow }, sequence) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.show();
    win.focus();
    win.webContents.focus();
    for (const [type, keyCode, ...modifiers] of sequence)
      win.webContents.sendInputEvent({
        type,
        keyCode,
        modifiers: modifiers as NonNullable<Electron.KeyboardInputEvent["modifiers"]>,
      });
  }, events);
}

export const CMD_DOWN: NativeKeyEvent = ["keyDown", "Meta", "meta"];
export const CMD_UP: NativeKeyEvent = ["keyUp", "Meta"];
export const P_DOWN: NativeKeyEvent = ["keyDown", "P", "meta"];
export const P_REPEAT: NativeKeyEvent = ["keyDown", "P", "meta", "isautorepeat"];
