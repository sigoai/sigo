import { markCoverage, smallMarkDots } from "@sigo/brand";
import { BRAND_ACCENT, parseColor } from "@sigo/design-tokens";
import {
  describeHostDaemonHolder,
  type HostDaemonHolder,
  type HostDaemonState,
} from "@sigo/environment/contract";
import { Menu, nativeImage, Tray, type NativeImage } from "electron";

import type { DesktopAccountState } from "./account.ts";
import type { ComputerServiceAction } from "./computer-service.ts";
import type { ManagedHostDaemon } from "./managed-host-daemon.ts";
import type { DesktopUpdateSnapshot } from "./updates.ts";

type ComputerService = ManagedHostDaemon["computerService"];

interface TrayActions {
  open: () => void;
  quit: () => void;
  computer?: (action: Exclude<ComputerServiceAction, "uninstall">) => void;
}

/** Dynamic update menu entry rendered directly below "Open Sigo" when an update is actionable. */
export interface TrayUpdateAction {
  readonly label: string;
  readonly click: () => void;
}

export interface TrayUpdateHandlers {
  download(): void;
  install(): void;
  openDownloadPage(): void;
}

/**
 * Derives the optional tray update action from the latest Desktop update snapshot.
 * Non-actionable statuses return undefined so the tray menu stays compact in daily use.
 */
export function trayUpdateAction(
  snapshot: DesktopUpdateSnapshot,
  handlers: TrayUpdateHandlers,
): TrayUpdateAction | undefined {
  if (snapshot.status === "downloaded") {
    return {
      label: snapshot.targetVersion
        ? `Restart to Update (v${snapshot.targetVersion})`
        : "Restart to Update",
      click: () => handlers.install(),
    };
  }
  if (snapshot.status === "available_manual") {
    return {
      label: snapshot.targetVersion
        ? `Download Update (v${snapshot.targetVersion})`
        : "Download Update",
      click: () => (snapshot.canAutoUpdate ? handlers.download() : handlers.openDownloadPage()),
    };
  }
  return undefined;
}

/**
 * Host daemon status shown on the first tray row. `online` means Host daemon is running and this
 * Environment is linked to the Account (phones can connect via Relay); `local_only` means Host daemon
 * is running without an Account link (no Account service configured, link failed, or quota full).
 */
export type TrayStatus =
  | {
      kind:
        | "online"
        | "local_only"
        | "signed_out"
        | "restarting"
        | "stopped"
        | "offline"
        | "starting"
        | "attention"
        | "removed";
    }
  | { kind: "external"; holder: HostDaemonHolder };

export function managedTrayStatus(computer: ComputerService): TrayStatus | undefined {
  if (!computer || computer.status === "running") return;
  return { kind: computer.status };
}

/** Derives tray status from HostDaemonManager state and desktop Account state. External holder or restarting takes precedence over Account state. */
export function trayStatus(host: HostDaemonState, account: DesktopAccountState): TrayStatus {
  switch (host.state) {
    case "external":
      return { kind: "external", holder: host.holder };
    case "restarting":
    case "stopped":
      return { kind: host.state };
    case "running":
      break;
  }
  switch (account.kind) {
    case "unavailable":
      return { kind: "local_only" };
    case "signed_in":
      return { kind: account.link === "linked" ? "online" : "local_only" };
    case "signed_out":
      // Environment linked via `sigo login`: Desktop has no session, but Host daemon still connects to Relay.
      return { kind: account.linked ? "online" : "signed_out" };
    case "signing_in":
      return { kind: "signed_out" };
  }
}

function statusLabel(status: TrayStatus): string {
  switch (status.kind) {
    case "online":
      return "Online";
    case "local_only":
      return "Local only";
    case "signed_out":
      return "Signed out";
    case "restarting":
      return "Restarting computer service";
    case "stopped":
      return "Computer service stopped";
    case "offline":
      return "Offline";
    case "starting":
      return "Starting computer service";
    case "attention":
      return "Computer service needs attention";
    case "removed":
      return "Computer service removed";
    case "external":
      return describeHostDaemonHolder(status.holder).headline;
  }
}

/** Renders a BGRA bitmap from the small mark coverage (tray icons are <= 32px, so use the small mark variant). */
function glyph(size: number, color: { r: number; g: number; b: number }): Buffer {
  const alpha = markCoverage(smallMarkDots(), size);
  const pixels = Buffer.alloc(size * size * 4);
  for (let i = 0; i < alpha.length; i++) {
    pixels[i * 4] = color.b;
    pixels[i * 4 + 1] = color.g;
    pixels[i * 4 + 2] = color.r;
    pixels[i * 4 + 3] = alpha[i]!;
  }
  return pixels;
}

/** 8-bit RGB for brand indigo (light mode), from design-tokens. */
function brandRgb() {
  const { r, g, b } = parseColor(BRAND_ACCENT.light, () => {
    throw new Error("The brand accent must be a literal color.");
  });
  return { r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255) };
}

/**
 * Small brand mark (dotted circle S). macOS uses a black template image tinted by the system to
 * match menu bar appearance; other platforms use brand indigo (`BRAND_ACCENT.light`). Bitmap is
 * generated in code with no image asset dependencies.
 */
function trayIcon(): NativeImage {
  if (process.platform === "darwin") {
    const image = nativeImage.createFromBitmap(glyph(32, { r: 0, g: 0, b: 0 }), {
      width: 32,
      height: 32,
      scaleFactor: 2,
    });
    image.setTemplateImage(true);
    return image;
  }
  return nativeImage.createFromBitmap(glyph(16, brandRgb()), { width: 16, height: 16 });
}

/**
 * System tray on all platforms (menu bar on macOS): first row is a disabled status item showing
 * Host daemon state, followed by "Open Sigo" and "Quit Sigo".
 * "Quit Sigo" only initiates quit; online confirmation is handled uniformly in main's before-quit
 * handler, just like the app menu, Dock, and Cmd+Q.
 */
export class SigoTray {
  readonly #tray: Tray;
  readonly #actions: TrayActions;
  #status: TrayStatus;
  #label: string;
  #updateAction: TrayUpdateAction | undefined;
  #computerAction: "start" | "stop" | undefined;
  #computerBusy = false;

  constructor(status: TrayStatus, actions: TrayActions) {
    this.#tray = new Tray(trayIcon());
    this.#actions = actions;
    this.#status = status;
    this.#label = statusLabel(status);
    this.#render();
    // On macOS clicking the menu bar icon opens the menu; on other platforms left-click restores the window and right-click opens the menu.
    if (process.platform !== "darwin") this.#tray.on("click", () => actions.open());
  }

  /** Most recently displayed status; main process checks this to decide whether quitting needs confirmation. */
  get status(): TrayStatus {
    return this.#status;
  }

  show(status: TrayStatus, computer?: ComputerService): void {
    this.#status = status;
    const label = statusLabel(status);
    const action =
      computer && computer.status !== "starting"
        ? computer.serving
          ? "stop"
          : "start"
        : undefined;
    const busy = computer?.busy ?? false;
    if (label === this.#label && action === this.#computerAction && busy === this.#computerBusy)
      return;
    this.#label = label;
    this.#computerAction = action;
    this.#computerBusy = busy;
    this.#render();
  }

  /** Updates the optional actionable update entry without requiring a tray status label change. */
  setUpdateAction(action: TrayUpdateAction | undefined): void {
    const previousLabel = this.#updateAction?.label;
    this.#updateAction = action;
    if (previousLabel === action?.label) return;
    this.#render();
  }

  #render() {
    const computerAction = this.#computerAction;
    this.#tray.setToolTip(`Sigo · ${this.#label}`);
    this.#tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: this.#label, enabled: false },
        { label: "Open Sigo", click: () => this.#actions.open() },
        ...(this.#updateAction
          ? [
              {
                label: this.#updateAction.label,
                click: () => this.#updateAction?.click(),
              },
            ]
          : []),
        ...(computerAction && this.#actions.computer
          ? [
              {
                label: computerAction === "stop" ? "Go offline" : "Go online",
                enabled: !this.#computerBusy,
                click: () => this.#actions.computer?.(computerAction),
              },
            ]
          : []),
        { type: "separator" },
        { label: "Quit Sigo", click: () => this.#actions.quit() },
      ]),
    );
  }
}
