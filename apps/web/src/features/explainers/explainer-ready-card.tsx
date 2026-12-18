import type { ExplainerSummary } from "@sigo/explainers/contract";
import { sameTerminalReference, type TerminalReference } from "@sigo/terminals/contract";
import { X } from "lucide-react";
import { createContext, use, useLayoutEffect, useRef, type RefObject } from "react";

import { Button, cn } from "../../ui/index.ts";
import { useShortcut, useShortcutHint } from "../workbench/shortcuts.ts";
import { TERMINAL_TYPED } from "../workbench/terminal-typed.ts";
import { ExplainerThumbnail, type ExplainerAccess } from "./explainer-discovery.tsx";
import { useOwnerExplainers } from "./owner-explainers.tsx";
import { useExplainerCornerPlacement } from "./use-explainer-corner-placement.ts";

export const OpenReadyExplainer = createContext<
  ((item: ExplainerSummary, reference: TerminalReference) => boolean) | null
>(null);

export function TerminalExplainerReady({
  reference,
  viewport,
}: {
  reference: TerminalReference;
  viewport: RefObject<HTMLElement | null>;
}) {
  const owner = useOwnerExplainers();
  const open = use(OpenReadyExplainer);
  const item = owner?.ready
    .filter(
      ({ publicationTerminal }) =>
        publicationTerminal &&
        sameTerminalReference(
          {
            environmentId: publicationTerminal.environmentId,
            coreId: publicationTerminal.coreId,
            terminalId: publicationTerminal.address,
          },
          reference,
        ),
    )
    .reduce<ExplainerSummary | undefined>(
      (newest, candidate) =>
        !newest || candidate.updatedAt > newest.updatedAt ? candidate : newest,
      undefined,
    );
  if (!owner || !item || !open) return null;
  return (
    <ReadyCard
      item={item}
      access={owner.access}
      viewport={viewport}
      onDismiss={() => owner.dismiss(item)}
      onOpen={() => {
        if (!open(item, reference)) return false;
        owner.dismiss(item);
        return true;
      }}
    />
  );
}

function ReadyCard({
  item,
  access,
  viewport,
  onDismiss,
  onOpen,
}: {
  item: ExplainerSummary;
  access: ExplainerAccess;
  viewport: RefObject<HTMLElement | null>;
  onDismiss: () => void;
  onOpen: () => boolean;
}) {
  const card = useRef<HTMLElement>(null);
  const placement = useExplainerCornerPlacement(viewport, card);
  const hint = useShortcutHint("open-ready-explainer");
  useShortcut(
    "open-ready-explainer",
    () => {
      if (!onOpen()) return false;
    },
    {
      viewport,
      available: placement !== undefined,
      target: item.title,
    },
  );

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    element.addEventListener(TERMINAL_TYPED, onDismiss);
    return () => element.removeEventListener(TERMINAL_TYPED, onDismiss);
  }, [viewport, onDismiss]);

  return (
    <aside
      ref={card}
      data-slot="explainer-ready-card"
      aria-label="Explainer ready"
      style={{ bottom: placement?.bottom }}
      className={cn(
        "absolute end-shell-gap bottom-shell-gap z-10 w-explainer-ready-w max-w-[calc(100%-var(--shell-gap))] rounded-panel bg-surface-popover p-shell-gap text-fg-on-popover shadow-overlay ring-1 ring-line-overlay",
        !placement && "invisible",
      )}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => event.stopPropagation()}
    >
      <div
        data-explainer-corner-preview
        className={cn("h-explainer-ready-preview-h", placement?.compact && "invisible absolute")}
      >
        <ExplainerThumbnail item={item} access={access} ready />
      </div>
      <div data-explainer-corner-details className="flex items-center gap-2 px-1 ps-2 pt-2.5 pb-1">
        <div className="min-w-0 flex-1" role="status">
          <div className="truncate text-body font-semibold">{item.title}</div>
          <div className="text-body-sm text-fg-muted">Explainer ready</div>
        </div>
        <Button type="button" variant="secondary" size="small" onClick={onOpen}>
          Open {hint && <kbd className="text-body-sm text-fg-muted">{hint}</kbd>}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="small"
          iconOnly
          aria-label="Dismiss"
          onClick={onDismiss}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
    </aside>
  );
}
