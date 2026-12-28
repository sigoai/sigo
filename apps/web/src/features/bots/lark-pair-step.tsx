import type { LarkPairing } from "@sigo/chat-apps/headless";
import { Check, Copy } from "lucide-react";

import { cn, useCopied } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import { QrCode } from "../../ui/qr-code.tsx";

export const CODE_NOT_COPIED = "Could not copy the code. Select it instead.";
/** Small words that explain something in the setup. */
export const HINT = "m-0 text-label text-pretty text-fg-subtle";

/** The fourth step: the code to send, and two ways to the chat where it is sent. */
export function PairStep({ body }: { readonly body: LarkPairing }) {
  const [copied, copy] = useCopied();
  const { code } = body;
  return (
    <div className="mt-2.5 flex flex-wrap gap-5">
      <div className="min-w-0 flex-1 basis-40">
        <p className="m-0 mt-1 text-body text-pretty text-fg-muted">{body.ask}</p>
        <p className="m-0 mt-1.5 flex items-center gap-1 font-mono text-display-sm font-medium tracking-wider text-fg tabular-nums">
          {code ? (
            <>
              {/* A new code takes the place of an old one, which a screen reader hears. */}
              <span role="status" aria-label={`Pairing code ${code.shown}`}>
                {code.shown}
              </span>
              <button
                type="button"
                aria-label={copied ? "Copied the code" : "Copy the code"}
                onClick={() => copy(() => copyText(code.digits, CODE_NOT_COPIED))}
                className="grid size-7 cursor-pointer place-items-center rounded-row border-0 bg-transparent text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                {copied ? (
                  <Check aria-hidden="true" className="size-3.5" />
                ) : (
                  <Copy aria-hidden="true" className="size-3.5" />
                )}
              </button>
            </>
          ) : (
            <span aria-hidden="true" className="text-fg-subtle">
              --- ---
            </span>
          )}
        </p>
        <p className={cn(HINT, "mt-1.5")}>{body.hint}</p>
      </div>
      <div className="flex w-33 flex-none flex-col">
        {code ? (
          <QrCode link={code.url} label="QR code that opens the chat in Lark" compact />
        ) : (
          <div className="size-33 rounded-inner bg-fill-faint" />
        )}
        <p className={cn(HINT, "mt-2 text-center")}>{body.scan}</p>
      </div>
    </div>
  );
}
