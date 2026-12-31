import { type Accessor, cleanup, effect, Overlay, signal } from "nsh";
import {
  Toast as NshToast,
  ToastManager,
  ToastStack as NshToastStack,
  type ToastEntry,
} from "nsh/base";

import { noticeBottom, NoticeCard, takeNoticeTurn } from "./Notice.tsx";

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
/** The one that shows, and the one that is on its way out. */
const VISIBLE_LIMIT = 2;
/** From the edge of the window to the page. */
const PAGE_GAP = 8;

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
export function createToastController(): ToastController {
  const manager = new ToastManager(null);
  const actions = new Map<string, ToastAction>();
  const items = signal<readonly DesktopToastItem[]>([]);
  let nextId = 1;
  let expanded = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  function syncVisible() {
    const visible = manager.visible(VISIBLE_LIMIT);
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
    // A new notice replaces the last one (rule M8).
    for (const entry of manager.entries()) if (entry.id !== id) manager.dismiss(entry.id);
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
  /** Where the page starts, so the notice is at its center and not at that of the window. */
  pageLeft?: Accessor<number>;
  testID?: string;
}

/** What just happened, at the bottom center of the page and over everything in it (rule M8). */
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
      class="absolute inset-0 justify-end items-center px-4 antialiased"
      style={{
        pointerEvents: "box-none",
        left: props.pageLeft?.() ?? 0,
        right: PAGE_GAP,
        paddingBottom: noticeBottom() + PAGE_GAP,
      }}
    >
      <NshToastStack
        placement="bottomCenter"
        class="w-full max-w-[560px]"
        testID={props.testID ?? "toast-viewport"}
        onExpandedChange={(e) => controller().setExpanded(e.expanded)}
        onCancel={() => {
          const newest = controller().toasts().at(-1);
          if (newest) controller().dismiss(newest.id);
        }}
      >
        <Each of={controller().toasts()} key={(item) => item.id}>
          {(item) => {
            // The notices under it step aside while it is there.
            takeNoticeTurn();
            return (
              <NshToast
                transitionStatus={item().status}
                accessibilityLabel={
                  item().description ? `${item().title}. ${item().description}` : item().title
                }
                role={item().tone === "danger" || item().tone === "attention" ? "alert" : "status"}
                class="items-center select-none"
                startingClass="opacity-0 translate-y-2"
                endingClass="opacity-0 translate-y-1"
                testID={`toast-item-${item().id}`}
                onDismissRequest={() => controller().dismiss(item().id)}
              >
                {() => {
                  const { id, title, description, action } = item();
                  return (
                    <NoticeCard
                      text={title}
                      detail={description}
                      action={
                        action && {
                          label: action.label,
                          testID: `toast-action-${id}`,
                          onPress: () => {
                            action.onPress();
                            controller().dismiss(id);
                          },
                        }
                      }
                      onClose={() => controller().dismiss(id)}
                    />
                  );
                }}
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
