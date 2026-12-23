import { type Accessor, computed, effect, untracked } from "nsh";
import { Window, type WindowState } from "nsh/desktop";
import {
  type LayoutShellSnapshot,
  SigoLayout,
  SigoUpdater,
  SigoWebSurface,
  type UpdateHandoffReceipt,
  type WebSurfaceSnapshot,
  type WindowBounds,
} from "sigo-native";

const WORKBENCH_ROUTE = "/computers/local";
/** Home is native, so no Web route names it. */
const HOME_ROUTE = "/home";
/** Moving a window or stepping through Tabs settles before it is reported. */
const REPORT_DELAY_MS = 300;
/** The core may be away after the restart. The page then comes back without the Tab. */
const LAYOUT_WAIT_MS = 5000;

/** The route that brings back what the main window shows. A Peek belongs to the panes under it. */
export function handoffRoute(
  web: Pick<WebSurfaceSnapshot, "presentation" | "activeRoute">,
): string {
  if (web.presentation.kind === "home") return HOME_ROUTE;
  return web.presentation.kind === "page" ? web.activeRoute : WORKBENCH_ROUTE;
}

export interface HandoffActions {
  readonly selectTab: (tabId: string) => Promise<unknown>;
  readonly showHome: () => Promise<unknown>;
  readonly openPage: (route: string) => Promise<unknown>;
}

const nativeActions: HandoffActions = {
  selectTab: (tabId) => SigoLayout.dispatch(JSON.stringify({ type: "selectTab", tabId })),
  showHome: () => SigoWebSurface.showHome(),
  openPage: (route) => SigoWebSurface.openTab("", route, ""),
};

/**
 * Selects the Tab, then opens the page over it: selecting a Tab brings the panes forward.
 * `onWorkbench` tells whether the user is still where Sigo started.
 */
export async function restoreView(
  receipt: Pick<UpdateHandoffReceipt, "route" | "activeTab">,
  activeTabId: string,
  onWorkbench: () => boolean,
  actions: HandoffActions = nativeActions,
): Promise<void> {
  if (!onWorkbench()) return;
  if (activeTabId && receipt.activeTab && receipt.activeTab !== activeTabId) {
    await actions.selectTab(receipt.activeTab);
  }
  if (receipt.route === WORKBENCH_ROUTE || !onWorkbench()) return;
  await (receipt.route === HOME_ROUTE ? actions.showHome() : actions.openPage(receipt.route));
}

function readReceipt(): UpdateHandoffReceipt | null {
  try {
    return SigoUpdater.restoredHandoff();
  } catch {
    // Without a receipt Sigo opens as after any other launch.
    return null;
  }
}

function placedBounds(state: WindowState): WindowBounds {
  const { origin, size } = state.placement.bounds;
  return {
    x: Math.round(origin.x),
    y: Math.round(origin.y),
    width: Math.round(size.width),
    height: Math.round(size.height),
  };
}

export interface UpdateHandoffProps {
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly webSurface: Accessor<WebSurfaceSnapshot>;
}

/**
 * Brings back the view of the main window after an update restart, and reports it for the next one
 * (`DP-125`). It draws nothing. A closed window reports nothing, so its last view stays recorded.
 */
export function UpdateHandoff(props: UpdateHandoffProps) {
  const windowState = computed(() => Window.get("main")?.state() ?? null);
  const windowOpen = computed(() => windowState() !== null);
  const layoutReady = computed(() => props.layout().connected && props.layout().spaces.length > 0);

  // Applied once per launch; null when nothing waits.
  let pending = readReceipt();

  const restoreWindow = ({ windowBounds }: UpdateHandoffReceipt) => {
    const main = Window.get("main");
    const placement = main?.state()?.placement;
    if (!windowBounds || !main || !placement) return;
    main.setPlacement({
      ...placement,
      bounds: {
        origin: { x: windowBounds.x, y: windowBounds.y },
        size: { width: windowBounds.width, height: windowBounds.height },
      },
    });
  };
  const restorePage = () => {
    if (!pending) return;
    const receipt = pending;
    pending = null;
    const onWorkbench = () => untracked(props.webSurface).presentation.kind === "workbench";
    void restoreView(receipt, untracked(props.layout).activeTabId, onWorkbench).catch(() => {
      // The Tab or page is gone. The user sees the workbench instead.
    });
  };

  let windowRestored = false;
  effect(() => {
    if (!windowOpen() || !pending) return;
    if (!windowRestored) {
      windowRestored = true;
      const receipt = pending;
      untracked(() => restoreWindow(receipt));
    }
    if (layoutReady()) {
      restorePage();
      return;
    }
    const timer = setTimeout(restorePage, LAYOUT_WAIT_MS);
    return () => clearTimeout(timer);
  });

  // The layout publishes far more often than its active Tab changes, so compare one plain value.
  const context = computed(() => {
    const state = windowState();
    if (!state) return "";
    const bounds = placedBounds(state);
    return JSON.stringify([
      handoffRoute(props.webSurface()),
      props.layout().activeTabId,
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
    ]);
  });
  let lastTab = "";
  effect(() => {
    if (!context()) return;
    const timer = setTimeout(() => {
      const state = untracked(windowState);
      if (!state) return;
      const route = handoffRoute(untracked(props.webSurface));
      // Without a core there is no active Tab. The last one is still where the user was.
      lastTab = untracked(props.layout).activeTabId || lastTab;
      SigoUpdater.recordWindowContext(route, lastTab, placedBounds(state));
    }, REPORT_DELAY_MS);
    return () => clearTimeout(timer);
  });

  return null;
}
