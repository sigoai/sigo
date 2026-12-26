import { type Accessor, effect } from "nsh";
import { Application, type MenuItem, Tray } from "nsh/desktop";
import { SigoComputer, SigoNativeMetrics, SigoShortcuts, SigoUpdater } from "sigo-native";
import { z } from "zod";

import type { TrayItemAction } from "sigo-native";
import { openSettings } from "../settings/index.ts";
import trayDimmed from "../ui/assets/brands/sigo-dimmed.svg";
import { getBrandAsset } from "../ui/index.ts";

export type { TrayItemAction };

const trayItemActionSchema = z.enum([
  "none",
  "open-window",
  "new-agent",
  "sign-in",
  "turn-off",
  "turn-on",
  "reconnect",
  "update-download",
  "update-install",
  "update-open-download",
  "quit",
] satisfies readonly TrayItemAction[]);
const trayItemProjectionSchema = z.object({
  id: z.string(),
  label: z.string(),
  enabled: z.boolean().optional(),
  action: trayItemActionSchema,
});
const trayProjectionSchema = z.object({
  status: z.string(),
  dimmed: z.boolean(),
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
  /** The terminals of this computer are off, or not there yet. */
  readonly dimmed: boolean;
  readonly items: readonly TrayItemProjection[];
}

function parseTrayProjectionValue(value: unknown): TrayProjection | null {
  const result = trayProjectionSchema.safeParse(value);
  if (!result.success) return null;
  return {
    status: result.data.status,
    dimmed: result.data.dimmed,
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

export interface TrayMenuHandlers {
  readonly onOpenWindow: () => void;
  readonly onNewAgent: () => void;
  readonly onSignIn: () => void;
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
      continue;
    }
    if (item.action === "new-agent" || item.action === "sign-in") {
      const select = item.action === "new-agent" ? handlers.onNewAgent : handlers.onSignIn;
      menu.push({
        label: item.label,
        disabled: !item.enabled,
        onSelect: () => {
          handlers.onOpenWindow();
          select();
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
    dimmed: tray.dimmed,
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
  readonly dimmed: boolean;
  readonly menu: MenuItem[];
  readonly signature: string;
  readonly projection: TrayProjection;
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
    onCommit({ tooltip: `Sigo - ${tray.status}`, dimmed: tray.dimmed, menu, signature, projection: tray });
    return true;
  };
}

export interface NativeTrayBridgeProps {
  readonly trayProjection: Accessor<{
    readonly status: string;
    readonly dimmed: boolean;
    readonly items: readonly {
      readonly id: string;
      readonly label: string;
      readonly enabled: boolean;
      readonly action: string;
    }[];
  }>;
  /** While true, the menu bar item is not created yet. Quitting works regardless. */
  readonly held?: Accessor<boolean>;
  readonly onOpenWindow: () => void;
}

/**
 * Mounts the app-owned macOS `NSStatusItem` system tray (`Tray.set`) and the quit hook
 * (`Application.on("quitRequest")`), which asks nothing (decision 0196), backed by Rust's typed latest-value tray
 * projection (`DF-05`, `DF-06`, `DU-014`, `SIGO-1119`, `SIGO-1143`).
 */
export function NativeTrayBridge(props: NativeTrayBridgeProps) {
  let quitInFlight = false;

  const triggerQuit = () => {
    if (quitInFlight) return;
    quitInFlight = true;
    void SigoComputer.requestQuit()
      .then(() => Application.quit())
      .finally(() => {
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
      onNewAgent: () => void SigoShortcuts.setNewTerminalDialogState(true, ""),
      onSignIn: () => openSettings("account"),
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
        SigoNativeMetrics.recordTrayCommit({ ...commit.projection, items: [...commit.projection.items] });
      } catch {
        // Measurement hook is best-effort outside native runtime builds.
      }
      Tray.set({
        icon: commit.dimmed ? trayDimmed : getBrandAsset("sigo"),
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
