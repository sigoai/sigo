import { DESKTOP_DOWNLOAD_URL } from "@sigo/accounts/contract";

import { buttonVariants, cn } from "../../ui/index.ts";
import { Brand } from "./account-chrome.tsx";

export function DesktopUpdatePage() {
  return (
    <div className="flex min-h-dvh flex-col bg-surface-ground font-sans text-body text-fg antialiased">
      <header data-layout="plain">
        <Brand />
      </header>
      <main className="mx-0 flex w-full max-w-none flex-1 items-start justify-center px-4 pt-22 pb-12">
        <section className="ring-hairline box-border flex w-full max-w-100 flex-col gap-6 rounded-panel bg-surface-card px-7 pt-8 pb-7 text-center shadow-rest ring-line-hair">
          <div className="flex flex-col gap-2">
            <h1 className="m-0 text-headline font-semibold tracking-[-0.01em]">
              Update Sigo Desktop
            </h1>
            <p className="m-0 text-body-lg text-fg-muted">
              Install the latest version of Sigo Desktop, then sign in again from Settings.
            </p>
          </div>
          <a
            href={DESKTOP_DOWNLOAD_URL}
            className={cn(buttonVariants({ variant: "primary", size: "large" }), "no-underline")}
          >
            Download Sigo Desktop
          </a>
        </section>
      </main>
    </div>
  );
}
