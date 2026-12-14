import {
  READINESS_DOT_CLASSES,
  type AddProviderListGroup,
  type AddProviderListRow,
} from "@sigo/model-access/headless";
import { ChevronRight } from "lucide-react";

import { cn } from "../../../ui/index.ts";
import { ProviderMarkTile } from "./provider-marks.tsx";

export interface AddProviderListStepProps {
  readonly computerName: string;
  readonly groups: readonly AddProviderListGroup[];
  readonly onSelectRow: (row: AddProviderListRow) => void;
}

/** Step: `list` — grouped Coding plans, API keys, and Self-hosted picker (`DeskAddProvider`). */
export function AddProviderListStep({
  computerName,
  groups,
  onSelectRow,
}: AddProviderListStepProps) {
  return (
    <div data-slot="add-provider-list" className="flex flex-col gap-3.5">
      <p className="m-0 text-body leading-4.75 text-fg-muted">
        Connect a model on {computerName}. Bots on that computer can use it right away.
      </p>
      {groups.map((group) => (
        <section key={group.id} aria-label={group.label} className="flex flex-col gap-1.5">
          <h3 className="m-0 ml-1 text-label font-semibold text-fg-muted">{group.label}</h3>
          <div className="overflow-hidden rounded-card bg-fill-regular">
            {group.rows.map((row, index) => (
              <button
                key={`${row.kind}:${row.id}`}
                type="button"
                data-slot="add-provider-row"
                data-provider-kind={row.kind}
                data-provider-id={row.id}
                onClick={() => onSelectRow(row)}
                className={cn(
                  "flex min-h-14 w-full cursor-pointer items-center gap-3 border-0 bg-transparent px-3 py-2.5 text-left text-body text-fg transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset",
                  index > 0 && "border-t border-line-hair",
                )}
              >
                <ProviderMarkTile markId={row.markId} label={row.name} decorative />
                <span className="flex min-w-0 flex-1 flex-col gap-0.25 text-left">
                  <span className="leading-4.5 font-semibold text-fg">{row.name}</span>{" "}
                  <span className="text-label text-fg-muted">{row.description}</span>
                </span>
                {row.status && (
                  <>
                    {" "}
                    <span className="flex flex-none items-center gap-1.5 text-label text-fg-muted">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-1.75 flex-none rounded-capsule",
                          READINESS_DOT_CLASSES[row.status.tone],
                        )}
                      />
                      {row.status.label}
                    </span>
                  </>
                )}
                <ChevronRight aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
