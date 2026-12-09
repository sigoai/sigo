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
      // Electron injects keyDown and character insertion as separate events.
      const printsCharacter = code.length === 1 && mods.every((modifier) => modifier === "shift");
      const character = mods.includes("shift") ? code.toUpperCase() : code.toLowerCase();
      for (let index = 0; index <= repeats; index++) {
        const modifiers = index === 0 ? mods : [...mods, "isautorepeat" as const];
        contents.sendInputEvent({ type: "keyDown", keyCode: code, modifiers });
        if (printsCharacter) {
          contents.sendInputEvent({ type: "char", keyCode: character, modifiers });
        }
      }
      contents.sendInputEvent({ type: "keyUp", keyCode: code, modifiers: mods });
    },
    [keyCode, modifiers, repeat] as const,
  );
}
