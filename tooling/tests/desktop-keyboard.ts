import type { ElectronApplication } from "@playwright/test";

export type Modifier = "meta" | "control" | "shift" | "alt";

/**
 * Send a key via the real keyboard path: through main-process before-input-event to the page.
 * Playwright's page.keyboard uses CDP and enters the renderer directly without passing through the main-process input path.
 * Bring the window to the foreground and focus it before sending: if another window (another test or app) stole OS focus,
 * sendInputEvent still arrives, but renderer focus/blur handling takes a different path.
 */
export async function nativeKey(
  app: ElectronApplication,
  keyCode: string,
  modifiers: Modifier[] = [],
  repeat = 0,
) {
  await app.evaluate(
    ({ BrowserWindow }, [code, mods, repeats]) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      win.show();
      win.focus();
      const contents = win.webContents;
      contents.focus();
      contents.sendInputEvent({ type: "keyDown", keyCode: code, modifiers: mods });
      for (let i = 0; i < repeats; i++) {
        contents.sendInputEvent({
          type: "keyDown",
          keyCode: code,
          modifiers: [...mods, "isautorepeat"],
        });
      }
      contents.sendInputEvent({ type: "keyUp", keyCode: code, modifiers: mods });
    },
    [keyCode, modifiers, repeat] as const,
  );
}
