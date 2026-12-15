import { explainerExternalLink, staticExplainerDocument } from "@sigo/explainers/client";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

const frameMessageSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("explainer-position"), y: z.number().finite().nonnegative() }),
  z.object({ kind: z.literal("explainer-link"), url: z.string().max(4096) }),
]);

export function ExplainerContentFrame({ html, version }: { html: string; version: number }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const lastPosition = useRef(0);
  const [document, setDocument] = useState<{ version: number; source: string | undefined }>();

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
    setDocument({ version, source: staticExplainerDocument(html, lastPosition.current) });
  }, [html, version]);

  if (!document) return null;
  if (!document.source) {
    return (
      <div
        role="status"
        className="grid flex-1 place-items-center bg-surface-ground p-8 text-fg-muted"
      >
        This version needs an isolated script runtime to open.
      </div>
    );
  }
  return (
    <iframe
      key={document.version}
      ref={frame}
      title="Explainer content"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={document.source}
      className="min-h-0 w-full flex-1 border-0 bg-surface-ground"
    />
  );
}
