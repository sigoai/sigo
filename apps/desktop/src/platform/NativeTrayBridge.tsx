import { type Accessor, effect } from "nsh";
import { Application, type MenuItem, Tray } from "nsh/desktop";
import { SigoComputer, SigoNativeMetrics, SigoUpdater } from "sigo-native";
import { z } from "zod";

import type { TrayItemAction } from "../../types/sigo-native/platform.d.ts";
import { openSettings } from "../settings/index.ts";
import { confirmAlert, getBrandAsset } from "../ui/index.ts";
import { isJsonRecord } from "./json-record.ts";

export type { TrayItemAction };

export const TRAY_ITEM_ACTIONS = [
  "none",
  "open-window",
  "go-offline",
  "go-online",
  "update-download",
  "update-install",
  "update-open-download",
  "quit",
] as const satisfies readonly TrayItemAction[];

const trayItemActionSchema = z.enum(TRAY_ITEM_ACTIONS);
const trayItemProjectionSchema = z.object({
  id: z.string(),
  label: z.string(),
  enabled: z.boolean().optional(),
  action: trayItemActionSchema,
});
const trayProjectionSchema = z.object({
  status: z.string(),
  items: z.array(trayItemProjectionSchema),
});

export interface TrayItemProjection {
  readonly id: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly action: TrayItemAction;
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

function parseTrayProjectionValue(value: unknown): TrayProjection | null {
  const result = trayProjectionSchema.safeParse(value);
  if (!result.success) return null;
  return {
    status: result.data.status,
    items: result.data.items.map((item) => ({
      id: item.id,
      label: item.label,
      enabled: item.enabled === true,
      action: item.action,
    })),
  };
}

export function parseTrayProjection(rawJson: string): TrayProjection | null {
  try {
    return parseTrayProjectionValue(JSON.parse(rawJson));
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
  readonly onUpdateAction: (action: TrayItemAction) => void;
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
          handlers.onUpdateAction(item.action);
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

/** Canonical displayed-projection signature shared by change gating and commit measurement. */
function buildTrayProjectionSignature(tray: TrayProjection): string {
  return JSON.stringify({
    status: tray.status,
    items: tray.items.map((item) => ({
      id: item.id,
      label: item.label,
      enabled: item.enabled,
      action: item.action,
    })),
  });
}

export interface NativeTrayCommit {
  readonly tooltip: string;
  readonly menu: MenuItem[];
  readonly signature: string;
}

export type NativeTrayPresenter = (tray: TrayProjection) => boolean;

/**
 * Presents typed tray projections through `Tray.set` only when displayed state or actions differ,
 * so equal-value signal updates and diagnostic revisions produce zero additional native commits.
 */
export function createNativeTrayPresenter(
  handlers: TrayMenuHandlers,
  onCommit: (commit: NativeTrayCommit) => void,
): NativeTrayPresenter {
  let lastSignature: string | null = null;
  return (tray) => {
    const signature = buildTrayProjectionSignature(tray);
    if (signature === lastSignature) return false;
    lastSignature = signature;
    const menu = buildNativeTrayMenuItems(tray, handlers);
    onCommit({ tooltip: `Sigo - ${tray.status}`, menu, signature });
    return true;
  };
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
  readonly trayProjection: Accessor<{
    readonly status: string;
    readonly items: readonly {
      readonly id: string;
      readonly label: string;
      readonly enabled: boolean;
      readonly action: string;
    }[];
  }>;
  /** While true, the menu bar item is not created yet. The quit guard works regardless. */
  readonly held?: Accessor<boolean>;
  readonly onOpenWindow: () => void;
  readonly onOpenSettings: () => void;
}

/**
 * Mounts the app-owned macOS `NSStatusItem` system tray (`Tray.set`) and native quit
 * confirmation hook (`Application.on("quitRequest")`) backed by Rust's typed latest-value tray
 * projection (`DF-05`, `DF-06`, `DU-014`, `SIGO-1119`, `SIGO-1143`).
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

  const present = createNativeTrayPresenter(
    {
      onOpenWindow: props.onOpenWindow,
      onOpenSettings: props.onOpenSettings,
      onOpenUpdates: () => openSettings("general"),
      onClickItem: (itemId) => {
        void SigoComputer.clickTrayItem(itemId);
      },
      onUpdateAction: (action) => {
        if (action === "update-install") {
          void SigoUpdater.installAndRestart();
        } else if (action === "update-open-download") {
          void SigoUpdater.openDownloadUrl();
        } else if (action === "update-download") {
          void SigoUpdater.downloadUpdate();
        }
      },
      onQuit: triggerQuit,
    },
    (commit) => {
      try {
        SigoNativeMetrics.recordTrayCommit(commit.signature);
      } catch {
        // Measurement hook is best-effort outside native runtime builds.
      }
      Tray.set({
        icon: getBrandAsset("sigo"),
        tooltip: commit.tooltip,
        menu: commit.menu,
      });
    },
  );

  effect(() => {
    if (props.held?.()) return;
    const tray = parseTrayProjectionValue(props.trayProjection());
    if (tray) present(tray);
  });

  return null;
}
