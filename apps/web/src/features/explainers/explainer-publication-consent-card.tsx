import { useId } from "react";

import { Button } from "../../ui/button.tsx";
import type { ConsentChoice } from "./explainer-publication-consent-rpc.ts";

export function ExplainerPublicationConsentCard({
  title,
  platform,
  onDecide,
  busy = false,
  failed = false,
  compact = false,
}: {
  title: string;
  platform: "Mac" | "Computer";
  onDecide: (choice: ConsentChoice) => void;
  busy?: boolean;
  failed?: boolean;
  compact?: boolean;
}) {
  const label = useId();
  return (
    <section
      aria-labelledby={label}
      aria-busy={busy}
      className="grid w-full min-w-0 gap-2 rounded-panel bg-surface-popover p-2 text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
      data-slot="explainer-publication-consent"
      data-explainer-corner-surface
    >
      <div
        data-explainer-corner-preview
        aria-hidden={compact}
        className={`grid min-h-16 place-items-center rounded-card bg-surface-ground p-3 text-center ring-1 ring-line ${compact ? "invisible absolute" : ""}`}
      >
        <span className="line-clamp-3 font-semibold wrap-anywhere">{title}</span>
      </div>
      <div className="grid gap-2 px-2 pt-2 pb-1.5" data-explainer-corner-details>
        <span className="text-label font-medium text-status-attention">Needs you</span>
        <h2 id={label} className="m-0 text-body font-semibold">
          Keep Explainers on Sigo?
        </h2>
        <p className="m-0 text-label leading-4.5 text-fg-muted">
          Explainers are stored on Sigo so you can open them on any device. They are not end-to-end
          encrypted.
        </p>
        <div className="mt-1.5 flex flex-wrap gap-2">
          <Button
            className="h-7.5 flex-1"
            disabled={busy}
            onClick={() => onDecide("keep-local")}
            type="button"
          >
            {platform === "Mac" ? "Keep on this Mac" : "Keep on this Computer"}
          </Button>
          <Button
            className="h-7.5 flex-1"
            disabled={busy}
            onClick={() => onDecide("upload")}
            type="button"
            variant="primary"
          >
            Keep on Sigo
          </Button>
        </div>
        {failed && (
          <p role="alert" className="m-0 text-label text-fg-muted">
            Could not confirm your choice. Check this request before trying again.
          </p>
        )}
      </div>
    </section>
  );
}
