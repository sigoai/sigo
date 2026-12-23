import { effect, type ImageAsset, type Point } from "nsh";
import {
  AlertDialog as NshAlertDialog,
  type AlertDialogAction,
  type AlertDialogOptions,
  type AlertDialogResult,
} from "nsh/base";
import { Menu as NshMenu, type MenuItem as NshMenuItem, type MenuRole } from "nsh/desktop";
import { SigoMenuProbe, SigoShell } from "sigo-native";

import { getIconAsset, type IconName } from "./icon-catalog.ts";

/**
 * Desktop menu item descriptor.
 *
 * Note on destructive items: NSH desktop ignores `destructive` styling on native `NSMenu`.
 * Separate destructive actions with `{ type: "separator" }`, clear verb copy, and follow-up
 * confirmation via `showAlertDialog(...)` rather than relying on red menu text.
 */
export type DesktopMenuItem =
  | { readonly type: "separator" }
  | {
      /** Stable id used by `test.menu.snapshot` / `test.menu.select` in automation builds. */
      readonly id?: string;
      readonly label?: string;
      readonly role?: MenuRole;
      readonly shortcut?: string;
      readonly when?: "always" | "auto" | "notEditing";
      readonly disabled?: boolean;
      readonly checked?: boolean;
      readonly destructive?: boolean;
      readonly icon?: IconName | ImageAsset;
      /** Foreground-activity status dot on a menu row icon (`Scratch` hidden running shell). */
      readonly statusDot?: boolean;
      readonly symbol?: string;
      readonly submenu?: readonly DesktopMenuEntry[];
      readonly inline?: boolean;
      readonly onSelect?: () => void;
    };

/**
 * Label of a menu row, with the reason when it cannot be used: `NSMenu` has no room for a note
 * (decisions 0156 and 0180).
 */
export function menuLabel(label: string, unavailableReason: string | null): string {
  if (unavailableReason === null) return label;
  return `${label} (${unavailableReason.charAt(0).toLowerCase()}${unavailableReason.slice(1)})`;
}

export type DesktopMenuEntry = DesktopMenuItem | null | undefined | false;

export interface SerializedMenuProbeItem {
  readonly id?: string;
  readonly kind: "separator" | "item";
  readonly label?: string;
  readonly role?: string;
  readonly shortcut?: string;
  readonly disabled: boolean;
  readonly checked?: boolean;
  readonly destructive: boolean;
  readonly hasIcon: boolean;
  readonly icon?: string;
  readonly statusDot?: boolean;
  readonly symbol?: string;
  readonly submenu: readonly SerializedMenuProbeItem[];
}

export interface PopupMenuSnapshot {
  readonly open: boolean;
  readonly revision: number;
  readonly menuId: string | null;
  readonly items: readonly SerializedMenuProbeItem[];
  readonly selectedId: string | null;
}

export interface PopupMenuOptions {
  /** Logical identifier for this menu (e.g. `"tab-context"`, `"pane-actions"`). */
  readonly menuId?: string;
  /** Window-relative coordinates in points; defaults to current pointer location. */
  readonly at?: Point;
  /**
   * When true, skips opening the native OS popup after recording the model.
   * Intended for deterministic headless tests only.
   */
  readonly skipNativePopup?: boolean;
}

function resolveMenuIcon(icon: IconName | ImageAsset | undefined): ImageAsset | undefined {
  if (icon === undefined) return undefined;
  return typeof icon === "string" ? getIconAsset(icon) : icon;
}

function isSeparator(entry: DesktopMenuItem): entry is { readonly type: "separator" } {
  return "type" in entry && entry.type === "separator";
}

function toNshMenuItems(entries: readonly DesktopMenuEntry[]): NshMenuItem[] {
  const out: NshMenuItem[] = [];
  for (const entry of entries) {
    if (!entry) continue;
    if (isSeparator(entry)) {
      out.push({ type: "separator" });
      continue;
    }
    const resolvedIcon = resolveMenuIcon(entry.icon);
    out.push({
      ...(entry.label !== undefined && { label: entry.label }),
      ...(entry.role !== undefined && { role: entry.role }),
      ...(entry.shortcut !== undefined && { shortcut: entry.shortcut }),
      ...(entry.when !== undefined && { when: entry.when }),
      ...(entry.disabled !== undefined && { disabled: entry.disabled }),
      ...(entry.checked !== undefined && { checked: entry.checked }),
      ...(entry.destructive !== undefined && { destructive: entry.destructive }),
      ...(resolvedIcon !== undefined && { icon: resolvedIcon }),
      ...(entry.symbol !== undefined && { symbol: entry.symbol }),
      ...(entry.inline !== undefined && { inline: entry.inline }),
      ...(entry.submenu !== undefined && { submenu: toNshMenuItems(entry.submenu) }),
      ...(entry.onSelect !== undefined && { onSelect: entry.onSelect }),
    });
  }
  return out;
}

interface RecordedPopupState {
  snapshot: PopupMenuSnapshot;
  handlers: Map<string, () => void>;
}

let lastPopup: RecordedPopupState = {
  snapshot: { open: false, revision: 0, menuId: null, items: [], selectedId: null },
  handlers: new Map(),
};

let probeSubscriptionStarted = false;

function serializeForProbe(
  entries: readonly DesktopMenuEntry[],
  handlers: Map<string, () => void>,
): SerializedMenuProbeItem[] {
  const result: SerializedMenuProbeItem[] = [];
  for (const entry of entries) {
    if (!entry) continue;
    if (isSeparator(entry)) {
      result.push({
        kind: "separator",
        disabled: false,
        destructive: false,
        hasIcon: false,
        submenu: [],
      });
      continue;
    }
    const id = entry.id ?? entry.role ?? entry.label;
    if (id !== undefined && entry.onSelect && !entry.disabled) {
      handlers.set(id, entry.onSelect);
    }
    result.push({
      ...(id !== undefined && { id }),
      kind: "item",
      ...(entry.label !== undefined && { label: entry.label }),
      ...(entry.role !== undefined && { role: entry.role }),
      ...(entry.shortcut !== undefined && { shortcut: entry.shortcut }),
      disabled: entry.disabled === true,
      ...(entry.checked !== undefined && { checked: entry.checked }),
      destructive: entry.destructive === true,
      hasIcon: entry.icon !== undefined,
      ...(typeof entry.icon === "string" && { icon: entry.icon }),
      ...(entry.statusDot !== undefined && { statusDot: entry.statusDot }),
      ...(entry.symbol !== undefined && { symbol: entry.symbol }),
      submenu: entry.submenu ? serializeForProbe(entry.submenu, handlers) : [],
    });
  }
  return result;
}

/**
 * Starts listening to `SigoMenuProbe.pendingSelection()` in automation builds so
 * `test.menu.select` triggers the matching popup item's `onSelect` callback.
 */
export function ensureMenuProbeBridge(): void {
  if (probeSubscriptionStarted) return;
  if (!SigoShell.automationEnabled()) return;
  probeSubscriptionStarted = true;
  let lastHandledRevision = 0;
  void SigoMenuProbe.pendingSelection().then((pending) => {
    effect(() => {
      const req = pending();
      if (!req.itemId || req.revision <= lastHandledRevision) return;
      lastHandledRevision = req.revision;
      try {
        selectLastPopupMenuItem(req.itemId);
      } finally {
        try {
          SigoMenuProbe.ackSelection(req.revision);
        } catch {
          // Non-fatal probe acknowledgement cleanup.
        }
      }
    });
  });
}

/** Returns the most recently opened popup menu snapshot (in-process probe). */
export function getLastPopupMenuSnapshot(): PopupMenuSnapshot {
  return lastPopup.snapshot;
}

/** Invokes the `onSelect` handler of an enabled item by `id` from the last popped menu. */
export function selectLastPopupMenuItem(id: string): boolean {
  const handler = lastPopup.handlers.get(id);
  if (!handler) return false;
  lastPopup = {
    ...lastPopup,
    snapshot: {
      ...lastPopup.snapshot,
      open: false,
      selectedId: id,
    },
  };
  handler();
  return true;
}

/**
 * Opens a native macOS popup menu (`NSMenu`) via `Menu.popup` while recording the menu model
 * for automation (`test.menu.snapshot` / `test.menu.select`).
 */
export async function popupMenu(
  entries: readonly DesktopMenuEntry[],
  options?: PopupMenuOptions,
): Promise<void> {
  ensureMenuProbeBridge();
  const handlers = new Map<string, () => void>();
  const serialized = serializeForProbe(entries, handlers);
  const nextRevision = lastPopup.snapshot.revision + 1;
  lastPopup = {
    snapshot: {
      open: true,
      revision: nextRevision,
      menuId: options?.menuId ?? null,
      items: serialized,
      selectedId: null,
    },
    handlers,
  };

  const automation = SigoShell.automationEnabled();
  if (automation) {
    try {
      SigoMenuProbe.recordPopup(
        JSON.stringify({ menuId: options?.menuId ?? null, items: serialized }),
      );
    } catch {
      // Automation probe recording is best-effort outside automation runtime.
    }
  }

  if (options?.skipNativePopup) return;

  try {
    const nshItems = toNshMenuItems(entries);
    if (options?.at) {
      await NshMenu.popup(nshItems, options.at);
    } else {
      await NshMenu.popup(nshItems);
    }
  } finally {
    lastPopup = {
      ...lastPopup,
      snapshot: {
        ...lastPopup.snapshot,
        open: false,
      },
    };
    if (automation) {
      try {
        SigoMenuProbe.markClosed();
      } catch {
        // Non-fatal cleanup when menu closes.
      }
    }
  }
}

interface ApplicationMenuController {
  lastSignature: string | null;
  handlers: Map<string, () => void>;
}

const appMenuState: ApplicationMenuController = {
  lastSignature: null,
  handlers: new Map(),
};

function buildApplicationMenuPlan(
  entries: readonly DesktopMenuEntry[],
  prefix: string,
  handlers: Map<string, () => void>,
): { signature: unknown[]; items: NshMenuItem[] } {
  const signature: unknown[] = [];
  const items: NshMenuItem[] = [];
  let index = 0;
  for (const entry of entries) {
    if (!entry) continue;
    const slotKey = `${prefix}/${index++}`;
    if (isSeparator(entry)) {
      signature.push({ t: "sep" });
      items.push({ type: "separator" });
      continue;
    }
    const resolvedIcon = resolveMenuIcon(entry.icon);
    const sub = entry.submenu
      ? buildApplicationMenuPlan(entry.submenu, slotKey, handlers)
      : undefined;
    if (entry.onSelect) {
      handlers.set(slotKey, entry.onSelect);
    }
    signature.push({
      t: "item",
      l: entry.label ?? null,
      r: entry.role ?? null,
      s: entry.shortcut ?? null,
      w: entry.when ?? null,
      d: entry.disabled === true,
      c: entry.checked ?? null,
      x: entry.destructive === true,
      sym: entry.symbol ?? null,
      ic: resolvedIcon !== undefined,
      sd: entry.statusDot ?? null,
      inl: entry.inline === true,
      hasFn: entry.onSelect !== undefined,
      sub: sub?.signature ?? null,
    });
    items.push({
      ...(entry.label !== undefined && { label: entry.label }),
      ...(entry.role !== undefined && { role: entry.role }),
      ...(entry.shortcut !== undefined && { shortcut: entry.shortcut }),
      ...(entry.when !== undefined && { when: entry.when }),
      ...(entry.disabled !== undefined && { disabled: entry.disabled }),
      ...(entry.checked !== undefined && { checked: entry.checked }),
      ...(entry.destructive !== undefined && { destructive: entry.destructive }),
      ...(resolvedIcon !== undefined && { icon: resolvedIcon }),
      ...(entry.symbol !== undefined && { symbol: entry.symbol }),
      ...(entry.inline !== undefined && { inline: entry.inline }),
      ...(sub !== undefined && { submenu: sub.items }),
      ...(entry.onSelect !== undefined && {
        onSelect: () => {
          appMenuState.handlers.get(slotKey)?.();
        },
      }),
    });
  }
  return { signature, items };
}

/**
 * Synchronizes the native macOS application menu bar with structural diff throttling.
 * Avoids rebuilding `NSMenu` on high-frequency updates (such as terminal title ticks) when
 * the menu structure is unchanged, while still routing callbacks to the latest handlers.
 *
 * Returns `true` if `Menu.setApplicationMenu` was invoked, `false` if skipped as unchanged.
 */
export function setApplicationMenuThrottled(
  entries: readonly DesktopMenuEntry[] | null,
  apply: (items: readonly NshMenuItem[] | null) => void = (next) =>
    NshMenu.setApplicationMenu(next),
): boolean {
  if (entries === null) {
    if (appMenuState.lastSignature === "null") return false;
    appMenuState.lastSignature = "null";
    appMenuState.handlers.clear();
    apply(null);
    return true;
  }

  const nextHandlers = new Map<string, () => void>();
  const plan = buildApplicationMenuPlan(entries, "root", nextHandlers);
  const nextSignature = JSON.stringify(plan.signature);
  appMenuState.handlers = nextHandlers;
  if (appMenuState.lastSignature === nextSignature) {
    return false;
  }
  appMenuState.lastSignature = nextSignature;
  apply(plan.items);
  return true;
}

/** Resets cached application menu diff state (for tests). */
export function resetApplicationMenuThrottle(): void {
  appMenuState.lastSignature = null;
  appMenuState.handlers.clear();
}

export interface ConfirmAlertOptions {
  readonly title: string;
  readonly description?: string;
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  readonly destructive?: boolean;
}

/**
 * Displays a native macOS `NSAlert` sheet via `nsh/base` `AlertDialog.show`. Automation builds
 * record its text for `test.alert.list`.
 */
export async function showAlertDialog(options: AlertDialogOptions): Promise<AlertDialogResult> {
  if (SigoShell.automationEnabled()) {
    SigoMenuProbe.recordAlert(options.title ?? "", options.description ?? "");
  }
  return NshAlertDialog.show(options);
}

/**
 * Convenience helper for native confirm / cancel alert sheets.
 */
export async function confirmAlert(options: ConfirmAlertOptions): Promise<boolean> {
  const actions: AlertDialogAction[] = [
    {
      id: "cancel",
      label: options.cancelLabel ?? "Cancel",
      role: "cancel",
    },
    {
      id: "confirm",
      label: options.confirmLabel,
      role: options.destructive ? "destructive" : "default",
    },
  ];
  const result = await showAlertDialog({
    title: options.title,
    ...(options.description !== undefined && { description: options.description }),
    actions,
    closeOnEscape: true,
  });
  return result.action === "confirm";
}
