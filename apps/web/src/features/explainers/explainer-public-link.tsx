import { Ellipsis, Globe2 } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/dialog.tsx";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Switch,
  toast,
} from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { ExplainerPublicRemoval } from "./explainer-public-removal.tsx";
import { ExplainerReviewFindings } from "./explainer-review-findings.tsx";
import type { useExplainerPublicLink } from "./use-explainer-public-link.ts";

type PublicLink = ReturnType<typeof useExplainerPublicLink>;

export function ExplainerPublicLinkRow({
  publicLink,
  openReview,
  audienceName,
}: {
  publicLink: PublicLink;
  openReview: () => void;
  audienceName?: string | undefined;
}) {
  const { status, change } = publicLink;
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<"off" | "reset" | null>(null);
  const desktop = useDesktopBridge();
  if (!status.data) return null;
  const { link, latest, origin, removedAt } = status.data;
  if (removedAt != null)
    return <ExplainerPublicRemoval removedAt={removedAt} audienceName={audienceName} />;
  const url = link && new URL(`/e/${link.slug}`, origin).href;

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
      {change.isError && (
        <p role="alert" className="m-0 text-body-sm text-danger">
          {change.error.message}
        </p>
      )}
    </div>
  );
}

export function ExplainerPublicReview({
  publicLink,
  open,
  onClose,
  returnFocus,
}: {
  publicLink: PublicLink;
  open: boolean;
  onClose: () => void;
  returnFocus: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {open && <PublicReview publicLink={publicLink} onClose={onClose} returnFocus={returnFocus} />}
    </Dialog>
  );
}

function PublicReview({
  publicLink,
  onClose,
  returnFocus,
}: {
  publicLink: PublicLink;
  onClose: () => void;
  returnFocus: () => void;
}) {
  const { status, review, change } = publicLink;
  const blockerDescription = useId();
  const [phone, setPhone] = useState(false);
  const [showChanges, setShowChanges] = useState(true);
  const frame = useRef<HTMLIFrameElement>(null);
  const pendingFinding = useRef<number | null>(null);
  const preview = review.data;
  const comparison = preview?.comparison;
  function scrollToFinding(id: number) {
    frame.current?.contentWindow?.postMessage({ kind: "explainer-review-finding", id }, "*");
  }
  function showFinding(id: number) {
    pendingFinding.current = id;
    if (comparison && showChanges) setShowChanges(false);
    else scrollToFinding(id);
  }
  const targetOutdated = preview && status.data?.latest !== preview.version;
  return (
    <DialogContent
      className="max-h-[90dvh] overflow-auto p-0 sm:max-w-[78rem]"
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        returnFocus();
      }}
      showCloseButton={false}
    >
      <div className="grid md:grid-cols-[minmax(0,7fr)_minmax(0,3fr)]">
        <section className="grid min-w-0 content-start gap-3 bg-fill-faint p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 text-body-lg font-semibold">What readers will see</h2>
            <div className="flex flex-wrap gap-2">
              {comparison && (
                <Button
                  type="button"
                  size="small"
                  variant={showChanges ? "secondary" : "ghost"}
                  aria-pressed={showChanges}
                  onClick={() => {
                    pendingFinding.current = null;
                    setShowChanges(!showChanges);
                  }}
                >
                  Changes since v{comparison.version}
                </Button>
              )}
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
          </div>
          {preview && (
            <div
              className={`mx-auto grid w-full grid-rows-[minmax(0,1fr)_auto] overflow-hidden rounded-inner border border-line bg-surface-card ${phone ? "max-w-96" : ""}`}
            >
              <iframe
                ref={frame}
                className="h-[min(76dvh,46rem)] w-full border-0"
                title="Public preview"
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                srcDoc={comparison && showChanges ? comparison.html : preview.html}
                onLoad={() => {
                  const id = pendingFinding.current;
                  if (id !== null) {
                    scrollToFinding(id);
                    pendingFinding.current = null;
                  }
                }}
              />
              <footer className="flex flex-wrap gap-x-3 gap-y-1 border-t border-line p-2 text-body-sm text-fg-muted">
                <span className="font-medium text-fg">Made with Sigo</span>
                {preview.byline && (
                  <span>
                    <span aria-hidden="true">· </span>
                    <span>By {preview.byline}</span>
                  </span>
                )}
                <span>
                  ·{" "}
                  {new Intl.DateTimeFormat("en-US", {
                    dateStyle: "medium",
                    timeZone: "UTC",
                  }).format(preview.publishedAt)}
                </span>
                <span className="md:ml-auto">Content is not verified by Sigo</span>
                <span>· Report</span>
              </footer>
            </div>
          )}
          {review.isPending && <p role="status">Preparing preview…</p>}
        </section>
        <section className="flex min-w-0 flex-col gap-3 p-5 md:border-l md:border-line">
          <DialogTitle>
            {status.data?.link ? "Update the public page" : "Make this page public"}
          </DialogTitle>
          <DialogDescription className="flex items-start gap-2">
            <Globe2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              Anyone with the link can read this page and forward it.
              {status.data?.link
                ? ` They keep seeing v${status.data.link.version} until you approve an update.`
                : " They keep seeing this version until you review a newer one."}
            </span>
          </DialogDescription>
          {comparison && showChanges && (
            <p className="m-0 border-t border-line pt-3 text-body-sm text-fg-muted">
              {comparison.added} added, {comparison.removed} removed, {comparison.modified} modified
            </p>
          )}
          {preview && (
            <ExplainerReviewFindings
              key={preview.token}
              id={publicLink.id}
              version={preview.version}
              findings={preview.findings}
              show={showFinding}
            />
          )}
          {preview && (
            <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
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
          {preview?.blocked && (
            <p id={blockerDescription} className="mt-auto mb-0 text-body-sm text-fg-muted">
              Remove the credentials to continue.
            </p>
          )}
          <div className={`flex flex-wrap gap-2 ${preview?.blocked ? "" : "mt-auto pt-3"}`}>
            <Button type="button" variant="secondary" onClick={onClose}>
              Not now
            </Button>
            {preview && (
              <Button
                type="button"
                variant={preview.blocked ? "secondary" : "accent"}
                className="grow"
                aria-describedby={preview.blocked ? blockerDescription : undefined}
                disabled={
                  preview.blocked ||
                  review.isPending ||
                  review.isError ||
                  change.isPending ||
                  Boolean(targetOutdated)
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
