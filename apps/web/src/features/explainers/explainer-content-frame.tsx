import { explainerExternalLink, staticExplainerDocument } from "@sigo/explainers/client";
import {
  selectionLocationSchema,
  selectionPageSchema,
  selectionRectSchema,
  type SelectionLocation,
  type SelectionPage,
  type SelectionRect,
} from "@sigo/explainers/contract";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

const frameMessageSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("explainer-position"), y: z.number().finite().nonnegative() }),
  z.object({ kind: z.literal("explainer-escape") }),
  z.object({ kind: z.literal("explainer-link"), url: z.string().max(4096) }),
  z.object({ kind: z.literal("explainer-selection-page"), page: selectionPageSchema }),
  z.object({
    kind: z.literal("explainer-selection"),
    location: selectionLocationSchema,
    rect: selectionRectSchema,
  }),
  z.object({ kind: z.literal("explainer-selection-position"), rect: selectionRectSchema }),
  z.object({ kind: z.literal("explainer-selection-clear") }),
]);

export interface ExplainerFrameSelection {
  version: number;
  location: SelectionLocation;
  rect: SelectionRect;
}

export function ExplainerContentFrame({
  html,
  version,
  source,
  changeOrder,
  searchMatch,
  inactive = false,
  marks,
  onPage,
  onSelection,
  onMove,
  onEscape,
}: {
  html: string;
  version: number;
  source?: string;
  changeOrder?: number;
  searchMatch?: string | undefined;
  inactive?: boolean;
  marks?: SelectionLocation[];
  onPage?: (model: { version: number; page: SelectionPage }) => void;
  onSelection?: (selection: ExplainerFrameSelection | undefined) => void;
  onMove?: (rect: SelectionRect) => void;
  onEscape?: (() => void) | undefined;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const lastPosition = useRef(0);
  const [document, setDocument] = useState<{ version: number; source: string }>();

  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin !== "null" || event.source !== frame.current?.contentWindow) return;
      const parsed = frameMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      switch (message.kind) {
        case "explainer-escape":
          if (!inactive && window.document.activeElement === frame.current) onEscape?.();
          break;
        case "explainer-position":
          lastPosition.current = message.y;
          break;
        case "explainer-link": {
          const href = explainerExternalLink(message.url);
          if (href) window.open(href, "_blank", "noopener,noreferrer");
          break;
        }
        case "explainer-selection-page":
          if (document?.version === version) onPage?.({ version, page: message.page });
          break;
        case "explainer-selection":
          if (document?.version === version)
            onSelection?.({ version, location: message.location, rect: message.rect });
          break;
        case "explainer-selection-position":
          if (document?.version === version) onMove?.(message.rect);
          break;
        case "explainer-selection-clear":
          onSelection?.(undefined);
      }
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [document?.version, version, inactive, onEscape, onMove, onPage, onSelection]);

  const overlay = onEscape !== undefined;
  useEffect(() => {
    setDocument({
      version,
      source: staticExplainerDocument(html, lastPosition.current, searchMatch, false, overlay),
    });
  }, [html, version, searchMatch, overlay]);

  useEffect(() => {
    if (document?.version === version && marks)
      frame.current?.contentWindow?.postMessage({ kind: "explainer-marks", locations: marks }, "*");
  }, [document?.version, version, marks]);

  useEffect(() => {
    if (changeOrder !== undefined)
      frame.current?.contentWindow?.postMessage(
        { kind: "explainer-change", order: changeOrder },
        "*",
      );
  }, [changeOrder]);

  if (!source && !document) return null;
  return (
    <iframe
      key={document?.version ?? version}
      ref={frame}
      title={inactive ? "Stored reading position" : "Explainer content"}
      hidden={inactive}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={source ?? document?.source}
      onLoad={() => {
        if (changeOrder !== undefined)
          frame.current?.contentWindow?.postMessage(
            { kind: "explainer-change", order: changeOrder },
            "*",
          );
      }}
      className={inactive ? "hidden" : "min-h-0 w-full flex-1 border-0 bg-surface-ground"}
    />
  );
}
