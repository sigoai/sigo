import {
  desktopAccountSchema,
  desktopEnvironmentsSchema,
  desktopRemoveEnvironmentResultSchema,
  desktopServiceResultSchema,
  type DesktopAccountState,
  type DesktopEnvironments,
  type DesktopServiceResult,
} from "@sigo/accounts/contract";
import type {
  DesktopPageZoom,
  DesktopShortcutResult,
  DesktopShortcutSnapshot,
} from "@sigo/keymap/desktop-contract";
import type { DeviceKey } from "@sigo/relay/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

/**
 * Host interface (ADR-0014): `window.desktopWorkbench` exposed by Desktop preload. Contains only native
 * shell capabilities (title bar, menu shortcut interception, launch at login, Host daemon process lifecycle)
 * and the Desktop Account session kept in the main process (PKCE + deep-link sign-in; the Account bearer
 * token never leaves the main process and is used to broker Relay credentials, grants, and "Add phone"
 * login handoffs). Environment capabilities all go through the Secure channel to Host daemon; the
 * local Environment ID comes from the page's local-environment meta tag.
 */
export interface DesktopWorkbench {
  /** Configured Account Service origin (unvalidated, undefined when unset); used when opening other computers via Relay (SIGO-167). */
  service: unknown;
  /** Name of this computer (unvalidated): device label advertised when connecting to other computers via Relay. */
  deviceName: unknown;
  /**
   * No system title bar, so the page reserves the window-control corner and provides a drag region:
   * `inset` (macOS) traffic lights overlap the top-left corner; `custom` (Windows) the page draws the window controls top-right.
   */
  titleBar: "inset" | "custom" | "native";
  /** Native window state is unvalidated. Full-screen tracking is available with an inset title bar. */
  windowControls?: {
    run(action: "minimize" | "toggle-maximize" | "close"): void;
    maximized(): Promise<unknown>;
    onMaximizedChange(listener: (maximized: unknown) => void): () => void;
    fullScreen?: {
      state(): Promise<unknown>;
      onChange(listener: (fullScreen: unknown) => void): () => void;
    };
  };
  /** Requests a Local owner carrier from the main process, delivered through preload. */
  secureChannel?: { connect(request: string): void };
  /** Absolute native path of a dropped File, or an empty string when it has no backing file. */
  getPathForFile?: (file: File) => string;
  /** Local-only OS file actions for this computer (ADR-0038, Decision 0081, SIGO-431). */
  files?: {
    /** Stage a native macOS screenshot thumbnail, or return undefined for other dropped files. */
    stageScreenshot?(
      file: File,
      target: TerminalReference,
      request: string,
    ): Promise<unknown> | undefined;
    cancelScreenshot?(request: string): void;
    openPath(path: string): Promise<unknown>;
    revealInFolder(path: string): Promise<unknown>;
    /** Open a local folder itself in the OS file manager (older Desktop builds lack it). */
    openFolder?: (path: string) => Promise<unknown>;
  };
  shortcuts: {
    sync(snapshot: DesktopShortcutSnapshot): Promise<void>;
    result(result: DesktopShortcutResult): Promise<void>;
    zoom?: (action: DesktopPageZoom) => Promise<void>;
    onCommand(listener: (command: unknown) => void): () => void;
  };
  clipboard: {
    read(mode?: boolean | "upload"): Promise<unknown>;
    readFile(selection: string, item: string): Promise<unknown>;
    readText(): Promise<unknown>;
    writeText(text: string): Promise<void>;
  };
  account(): Promise<unknown>;
  signIn(provider?: string): Promise<void>;
  openBrowserAgain(): Promise<void>;
  cancelSignIn(): Promise<void>;
  signOut(): Promise<void>;
  /** Switch to a self-hosted Account Service (address) or restore the official server (`null`). */
  setService?: (address: string | null) => Promise<unknown>;
  /** "My computers"; undefined when signed out. */
  environments(): Promise<unknown>;
  /** Remove an offline computer from "My computers" using its listed link generation (older Desktop builds lack it). */
  removeEnvironment?: (input: { environmentId: string; generation: string }) => Promise<unknown>;
  /**
   * Account material required to open other computers on the Account via Relay (SIGO-167): the Account bearer
   * never leaves the main process. `origin` returns the Relay origin from the Service's discovery document
   * (ADR-0040) or null when it cannot be read; `credential` returns an Account JWT or null (signed out); `grant`
   * returns `{grant}` or `{refused: "not_in_account"}`.
   */
  relay: {
    origin(): Promise<unknown>;
    credential(): Promise<unknown>;
    grant(environmentId: string, key: DeviceKey): Promise<unknown>;
  };
  /** Account-authenticated Cloud/Snapshot/Webhook request proxy (Account bearer never leaves main process). */
  cloud?: {
    request(input: {
      readonly method: "GET" | "POST" | "PUT" | "DELETE";
      readonly path: string;
      readonly body?: string | undefined;
    }): Promise<unknown>;
  };
  /**
   * One-time login handoff credential for "Add phone" (along with Service and Account display name); undefined
   * when signed out or when this computer is not linked to the Account. The ticket is requested from
   * Host daemon API by the window, and the QR code is assembled in the renderer.
   */
  addDeviceLogin: { issue(): Promise<unknown>; cancel(token: string): Promise<void> };
  /**
   * Local Host daemon lifecycle callback (host-managed utility process) invoked when serving state changes;
   * `serving` is unvalidated. Returns an unsubscribe function. Host daemon ownership status itself is read
   * over the Local owner channel.
   */
  onHostDaemonChange(listener: (serving: unknown) => void): () => void;
  /**
   * The main process's single connection to the local Host daemon (ADR-0083; older Desktop builds lack `state`).
   * `state` returns the current connection state (`desktopDaemonStateSchema`, unvalidated): connection phase,
   * degraded modules, required update side, and the recorded startup failure. The other calls are raw RPCs.
   */
  daemon?: {
    protocol: unknown;
    state?(): Promise<unknown>;
    hello(): Promise<unknown>;
    status(): Promise<unknown>;
    diagnostics(): Promise<unknown>;
  };
  /** Invoked with every later connection state (`desktopDaemonStateSchema`, unvalidated); returns an unsubscribe function. */
  onDaemonStateChange?(listener: (state: unknown) => void): () => void;
  /** System-managed local service controls, available even with no running Host daemon. */
  computerService?: {
    state(): Promise<unknown>;
    change(action: "start" | "stop" | "uninstall"): Promise<unknown>;
  };
  /** "Start Sigo in background on login": reads and updates the system login item. */
  loginItem: { state(): Promise<unknown>; set(openAtLogin: boolean): Promise<unknown> };
  /** Invoked when the launch-at-login setting changes automatically with the Account; returns an unsubscribe function. */
  onLoginItemChange(listener: () => void): () => void;
  /** In-app Desktop updates (ADR-0051): all network requests and preference persistence stay in the main process. */
  updates?: {
    state(): Promise<unknown>;
    check(): Promise<unknown>;
    download(): Promise<unknown>;
    install(): Promise<void>;
    setAutoDownload(enabled: boolean): Promise<unknown>;
    dismissVersion(version: string): Promise<unknown>;
    openReleaseNotes(): Promise<void>;
    openDownloadPage(): Promise<void>;
    resumeTab?(): unknown;
    resumeFrame?(): Promise<unknown>;
    frameShown?(): Promise<void>;
    takeCompletion?(): Promise<unknown>;
    openInstalledReleaseNotes?(): Promise<void>;
    onChange(listener: (snapshot: unknown) => void): () => void;
  };
  /** Authenticated Live Preview window (Decision 0050): opens an isolated separate BrowserWindow with a one-time Host daemon grant. */
  livePreview?: {
    open(input: { readonly title: string; readonly redeemUrl: string }): Promise<void>;
  };
  /** Invoked when the main-process Account state changes; returns an unsubscribe function. */
  onAccountChange(listener: (endedOrigin?: string) => void): () => void;
}

declare global {
  interface Window {
    desktopWorkbench?: DesktopWorkbench;
  }
}

/** Reads the Desktop bridge exposed by preload; called only at startup entry points and router context shell detection. No `window` exists during build-time prerendering. */
export function readDesktopBridge(): DesktopWorkbench | undefined {
  return typeof window === "undefined" ? undefined : window.desktopWorkbench;
}

export {
  desktopAccountSchema,
  desktopEnvironmentsSchema,
  desktopRemoveEnvironmentResultSchema,
  desktopServiceResultSchema,
  type DesktopAccountState,
  type DesktopEnvironments,
  type DesktopServiceResult,
};

/** Current value of the launch-at-login toggle (reflecting the system login item). */
export const desktopLoginItemSchema = z.object({ openAtLogin: z.boolean() });

/** Validated result of a local-only Desktop file action (`Open in editor` / `Reveal in Finder`). */
export const desktopFileActionResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({
    ok: z.literal(false),
    reason: z.enum(["invalid_path", "not_found", "not_file", "not_directory", "failed"]),
  }),
]);
export type DesktopFileActionResult = z.infer<typeof desktopFileActionResultSchema>;

export const desktopUpdateStatusSchema = z.enum([
  "disabled",
  "idle",
  "checking",
  "up_to_date",
  "available_manual",
  "downloading",
  "downloaded",
  "installing",
  "error",
]);
export type DesktopUpdateStatus = z.infer<typeof desktopUpdateStatusSchema>;

export const desktopUpdateProgressSchema = z.strictObject({
  percent: z.number().min(0).max(100),
  transferredBytes: z.number().nonnegative(),
  totalBytes: z.number().nonnegative(),
});
export type DesktopUpdateProgress = z.infer<typeof desktopUpdateProgressSchema>;

/** Validated Desktop update snapshot pushed by the main process (ADR-0051). */
export const desktopUpdateSnapshotSchema = z.strictObject({
  status: desktopUpdateStatusSchema,
  currentVersion: z.string().min(1),
  autoDownload: z.boolean(),
  required: z.boolean(),
  manualCheck: z.boolean().optional(),
  targetVersion: z.string().min(1).optional(),
  releaseNotesUrl: z.string().url().optional(),
  downloadUrl: z.string().url().optional(),
  canAutoUpdate: z.boolean(),
  progress: desktopUpdateProgressSchema.optional(),
  lastCheckedAt: z.number().int().nonnegative().optional(),
  dismissedVersion: z.string().min(1).optional(),
  errorMessage: z.string().min(1).optional(),
  installFailed: z.literal(true).optional(),
});
export type DesktopUpdateSnapshot = z.infer<typeof desktopUpdateSnapshotSchema>;
