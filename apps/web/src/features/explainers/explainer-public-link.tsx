import { Ellipsis, Globe2 } from "lucide-react";
import { useState } from "react";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/dialog.tsx";
import {
  Button,
  buttonVariants,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Switch,
  toast,
} from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import type { useExplainerPublicLink } from "./use-explainer-public-link.ts";

type PublicLink = ReturnType<typeof useExplainerPublicLink>;

const removalDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export function ExplainerPublicLinkRow({
  publicLink,
  audienceName,
}: {
  publicLink: PublicLink;
  audienceName?: string | undefined;
}) {
  const { status, review, change } = publicLink;
  const [reviewOpen, setReviewOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<"off" | "reset" | null>(null);
  const desktop = useDesktopBridge();
  if (!status.data) return null;
  const { link, latest, origin, removedAt } = status.data;
  if (removedAt != null) {
    return (
      <div className="flex items-start gap-2.5 border-t border-line pt-3">
        <span className="grid size-8 shrink-0 place-content-center rounded-inner bg-fill-regular text-fg-muted">
          <Globe2 className="size-4" aria-hidden="true" />
        </span>
        <div className="grid min-w-0 flex-1 gap-2">
          <div>
            <div className="font-medium">Public link</div>
            <p className="m-0 text-body-sm text-fg-muted">
              Turned off by Sigo on {removalDate.format(removedAt)}
            </p>
          </div>
          <div className="flex items-center gap-3" role="status">
            <p className="m-0 flex-1 text-body-sm text-fg-muted">
              {audienceName
                ? `It was reported. Your page and ${audienceName} are not affected.`
                : "It was reported. Your private page is still available."}
            </p>
            <a
              className={cn(
                buttonVariants({ size: "small", variant: "secondary" }),
                "text-fg! no-underline",
              )}
              href="mailto:forsigner@gmail.com?subject=Public%20Explainer%20takedown"
            >
              Contact us
            </a>
          </div>
        </div>
      </div>
    );
  }
  const url = link && new URL(`/e/${link.slug}`, origin).href;

  function openReview() {
    change.reset();
    review.mutate(false);
    setReviewOpen(true);
  }

  async function copyLink() {
    if (!url) return;
    try {
      await (desktop?.clipboard ?? navigator.clipboard).writeText(url);
      setCopied(true);
    } catch {
      toast.error("Could not copy link");
    }
  }

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 border-t border-line pt-3">
      <div className="flex items-start gap-2.5">
        <span className="grid size-8 shrink-0 place-content-center rounded-inner bg-fill-regular text-fg-muted">
          <Globe2 className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-medium">Public link</div>
          <p className="m-0 text-body-sm text-fg-muted">
            {link ? "Anyone with the link can read and forward it" : "For people outside Sigo"}
          </p>
        </div>
        {link ? (
          <Switch
            aria-label="Public link"
            checked
            disabled={change.isPending}
            onCheckedChange={() => setConfirm("off")}
          />
        ) : (
          <Button type="button" size="small" variant="secondary" onClick={openReview}>
            Review and turn on…
          </Button>
        )}
      </div>
      {link && url && (
        <>
          <div className="flex min-w-0 items-center gap-1 rounded-inner bg-fill-faint p-1">
            <span className="min-w-0 flex-1 truncate px-1 text-body-sm text-fg-muted" title={url}>
              {url.replace(/^https:\/\//, "")}
            </span>
            <Button type="button" size="small" variant="ghost" onClick={() => void copyLink()}>
              {copied ? "Copied" : "Copy link"}
            </Button>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="small"
                  variant="ghost"
                  iconOnly
                  aria-label="Public link options"
                >
                  <Ellipsis aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" aria-label="Public link options">
                <DropdownMenuItem asChild>
                  <a href={url} target="_blank" rel="noreferrer">
                    Open public page
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setConfirm("reset")}>
                  Reset link…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-body-sm text-fg-muted">
              {latest === link.version
                ? `Shows v${link.version}, the latest. New versions wait for your review.`
                : `Shows v${link.version}. v${latest} is newer.`}
            </span>
            {latest !== link.version && (
              <Button type="button" size="small" variant="secondary" onClick={openReview}>
                Review v{latest}…
              </Button>
            )}
          </div>
        </>
      )}
      {link && confirm && (
        <div
          role="alertdialog"
          aria-label={confirm === "off" ? "Turn off public link" : "Reset public link"}
          className="grid gap-2 rounded-inner bg-fill-faint p-3"
        >
          <div className="font-medium">
            {confirm === "off" ? "Turn off the public link?" : "Replace the address?"}
          </div>
          <p className="m-0 text-body-sm text-fg-muted">
            {confirm === "off"
              ? "It stops working for everyone right away. You can turn the same address on again."
              : `The current link stops working right away. The page gets a new address and keeps showing v${link.version}.`}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" size="small" variant="secondary" onClick={() => setConfirm(null)}>
              {confirm === "off" ? "Keep it on" : "Cancel"}
            </Button>
            <Button
              type="button"
              size="small"
              variant="destructive"
              disabled={change.isPending}
              onClick={() =>
                change.mutate(
                  { action: confirm, ...link },
                  {
                    onSuccess: () => {
                      setCopied(false);
                      setConfirm(null);
                    },
                  },
                )
              }
            >
              {confirm === "off" ? "Turn off" : "Reset link"}
            </Button>
          </div>
        </div>
      )}
      {!reviewOpen && change.isError && (
        <p role="alert" className="m-0 text-body-sm text-danger">
          {change.error.message}
        </p>
      )}
      <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
        {reviewOpen && (
          <PublicReview publicLink={publicLink} onClose={() => setReviewOpen(false)} />
        )}
      </Dialog>
    </div>
  );
}

function PublicReview({ publicLink, onClose }: { publicLink: PublicLink; onClose: () => void }) {
  const { status, review, change } = publicLink;
  const [phone, setPhone] = useState(false);
  const preview = review.data;
  const targetOutdated = preview && status.data?.latest !== preview.version;
  return (
    <DialogContent
      className="max-h-[90dvh] w-[min(72rem,95vw)] max-w-none overflow-auto sm:max-w-none"
      showCloseButton={false}
    >
      <div className="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="grid min-w-0 content-start gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 text-body-lg font-semibold">What readers will see</h2>
            <div role="group" aria-label="Preview size" className="flex gap-1">
              <Button
                type="button"
                size="small"
                variant={!phone ? "secondary" : "ghost"}
                aria-pressed={!phone}
                onClick={() => setPhone(false)}
              >
                Desktop
              </Button>
              <Button
                type="button"
                size="small"
                variant={phone ? "secondary" : "ghost"}
                aria-pressed={phone}
                onClick={() => setPhone(true)}
              >
                Phone
              </Button>
            </div>
          </div>
          {preview && (
            <div
              className={`mx-auto grid w-full grid-rows-[minmax(0,1fr)_auto] overflow-hidden rounded-inner border border-line bg-surface-card ${phone ? "max-w-96" : ""}`}
            >
              <iframe
                className="h-[min(58dvh,40rem)] w-full border-0"
                title="Public preview"
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                srcDoc={preview.html}
              />
              <footer className="flex flex-wrap gap-x-3 gap-y-1 border-t border-line p-2 text-body-sm text-fg-muted">
                <span className="font-medium text-fg">Made with Sigo</span>
                {preview.byline && <span>By {preview.byline}</span>}
                <span>
                  {new Intl.DateTimeFormat("en-US", {
                    dateStyle: "medium",
                    timeZone: "UTC",
                  }).format(preview.publishedAt)}
                </span>
                <span>Content is not verified by Sigo</span>
              </footer>
            </div>
          )}
          {review.isPending && <p role="status">Preparing preview…</p>}
        </section>
        <section className="grid content-start gap-3">
          <DialogTitle>
            {status.data?.link ? "Update the public page" : "Make this page public"}
          </DialogTitle>
          <DialogDescription>
            Anyone with the link can read this page and forward it.
            {preview && ` They keep seeing v${preview.version} until you review a newer version.`}
          </DialogDescription>
          {preview && (
            <div className="flex items-center justify-between gap-3 rounded-inner bg-fill-faint p-3">
              <div>
                <div className="font-medium">Show my name</div>
                <p className="m-0 text-body-sm text-fg-muted">
                  {preview.byline ? `Readers see “By ${preview.byline}”` : "Readers see no author"}
                </p>
              </div>
              <Switch
                aria-label="Show my name"
                checked={Boolean(preview.byline)}
                disabled={review.isPending || change.isPending}
                onCheckedChange={(checked) => review.mutate(checked)}
              />
            </div>
          )}
          {review.isError && (
            <p role="alert" className="m-0 text-body-sm text-danger">
              {review.error.message}
            </p>
          )}
          {change.isError && (
            <p role="alert" className="m-0 text-body-sm text-danger">
              {change.error.message}
            </p>
          )}
          {targetOutdated && (
            <Button
              type="button"
              size="small"
              variant="secondary"
              onClick={() => review.mutate(Boolean(preview.byline))}
            >
              Review the latest version
            </Button>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="small" variant="secondary" onClick={onClose}>
              Not now
            </Button>
            {preview && (
              <Button
                type="button"
                size="small"
                disabled={
                  review.isPending || review.isError || change.isPending || Boolean(targetOutdated)
                }
                onClick={() =>
                  change.mutate(
                    { action: "approve", version: preview.version, token: preview.token },
                    { onSuccess: onClose },
                  )
                }
              >
                Make v{preview.version} public
              </Button>
            )}
          </div>
        </section>
      </div>
    </DialogContent>
  );
}
