import { Overlay, Text, View, cleanup, effect, signal } from "nsh";
import {
  Toast as NshToast,
  ToastManager,
  ToastStack as NshToastStack,
  type Anchor,
  type ToastEntry,
  type ToastMotion,
} from "nsh/base";

import { Button, IconButton } from "./Button.tsx";
import { Icon, type IconName, type IconTone } from "./Icon.tsx";

export type ToastTone = "default" | "success" | "attention" | "danger";

export interface ToastAction {
  readonly label: string;
  readonly onPress: () => void;
}

export interface ToastRequest {
  readonly id?: string;
  readonly title: string;
  readonly description?: string;
  readonly tone?: ToastTone;
  readonly durationMs?: number;
  readonly action?: ToastAction;
}

interface StoredToastData {
  readonly title: string;
  readonly description?: string;
  readonly tone: ToastTone;
}

export interface DesktopToastItem {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly tone: ToastTone;
  readonly status: ToastEntry["status"];
  readonly action?: ToastAction;
}

const DEFAULT_DURATION_MS = 4500;
const TICK_INTERVAL_MS = 100;

const TONE_ICON: Readonly<Record<ToastTone, { name: IconName; tone: IconTone }>> = {
  default: { name: "info", tone: "muted" },
  success: { name: "check-circle-2", tone: "done" },
  attention: { name: "alert-triangle", tone: "attention" },
  danger: { name: "alert-circle", tone: "danger" },
};

export interface ToastController {
  readonly toasts: () => readonly DesktopToastItem[];
  readonly push: (request: ToastRequest) => string;
  readonly dismiss: (id: string) => boolean;
  readonly dismissAll: () => void;
  readonly setExpanded: (expanded: boolean) => void;
  readonly advance: () => void;
  readonly dispose: () => void;
}

/**
 * Creates a reactive toast controller backed by NSH's headless `ToastManager`.
 * Keeps non-JSON action callbacks in JS memory keyed by toast id.
 */
export function createToastController(options?: {
  limit?: number;
  motion?: ToastMotion;
}): ToastController {
  const limit = options?.limit ?? 4;
  const manager = new ToastManager(options?.motion ?? null);
  const actions = new Map<string, ToastAction>();
  const items = signal<readonly DesktopToastItem[]>([]);
  let nextId = 1;
  let expanded = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  function syncVisible() {
    const visible = manager.visible(limit);
    const activeIds = new Set(manager.entries().map((entry) => entry.id));
    for (const key of actions.keys()) {
      if (!activeIds.has(key)) actions.delete(key);
    }
    const next: DesktopToastItem[] = [];
    for (const entry of visible) {
      const raw = entry.value as Partial<StoredToastData> | null | undefined;
      const action = actions.get(entry.id);
      const item: DesktopToastItem = {
        id: entry.id,
        title: typeof raw?.title === "string" ? raw.title : "",
        ...(typeof raw?.description === "string" && { description: raw.description }),
        tone: raw?.tone ?? "default",
        status: entry.status,
        ...(action !== undefined && { action }),
      };
      next.push(item);
    }
    items.set(next);
    if (manager.isEmpty() && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function ensureTicker() {
    if (timer !== null) return;
    timer = setInterval(() => {
      const result = manager.advance(expanded);
      if (result.changed) syncVisible();
      if (manager.isEmpty() && timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    }, TICK_INTERVAL_MS);
  }

  function push(request: ToastRequest): string {
    const id = request.id ?? `toast-${nextId++}`;
    const payload: StoredToastData = {
      title: request.title,
      ...(request.description !== undefined && { description: request.description }),
      tone: request.tone ?? "default",
    };
    if (request.action) actions.set(id, request.action);
    else actions.delete(id);
    manager.push(id, payload, { timeout: request.durationMs ?? DEFAULT_DURATION_MS });
    syncVisible();
    ensureTicker();
    return id;
  }

  function dismiss(id: string): boolean {
    const changed = manager.dismiss(id);
    if (changed) {
      syncVisible();
      ensureTicker();
    }
    return changed;
  }

  function dismissAll() {
    const dismissed = manager.dismissAll();
    if (dismissed.length > 0) {
      syncVisible();
      ensureTicker();
    }
  }

  function setExpanded(nextExpanded: boolean) {
    expanded = nextExpanded;
  }

  function advance() {
    const result = manager.advance(expanded);
    if (result.changed) syncVisible();
  }

  function dispose() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    actions.clear();
    manager.dispose();
  }

  return {
    toasts: items,
    push,
    dismiss,
    dismissAll,
    setExpanded,
    advance,
    dispose,
  };
}

let defaultController: ToastController | null = null;

export function getDefaultToastController(): ToastController {
  if (defaultController === null) {
    defaultController = createToastController();
  }
  return defaultController;
}

/** Shows a toast notification in the default desktop `ToastViewport`. */
export function toast(request: ToastRequest): string {
  return getDefaultToastController().push(request);
}

/** Dismisses a single toast by id from the default desktop `ToastViewport`. */
export function dismissToast(id: string): boolean {
  return getDefaultToastController().dismiss(id);
}

/** Dismisses all active toasts from the default desktop `ToastViewport`. */
export function dismissAllToasts(): void {
  getDefaultToastController().dismissAll();
}

export interface ToastViewportProps {
  controller?: ToastController;
  placement?: Anchor;
  class?: string;
  testID?: string;
}

/**
 * Floating toast stack anchored above the workbench via `Overlay` + `ToastStack`.
 */
export function ToastViewport(props: ToastViewportProps) {
  const controller = () => props.controller ?? getDefaultToastController();

  effect(() => {
    const active = controller();
    cleanup(() => {
      active.setExpanded(false);
    });
  });

  return (
    <Overlay
      class="absolute inset-0 justify-end items-end p-4"
      style={{ pointerEvents: "box-none" }}
    >
      <NshToastStack
        placement={props.placement ?? "bottomRight"}
        class={props.class ? `w-[340px] ${props.class}` : "w-[340px]"}
        testID={props.testID ?? "toast-viewport"}
        onExpandedChange={(e) => controller().setExpanded(e.expanded)}
        onCancel={() => {
          const list = controller().toasts();
          const newest = list[list.length - 1];
          if (newest) controller().dismiss(newest.id);
        }}
      >
        <Each of={controller().toasts()} key={(item) => item.id}>
          {(item) => {
            const glyph = () => TONE_ICON[item().tone];
            const label = () => {
              const current = item();
              return current.description
                ? `${current.title}. ${current.description}`
                : current.title;
            };
            return (
              <NshToast
                transitionStatus={item().status}
                accessibilityLabel={label()}
                role={item().tone === "danger" || item().tone === "attention" ? "alert" : "status"}
                class="flex-row items-center gap-2.5 px-3 py-2.5 bg-surface-popover border border-line rounded-(--radius-card) corner-squircle select-none"
                startingClass="opacity-0 translate-y-2"
                endingClass="opacity-0 translate-y-1"
                testID={`toast-item-${item().id}`}
                onDismissRequest={() => controller().dismiss(item().id)}
              >
                <Icon name={glyph().name} size="md" tone={glyph().tone} />
                <View class="flex-1 flex-col gap-0.5">
                  <Text class="text-(--text-body-sm) text-fg-on-popover font-medium">
                    {item().title}
                  </Text>
                  {item().description !== undefined ? (
                    <Text class="text-(--text-label) text-fg-muted">{item().description}</Text>
                  ) : null}
                </View>
                {item().action !== undefined ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    label={item().action?.label ?? ""}
                    testID={`toast-action-${item().id}`}
                    onPress={() => {
                      const current = item();
                      current.action?.onPress();
                      controller().dismiss(current.id);
                    }}
                  />
                ) : null}
                <IconButton
                  icon="x"
                  size="sm"
                  accessibilityLabel="Dismiss notification"
                  testID={`toast-dismiss-${item().id}`}
                  onPress={() => controller().dismiss(item().id)}
                />
              </NshToast>
            );
          }}
        </Each>
      </NshToastStack>
    </Overlay>
  );
}

/** Says that something did not work; for a `catch`. */
export function toastFailure(title: string): () => void {
  return () => {
    toast({ title, tone: "danger" });
  };
}
