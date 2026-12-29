import { type Accessor, computed, effect, type JSX, signal, View } from "nsh";
import type {
  ComputerFoldVm,
  ComputersSnapshot,
  LayoutShellSnapshot,
  MachineFoldVm,
  ScratchSnapshot,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  WaitingSliceVm,
  WebSurfaceSnapshot,
} from "sigo-native";

import { selectionOf } from "../navigation/page-selection.ts";
import { type Place, placeInFront } from "../navigation/places.ts";
import type { MainStageMode } from "../shell/slots.ts";
import { stageRoute } from "../web-surface/index.ts";
import { BotsList } from "./BotsList.tsx";
import { nativeSidebarActions, type SidebarActions } from "./sidebar-actions.ts";
import { currentTimeMs } from "./spaces-model.ts";
import { TerminalsList } from "./TerminalsList.tsx";
import { WorkspacesList } from "./WorkspacesList.tsx";

export interface DeskSidebarProps {
  readonly spaces: Accessor<SidebarSpacesSliceVm>;
  readonly computerFolds?: Accessor<readonly ComputerFoldVm[]>;
  readonly machineFolds?: Accessor<readonly MachineFoldVm[]>;
  readonly inbox?: Accessor<SidebarInboxSliceVm | undefined>;
  readonly bots?: Accessor<SidebarBotsSliceVm>;
  readonly waiting?: Accessor<WaitingSliceVm>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly stageMode: Accessor<MainStageMode>;
  readonly onOpenNewTerminal: () => void;
  /** Brings the sidebar into view when a command elsewhere is about one of its rows. */
  readonly onReveal?: () => void;
  /** Replaces native calls in tests and fixtures. */
  readonly actions?: Partial<SidebarActions>;
  readonly nowMs?: number;
  readonly skipNativePopup?: boolean;
}

/** Minutes are what a row shows, so half of one is soon enough. */
const CLOCK_MS = 30_000;

/**
 * The list of the Place in front (`DeskNavigation.dc.html`, decision 0227). All three stay mounted,
 * so a change of Place builds no row, and each keeps what is folded and how far it was scrolled.
 */
export function DeskSidebar(props: DeskSidebarProps) {
  const actions: SidebarActions = { ...nativeSidebarActions, ...props.actions };
  const clock = signal(currentTimeMs());
  effect(() => {
    const timer = setInterval(() => clock.set(currentTimeMs()), CLOCK_MS);
    return () => clearInterval(timer);
  });
  const nowMs = () => props.nowMs ?? clock();
  const webSurface = () => props.webSurface?.();
  const place = computed(() => placeInFront(webSurface()));
  const selection = computed(() =>
    selectionOf(stageRoute(webSurface()), props.bots?.().workspaces ?? []),
  );
  const skipNativePopup = Boolean(props.skipNativePopup);

  const list = (of: Place, content: JSX.Element) => (
    <View
      testID={`sidebar-list-${of}`}
      class="absolute inset-0 flex-col"
      style={{
        visibility: place() === of ? "visible" : "hidden",
        pointerEvents: place() === of ? "auto" : "none",
      }}
    >
      {content}
    </View>
  );

  return (
    <View testID="sidebar-list" class="relative flex-1 min-h-0">
      {props.bots
        ? list(
            "bots",
            <BotsList
              bots={props.bots}
              selection={selection}
              webSurface={webSurface}
              nowMs={nowMs}
              actions={actions}
              skipNativePopup={skipNativePopup}
            />,
          )
        : null}
      {list(
        "terminals",
        <TerminalsList
          spaces={props.spaces}
          signedIn={() => Boolean(props.bots?.().signedIn)}
          stageMode={props.stageMode}
          nowMs={nowMs}
          onOpenNewTerminal={props.onOpenNewTerminal}
          onReveal={() => {
            if (place() !== "terminals") actions.showTerminals();
            props.onReveal?.();
          }}
          actions={actions}
          skipNativePopup={skipNativePopup}
          {...(props.computerFolds ? { computerFolds: props.computerFolds } : {})}
          {...(props.machineFolds ? { machineFolds: props.machineFolds } : {})}
          {...(props.inbox ? { inbox: props.inbox } : {})}
          {...(props.waiting ? { waiting: props.waiting } : {})}
          {...(props.computers ? { computers: props.computers } : {})}
          {...(props.layout ? { layout: props.layout } : {})}
          {...(props.scratch ? { scratch: props.scratch } : {})}
          {...(props.webSurface ? { webSurface: props.webSurface } : {})}
        />,
      )}
      {list(
        "workspaces",
        <WorkspacesList
          bots={() => props.bots?.()}
          waiting={() => props.waiting?.()}
          selection={selection}
          webSurface={webSurface}
          actions={actions}
          skipNativePopup={skipNativePopup}
        />,
      )}
    </View>
  );
}
