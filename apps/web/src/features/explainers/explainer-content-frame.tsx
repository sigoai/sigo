import { explainerExternalLink, staticExplainerDocument } from "@sigo/explainers/client";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

const frameMessageSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("explainer-position"), y: z.number().finite().nonnegative() }),
  z.object({ kind: z.literal("explainer-link"), url: z.string().max(4096) }),
]);

export function ExplainerContentFrame({
  html,
  version,
  source,
  changeOrder,
  searchMatch,
  inactive = false,
}: {
  html: string;
  version: number;
  source?: string;
  changeOrder?: number;
  searchMatch?: string | undefined;
  inactive?: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const lastPosition = useRef(0);
  const [document, setDocument] = useState<{ version: number; source: string }>();

  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin !== "null" || event.source !== frame.current?.contentWindow) return;
      const parsed = frameMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      if (parsed.data.kind === "explainer-position") {
        lastPosition.current = parsed.data.y;
      } else {
        const href = explainerExternalLink(parsed.data.url);
        if (href) window.open(href, "_blank", "noopener,noreferrer");
      }
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);

  useEffect(() => {
    setDocument({
      version,
      source: staticExplainerDocument(html, lastPosition.current, searchMatch),
    });
  }, [html, version, searchMatch]);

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
