import { parsePageAddress } from "@sigo/commands";
import { type Accessor, computed } from "nsh";
import type { LayoutShellSnapshot, SidebarSpacesSliceVm, WebSurfaceSnapshot } from "sigo-native";

import type { MainStageMode } from "../shell/slots.ts";
import { terminalInFront } from "../shell/terminal-ref.ts";
import { stageRoute } from "../web-surface/index.ts";
import { isInFront, type SidebarRow, spaceKey, terminalAgentKey } from "./sidebar-row.ts";

/**
 * What is in front, as keys of rows. It stays out of the lists of rows: a click changes only this,
 * and must not build a row anew.
 */
export function createSidebarFront(props: {
  readonly spaces: Accessor<SidebarSpacesSliceVm>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly stageMode: Accessor<MainStageMode>;
}) {
  const route = computed(() => stageRoute(props.webSurface?.()));
  const page = computed(() => parsePageAddress(route()));
  const workInView = computed(() => {
    const mode = props.stageMode();
    return route() === "" && (mode === "workbench" || mode === "emptyWork");
  });
  const agent = computed(() => {
    const terminal = workInView() ? terminalInFront(props.layout?.()) : null;
    return terminal ? terminalAgentKey(terminal) : "";
  });
  const space = computed(() => {
    const { activeEnvironmentId, activeCoreId, activeSpaceId } = props.spaces();
    if (!workInView()) return "";
    return spaceKey({
      environmentId: activeEnvironmentId,
      coreId: activeCoreId,
      spaceId: activeSpaceId,
    });
  });
  const has = (row: SidebarRow) => isInFront(row, { agent: agent(), space: space(), page: page() });
  return { page, agent, has };
}
