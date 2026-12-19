import type { ManualOrderEdge } from "@sigo/tasks/contract";

import { DropdownMenuItem } from "../../ui/index.ts";

export function ManualOrderMenuItems({
  onMove,
}: {
  readonly onMove: (edge: ManualOrderEdge) => void;
}) {
  return (
    <>
      <DropdownMenuItem onSelect={() => onMove("top")}>Move to top</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onMove("bottom")}>Move to bottom</DropdownMenuItem>
    </>
  );
}
