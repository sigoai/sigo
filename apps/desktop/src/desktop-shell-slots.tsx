import type { Accessor } from "nsh";
import {
  type ComputerSnapshot,
  type LayoutShellSnapshot,
  type ShellSnapshot,
  SigoComputer,
  type WebSurfaceSnapshot,
} from "sigo-native";

import {
  type CoreLostPhase,
  type DeskShellMainStageSlots,
  DeskStateCoreLostView,
  DeskStateEmptyWorkView,
  type EmptyWorkKind,
} from "./shell/index.ts";
import { WebSurfaceView } from "./web-surface/index.ts";
import { SplitTree } from "./workbench/split/SplitTree.tsx";

export interface ResolveMainStageSlotsInput {
  readonly customSlots?: DeskShellMainStageSlots | undefined;
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot> | undefined;
  readonly computerSnapshot?: Accessor<ComputerSnapshot> | undefined;
  readonly webSurface?: Accessor<WebSurfaceSnapshot> | undefined;
  readonly emptyWorkKind: Accessor<EmptyWorkKind>;
  readonly corePhase: Accessor<CoreLostPhase>;
  readonly onNewTerminal: () => void;
  readonly onOpenSettings: () => void;
}

export function resolveMainStageSlots(input: ResolveMainStageSlotsInput): DeskShellMainStageSlots {
  return {
    workbench:
      input.customSlots?.workbench ??
      ((stageProps: { readonly hidden: Accessor<boolean> }) =>
        input.layout ? (
          <SplitTree
            layout={input.layout}
            snapshot={input.snapshot}
            stageHidden={stageProps.hidden}
          />
        ) : null),
    emptyWork:
      input.customSlots?.emptyWork ??
      (() => (
        <DeskStateEmptyWorkView
          kind={input.emptyWorkKind}
          onNewTerminal={input.onNewTerminal}
          onFindAgain={() => {
            void SigoComputer.retry();
          }}
          onOpenSettings={input.onOpenSettings}
        />
      )),
    coreLost:
      input.customSlots?.coreLost ??
      (() => (
        <DeskStateCoreLostView
          phase={input.corePhase}
          socketPath={() => input.computerSnapshot?.().coreSocket ?? ""}
          onRetry={() => {
            void SigoComputer.retry();
          }}
          onUseAnotherSocket={input.onOpenSettings}
        />
      )),
    webSurface:
      input.customSlots?.webSurface ??
      ((surfaceProps: { readonly active: Accessor<boolean> }) =>
        input.webSurface ? (
          <WebSurfaceView webSurface={input.webSurface} active={surfaceProps.active} />
        ) : null),
  };
}
