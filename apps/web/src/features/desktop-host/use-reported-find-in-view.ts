import { useStore } from "@sigo/state/react";
import { useEffect } from "react";

import { hostTargets } from "../keyboard/shortcut-registry.ts";
import type { DesktopHost } from "./desktop-host.ts";

/** Tells native whether `Find in view` opens something now. The address does not: Updates and a Project have no list. */
export function useReportedFindInView(desktopHost: DesktopHost | undefined): void {
  const available = useStore(hostTargets, (targets) => targets.has("find-in-view"));
  useEffect(() => desktopHost?.client.reportFindInView(available), [desktopHost, available]);
}
