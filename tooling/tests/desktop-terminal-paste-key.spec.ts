import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, evidenceDir, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";

for (const enhanced of [false, true]) {
  const mode = enhanced ? "kitty" : "legacy";
  test(`Desktop local Ctrl+V writes to real PTY in ${mode} keyboard mode @desktop @image-paste-desktop`, async () => {
    test.skip(
      process.env.SIGO_TEST_DESKTOP !== "1" ||
        !process.env.SIGO_TEST_HC ||
        !["darwin", "linux"].includes(process.platform),
      "需要 macOS 或 Linux 图形会话、Electron 与隔离的真实 core。",
    );
    const root = mkdtempSync("/tmp/cv-");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
    try {
      core = await startCore(
        join(root, "core"),
        "paste-key-probe",
        join(root, "core", "herdr-core", "default.sock"),
        enhanced ? { mode: "keyboard-events" } : {},
      );
      // A pane has no observing banner that changes the viewport height after taking control.
      await seedSinglePaneSpace(core.socketPath);
      const { probe } = core;
      await expect.poll(() => probe().catch(() => undefined)).toBeDefined();
      const initial = await probe();
      app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
      const page = await app.firstWindow();
      const output = page.getByRole("region", { name: "Terminal screen" });
      const input = page.getByRole("textbox", { name: "Terminal input" });
      await output.focus();
      await nativeKey(app, "V", ["control"]);
      await expect(output).toBeFocused();
      await output.click();
      await expect(input).toBeFocused();
      // A normal key completes the initial takeover before we measure the Ctrl+V gesture.
      await nativeKey(app, "X");
      const witness = enhanced ? "\x1b[120u\x1b[120;1:3u" : "x";
      await expect
        .poll(async () => (await probe()).keys)
        .toBe(initial.keys + Buffer.from(witness).toString("hex"));
      const before = await probe();
      expect(before.grid).not.toEqual(initial.grid);
      await nativeKey(app, "V", ["control"]);
      // kitty event-types mode reports both press and release; legacy mode receives only 0x16.
      const expected = enhanced ? "\x1b[118;5u\x1b[118;5:3u" : "\x16";
      await expect
        .poll(async () => (await probe()).keys)
        .toBe(before.keys + Buffer.from(expected).toString("hex"));
      // Pass-through Ctrl+V does not alter PTY dimensions.
      expect((await probe()).grid).toEqual(before.grid);
      await input.dispatchEvent("compositionstart", { data: "" });
      await nativeKey(app, "V", ["control"]);
      await input.dispatchEvent("compositionend", { data: "" });
      // Send one more explicit keystroke to rule out both duplicate writes from the previous gesture and stray writes during composition.
      await nativeKey(app, "V", ["control"]);
      const expectedKeys = before.keys + Buffer.from(expected.repeat(2)).toString("hex");
      await expect.poll(async () => (await probe()).keys).toBe(expectedKeys);
      const after = await probe();
      expect(after.pid).toBe(before.pid);
      // During IME composition the page does not intercept Ctrl+V, so the key goes to the browser default action. On Linux, Ctrl+V is also the system paste shortcut:
      // the terminal rejects this paste and shows a hint banner above the terminal, which reduces PTY rows by a few lines; on macOS, Ctrl+V is not paste, so the screen stays unchanged.
      const composingPaste = page.getByText("Finish IME composition first.");
      if (process.platform === "linux") await expect(composingPaste).toBeVisible();
      else {
        await expect(composingPaste).toHaveCount(0);
        expect(after.grid).toEqual(before.grid);
      }
      writeFileSync(
        join(evidenceDir("SIGO-266"), `desktop-ctrl-v-${mode}.json`),
        JSON.stringify({ platform: process.platform, before, after }, null, 2),
      );
    } finally {
      await cleanUp(
        () => app?.close(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
}

test("Does not pass through Ctrl+V when directory is local but host attached via machine alias @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" ||
      process.platform !== "darwin" ||
      Boolean(process.env.SIGO_TEST_HC),
    "使用 macOS Electron 和两个隔离的 core 协议夹具。",
  );
  const root = mkdtempSync("/tmp/cva-");
  const sockets = join(root, "herdr-core");
  mkdirSync(sockets, { mode: 0o700 });
  let first: Awaited<ReturnType<typeof startCore>> | undefined;
  let second: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const target = "direct-paste-probe";
    first = await startCore(join(root, "first"), "alias-owner", join(sockets, "a.sock"), {
      machines: [
        {
          id: target,
          name: "alias",
          terminals: [{ address: "t7", name: "别名探针" }],
        },
      ],
    });
    second = await startCore(join(root, "second"), target, join(sockets, "b.sock"));
    const { probe } = first;
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: undefined } });
    const page = await app.firstWindow();
    // This name in the sidebar is published only by the second socket, while actual keystrokes go to the first socket.
    await page.getByRole("link", { name: target, exact: true }).click();
    await expect(page).toHaveURL(/\/terminals\/direct-paste-probe\/t7/);
    const output = page.getByRole("region", { name: "Terminal screen" });
    await output.focus();
    await nativeKey(app, "Enter");
    await expect(page.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await nativeKey(app, "X");
    await expect.poll(async () => (await probe()).keys).toBe("78");
    await nativeKey(app, "V", ["control"]);
    await nativeKey(app, "Y");
    await expect.poll(async () => (await probe()).keys).toBe("7879");
    expect((await second.probe()).keys).toBe("");
  } finally {
    await cleanUp(
      () => app?.close(),
      () => first?.stop(),
      () => second?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
