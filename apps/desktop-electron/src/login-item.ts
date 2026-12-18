import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { app } from "electron";
import { z } from "zod";

// "Launch Sigo in background at login": owned by Desktop, invisible to Host daemon (ADR-0006).
// Before the user touches the toggle, it follows Account sign-in state (on at sign-in, off at
// sign-out); once changed by the user, only the user's choice in userData/login-item.json applies.

/** Flag passed when launched as a login item: Windows and Linux use it to detect login launch; macOS also checks wasOpenedAtLogin. */
export const HIDDEN_LAUNCH_FLAG = "--hidden";

const choiceSchema = z.object({ openAtLogin: z.boolean() });

export type LoginItemState = z.infer<typeof choiceSchema>;

/** Whether this launch was triggered at system login: if so, skip opening a window and run Host daemon in the background only. */
export function launchedAtLogin(argv: readonly string[]): boolean {
  if (argv.includes(HIDDEN_LAUNCH_FLAG)) return true;
  if (process.platform !== "darwin") return false;
  return app.getLoginItemSettings().wasOpenedAtLogin;
}

/** Unpackaged launches pass the Electron executable plus app directory; packaged builds pass only the executable. */
function launchCommand(): string[] {
  return process.defaultApp && process.argv[1]
    ? [process.execPath, resolve(process.argv[1])]
    : [process.execPath];
}

// On Linux, Electron does not provide login items: write a .desktop file per XDG autostart spec.
function autostartFile() {
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(config, "autostart", "sigo.desktop");
}

/** Escapes an Exec key argument: first apply quote escaping, then escape backslashes per string value rules, and write `%` as `%%`. */
function desktopEntryArgument(value: string) {
  const quoted = `"${value.replaceAll(/["`$\\]/g, (character) => `\\${character}`)}"`;
  return quoted.replaceAll("\\", "\\\\").replaceAll("%", "%%");
}

/** Windows requires matching path and args when reading/writing login items; macOS ignores them. */
function windowsTarget() {
  const [path, ...args] = launchCommand();
  return { path: path ?? process.execPath, args: [...args, HIDDEN_LAUNCH_FLAG] };
}

function readSystem(): boolean {
  if (process.platform === "linux") return existsSync(autostartFile());
  return app.getLoginItemSettings(windowsTarget()).openAtLogin;
}

function writeSystem(openAtLogin: boolean) {
  if (process.platform !== "linux") {
    // macOS detects login launch via wasOpenedAtLogin; Windows relies on HIDDEN_LAUNCH_FLAG in args.
    app.setLoginItemSettings({ openAtLogin, ...windowsTarget() });
    return;
  }
  const file = autostartFile();
  if (!openAtLogin) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const exec = [...launchCommand(), HIDDEN_LAUNCH_FLAG].map(desktopEntryArgument).join(" ");
  writeFileSync(
    file,
    `[Desktop Entry]\nType=Application\nName=Sigo\nExec=${exec}\nX-GNOME-Autostart-enabled=true\n`,
  );
}

export interface LoginItemOptions {
  /** Called when the toggle changes automatically (following Account state) so the window can refresh. */
  onChange(): void;
}

export class LoginItem {
  readonly #options: LoginItemOptions;
  readonly #choiceFile: string;
  #choice: boolean | undefined;
  #signedIn: boolean | undefined;

  constructor(options: LoginItemOptions) {
    this.#options = options;
    this.#choiceFile = join(app.getPath("userData"), "login-item.json");
    this.#choice = this.#readChoice();
  }

  /** Current toggle value: system login item is the source of truth (user may also disable it in OS settings). */
  state(): LoginItemState {
    return { openAtLogin: readSystem() };
  }

  /**
   * User toggled the setting: update system login item and persist choice so it stops following
   * Account state. Input comes from the renderer; throw a stable error if not boolean without
   * leaking validation details over IPC.
   */
  set(value: unknown): LoginItemState {
    const parsed = choiceSchema.shape.openAtLogin.safeParse(value);
    if (!parsed.success) throw new Error("Invalid login item setting.");
    const openAtLogin = parsed.data;
    writeSystem(openAtLogin);
    this.#choice = openAtLogin;
    writeFileSync(this.#choiceFile, JSON.stringify({ openAtLogin }), { mode: 0o600 });
    return this.state();
  }

  /**
   * Account state changed: on sign-in or sign-out, follow it if the user has not chosen explicitly.
   * First call only records current state without touching OS settings on startup (user may have
   * turned it off in OS settings).
   */
  followAccount(signedIn: boolean): void {
    const previous = this.#signedIn;
    this.#signedIn = signedIn;
    if (previous === undefined || previous === signedIn || this.#choice !== undefined) return;
    writeSystem(signedIn);
    this.#options.onChange();
  }

  #readChoice(): boolean | undefined {
    try {
      const parsed = choiceSchema.safeParse(JSON.parse(readFileSync(this.#choiceFile, "utf8")));
      return parsed.success ? parsed.data.openAtLogin : undefined;
    } catch {
      // No prior choice or corrupt file: treat as unset so it follows Account state.
      return;
    }
  }
}
