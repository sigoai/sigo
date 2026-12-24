import { computerBrowserPath, terminalBrowserPath } from "@sigo/environment/contract";
import { useParams, useSearch } from "@tanstack/react-router";

import { buttonVariants, cn } from "../../ui/index.ts";
import { HomeLink, PlaceUnavailable } from "../computers/place-unavailable.tsx";

/** The same place in Sigo Desktop. */
function useDesktopHref(): string {
  const { environmentId = "", coreId, terminalId } = useParams({ strict: false });
  const { core, space } = useSearch({ strict: false });
  if (coreId && terminalId)
    return `sigo://workbench${terminalBrowserPath({ environmentId, coreId, terminalId })}`;
  const place = core && space ? `?${new URLSearchParams({ core, space }).toString()}` : "";
  return `sigo://workbench${computerBrowserPath(environmentId)}${place}`;
}

/** Stands where the computer, a Space or a terminal would show. */
export function WebWorkbenchClosedPage() {
  const href = useDesktopHref();
  return (
    <PlaceUnavailable
      heading="The workbench does not open in the browser yet"
      detail="Work in this computer's terminals with Sigo Desktop on your Mac or the Sigo app on your phone. In this browser you can use its Bots, your Workspaces and Settings."
    >
      <a href={href} className={cn(buttonVariants({ variant: "primary" }), "no-underline!")}>
        Open in Sigo Desktop
      </a>
      <HomeLink />
    </PlaceUnavailable>
  );
}
