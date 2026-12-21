import { type Accessor, effect } from "nsh";
import { Application, type MenuItem, Tray, Window } from "nsh/desktop";
import {
  type AccountSnapshot,
  type ComputerSnapshot,
  SigoComputer,
  SigoNativeMetrics,
  SigoUpdater,
  type UpdaterSnapshot,
} from "sigo-native";

import { openSettings } from "../settings/index.ts";
import { confirmAlert, getBrandAsset } from "../ui/index.ts";
import { isJsonRecord } from "./json-record.ts";

export interface TrayItemProjection {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
}

export interface TrayProjection {
  readonly status: string;
  readonly items: readonly TrayItemProjection[];
}

export interface QuitEvaluation {
  readonly proceed: boolean;
  readonly stopManagedDaemon: boolean;
  readonly needsConfirmation: boolean;
  readonly dialogId: number;
  readonly message: string;
}

export function parseTrayProjection(rawJson: string): TrayProjection | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!isJsonRecord(parsed)) return null;
    if (typeof parsed["status"] !== "string" || !Array.isArray(parsed["items"])) return null;
    const items: TrayItemProjection[] = [];
    for (const entry of parsed["items"]) {
      if (!isJsonRecord(entry)) continue;
      if (typeof entry["id"] === "string" && typeof entry["label"] === "string") {
        items.push({
          id: entry["id"],
          label: entry["label"],
          enabled: entry["enabled"] === true,
        });
      }
    }
    return { status: parsed["status"], items };
  } catch {
    return null;
  }
}

export function parseQuitEvaluation(rawJson: string): QuitEvaluation {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!isJsonRecord(parsed)) {
      return {
        proceed: true,
        stopManagedDaemon: false,
        needsConfirmation: false,
        dialogId: 0,
        message: "",
      };
    }
    return {
      proceed: parsed["proceed"] === true,
      stopManagedDaemon: parsed["stopManagedDaemon"] === true,
      needsConfirmation: parsed["needsConfirmation"] === true,
      dialogId: typeof parsed["dialogId"] === "number" ? parsed["dialogId"] : 0,
      message: typeof parsed["message"] === "string" ? parsed["message"] : "",
    };
  } catch {
    return {
      proceed: true,
      stopManagedDaemon: false,
      needsConfirmation: false,
      dialogId: 0,
      message: "",
    };
  }
}

export interface TrayMenuHandlers {
  readonly onOpenWindow: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenUpdates: () => void;
  readonly onClickItem: (itemId: string) => void;
  readonly onUpdateAction: () => void;
  readonly onQuit: () => void;
}

/**
 * Maps canonical `DeskComputerTray.dc.html` projection items to NSH `MenuItem[]` for
 * `Tray.set` (`NSStatusItem`).
 */
export function buildNativeTrayMenuItems(
  tray: TrayProjection,
  handlers: TrayMenuHandlers,
): MenuItem[] {
  const menu: MenuItem[] = [];
  for (const item of tray.items) {
    if (item.id === "separator") {
      menu.push({ type: "separator" });
      continue;
    }
    if (item.id === "status") {
      menu.push({ label: item.label, disabled: true });
      continue;
    }
    if (item.id === "open-sigo") {
      menu.push({
        label: item.label,
        disabled: !item.enabled,
        onSelect: () => {
          handlers.onOpenWindow();
          handlers.onClickItem(item.id);
        },
      });
      menu.push({
        label: "Settings...",
        onSelect: () => {
          handlers.onOpenWindow();
          handlers.onOpenSettings();
        },
      });
      continue;
    }
    if (item.id === "desktop-update-action") {
      menu.push({
        label: item.label,
        disabled: !item.enabled,
        onSelect: () => {
          handlers.onOpenUpdates();
          handlers.onUpdateAction();
        },
      });
      continue;
    }
    if (item.id === "quit-sigo") {
      menu.push({
        label: item.label,
        disabled: !item.enabled,
        onSelect: handlers.onQuit,
      });
      continue;
    }
    menu.push({
      label: item.label,
      disabled: !item.enabled,
      onSelect: () => handlers.onClickItem(item.id),
    });
  }
  return menu;
}

/**
 * Builds a stable signature for one native `Tray.set` projection so measurement hooks can tell
 * equal-state repeat commits apart from real menu/status changes (SIGO-1140, ADR-0093).
 */
export function buildTrayCommitSignature(tooltip: string, menu: readonly MenuItem[]): string {
  return JSON.stringify({
    tooltip,
    menu: menu.map((item) => {
      if ("type" in item && item.type === "separator") return { type: "separator" };
      return {
        label: "label" in item ? item.label : "",
        disabled: "disabled" in item && item.disabled,
      };
    }),
  });
}

/**
 * Executes the managed Host daemon quit guard using native `AlertDialog.show` when confirmation
 * is required (`DF-05`, `DP-016`, `DP-017`, `SIGO-1119`).
 */
export async function runNativeQuitFlow(deps?: {
  readonly requestQuit?: (force: boolean) => Promise<string>;
  readonly resolveQuitDialog?: (dialogId: number, confirmed: boolean) => Promise<string>;
  readonly confirm?: typeof confirmAlert;
  readonly quitApp?: () => void;
}): Promise<boolean> {
  const requestQuit = deps?.requestQuit ?? ((force) => SigoComputer.requestQuit(force));
  const resolveQuitDialog =
    deps?.resolveQuitDialog ?? ((id, ok) => SigoComputer.resolveQuitDialog(id, ok));
  const confirm = deps?.confirm ?? confirmAlert;
  const quitApp = deps?.quitApp ?? (() => Application.quit());

  const evaluation = parseQuitEvaluation(await requestQuit(false));
  if (evaluation.proceed) {
    quitApp();
    return true;
  }
  if (!evaluation.needsConfirmation) {
    return false;
  }
  const confirmed = await confirm({
    title: "Quit Sigo?",
    description:
      evaluation.message ||
      "This computer's Sigo service will stop and your phone will not be able to connect while Sigo is closed.",
    confirmLabel: "Quit Sigo",
    cancelLabel: "Cancel",
    destructive: true,
  });
  await resolveQuitDialog(evaluation.dialogId, confirmed);
  if (confirmed) {
    quitApp();
  }
  return confirmed;
}

export interface NativeTrayBridgeProps {
  readonly computerSnapshot: Accessor<ComputerSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly onOpenWindow: () => void;
  readonly onOpenSettings: () => void;
}

/**
 * Mounts the real macOS `NSStatusItem` system tray (`Tray.set`) and native quit confirmation
 * hook (`Application.on("quitRequest")`) backed by Rust's canonical tray and quit projections
 * (`DF-05`, `DF-06`, `DU-014`, `SIGO-1119`).
 */
export function NativeTrayBridge(props: NativeTrayBridgeProps) {
  let quitInFlight = false;

  const triggerQuit = () => {
    if (quitInFlight) return;
    quitInFlight = true;
    void runNativeQuitFlow().finally(() => {
      quitInFlight = false;
    });
  };

  effect(() => {
    const off = Application.on("quitRequest", () => {
      triggerQuit();
    });
    return () => {
      off();
    };
  });

  effect(() => {
    // Subscribe reactively to daemon ownership, updater state, and account sign-in changes.
    const comp = props.computerSnapshot();
    const updater = props.updaterSnapshot?.();
    const acc = props.account?.();
    void comp.revision;
    void comp.trayStatus;
    void comp.servicePhase;
    void comp.daemonHolder;
    void updater?.revision;
    void acc?.phase;

    void SigoComputer.traySnapshotJson()
      .then((raw) => {
        const tray = parseTrayProjection(raw);
        if (!tray) return;
        const menu = buildNativeTrayMenuItems(tray, {
          onOpenWindow: () => {
            const win = Window.get("main");
            if (win) {
              win.focus();
            } else {
              props.onOpenWindow();
            }
          },
          onOpenSettings: props.onOpenSettings,
          onOpenUpdates: () => openSettings("updates"),
          onClickItem: (itemId) => {
            void SigoComputer.clickTrayItem(itemId);
          },
          onUpdateAction: () => {
            const state = props.updaterSnapshot?.().state ?? "";
            if (state === "readyToRestart") {
              void SigoUpdater.installAndRestart();
            } else if (state === "minimumVersionRequired") {
              void SigoUpdater.openDownloadUrl();
            } else if (state === "available") {
              void SigoUpdater.downloadUpdate();
            } else {
              void SigoUpdater.checkForUpdates(true);
            }
          },
          onQuit: triggerQuit,
        });
        const tooltip = `Sigo - ${tray.status}`;
        try {
          SigoNativeMetrics.recordTrayCommit(buildTrayCommitSignature(tooltip, menu));
        } catch {
          // Measurement hook is best-effort outside native runtime builds.
        }
        Tray.set({
          icon: getBrandAsset("sigo"),
          tooltip,
          menu,
        });
      })
      .catch(() => {
        // Non-fatal in headless test environments without a system tray host.
      });
  });

  return null;
}
