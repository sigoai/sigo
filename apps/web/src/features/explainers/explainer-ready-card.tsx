import type { ExplainerSummary } from "@sigo/explainers/contract";
import { sameTerminalReference, type TerminalReference } from "@sigo/terminals/contract";
import { X } from "lucide-react";
import { createContext, use, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { Button, cn } from "../../ui/index.ts";
import { useShortcut, useShortcutHint } from "../workbench/shortcuts.ts";
import { TERMINAL_TYPED } from "../workbench/terminal-typed.ts";
import { ExplainerThumbnail, type ExplainerAccess } from "./explainer-discovery.tsx";
import { useOwnerExplainers } from "./owner-explainers.tsx";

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
        publicationTerminal && sameTerminalReference(publicationTerminal, reference),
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

type Placement = { compact: boolean; bottom: number };

function safePlacement(viewport: HTMLElement, card: HTMLElement): Placement | undefined {
  const caret = viewport.querySelector("textarea");
  if (!caret) return undefined;
  const bounds = viewport.getBoundingClientRect();
  const input = caret.getBoundingClientRect();
  const shell = card.offsetParent?.getBoundingClientRect();
  if (!shell || bounds.height === 0) return undefined;
  // The textarea follows the actual VT cursor, even when the application hides it.
  const style = getComputedStyle(card);
  const gap = Number.parseFloat(style.insetInlineEnd) || 0;
  const details = card.querySelector<HTMLElement>("[data-ready-details]");
  const preview = card.querySelector<HTMLElement>("[data-ready-preview]");
  if (!details || !preview) return undefined;
  const compact =
    details.offsetHeight +
    Number.parseFloat(style.paddingTop) +
    Number.parseFloat(style.paddingBottom);
  const full = compact + preview.offsetHeight;
  const above = Math.min(bounds.bottom, input.top) - shell.top - gap * 2;
  const below = shell.bottom - Math.max(bounds.top, input.bottom) - gap * 2;
  if (below >= full) return { compact: false, bottom: gap };
  if (above >= full) return { compact: false, bottom: Math.ceil(shell.bottom - input.top + gap) };
  if (below >= compact) return { compact: true, bottom: gap };
  if (above >= compact) return { compact: true, bottom: Math.ceil(shell.bottom - input.top + gap) };
  return undefined;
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
  const [placement, setPlacement] = useState<Placement>();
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
    const overlay = card.current;
    if (!element || !overlay) return;
    function measure() {
      if (!element || !overlay) return;
      const next = safePlacement(element, overlay);
      setPlacement((last) =>
        last?.compact === next?.compact && last?.bottom === next?.bottom ? last : next,
      );
    }
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    const mutation = new MutationObserver(measure);
    mutation.observe(element, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style"],
    });
    element.addEventListener("scroll", measure);
    measure();
    return () => {
      resize.disconnect();
      mutation.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [viewport]);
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
        data-ready-preview
        className={cn("h-explainer-ready-preview-h", placement?.compact && "invisible absolute")}
      >
        <ExplainerThumbnail item={item} access={access} ready />
      </div>
      <div data-ready-details className="flex items-center gap-2 px-1 ps-2 pt-2.5 pb-1">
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
