import { modeOf, tokenColor, type Mode } from "@sigo/design-tokens";
import { comparedExplainerDocument } from "@sigo/explainers/client";
import type { ExplainerVersion } from "@sigo/explainers/contract";
import { ChevronDown, ChevronUp, Columns2 } from "lucide-react";
import { useState } from "react";

import { Button } from "../../ui/index.ts";
import { useResolvedTheme } from "../settings/appearance.ts";
import { ExplainerContentFrame } from "./explainer-content-frame.tsx";

export function ExplainerComparison({
  first,
  second,
  onDone,
  onEscape,
}: {
  first: ExplainerVersion;
  second: ExplainerVersion;
  onDone: () => void;
  onEscape?: (() => void) | undefined;
}) {
  const [order, setOrder] = useState(1);
  const mode = modeOf("web", useResolvedTheme());
  const view = comparedExplainerDocument(
    first.html,
    second.html,
    {
      added: changeColor("fill-diff-added", mode),
      removed: changeColor("fill-diff-removed", mode),
    },
    onEscape !== undefined,
  );
  const count = view.added + view.removed;
  return (
    <>
      <div className="flex min-h-11.5 shrink-0 flex-wrap items-center gap-2 border-b border-line-hair bg-fill-faint px-5 py-1.5 text-body">
        <Columns2 className="size-4" aria-hidden="true" />
        <div className="flex-1">
          <strong className="font-semibold">
            v{first.version} to v{second.version}
          </strong>
          <span className="ms-1 text-fg-muted">
            {count
              ? `${view.added} ${view.added === 1 ? "passage" : "passages"} added, ${view.removed} removed`
              : "No passages changed"}
          </span>
        </div>
        {count > 0 && (
          <>
            <Button
              type="button"
              size="small"
              variant="ghost"
              iconOnly
              aria-label="Previous change"
              disabled={order <= 1}
              onClick={() => setOrder(order - 1)}
            >
              <ChevronUp aria-hidden="true" />
            </Button>
            <span role="status" className="text-body-sm text-fg-muted">
              {order} of {count}
            </span>
            <Button
              type="button"
              size="small"
              variant="ghost"
              iconOnly
              aria-label="Next change"
              disabled={order >= count}
              onClick={() => setOrder(order + 1)}
            >
              <ChevronDown aria-hidden="true" />
            </Button>
          </>
        )}
        <Button type="button" size="small" onClick={onDone}>
          Done
        </Button>
      </div>

      <ExplainerContentFrame
        html={second.html}
        version={second.version}
        source={view.source}
        changeOrder={order}
        onEscape={onEscape}
      />
    </>
  );
}

function changeColor(name: string, mode: Mode): string {
  const color = tokenColor(name, mode);
  return color ? `color(srgb ${color.r} ${color.g} ${color.b} / ${color.alpha})` : "";
}
