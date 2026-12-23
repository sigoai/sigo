import type { AccountProvider } from "@sigo/accounts/contract";
import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { useNavigate } from "@tanstack/react-router";
import { create as createQrCode } from "qrcode";
import { useEffect, useEffectEvent, useState } from "react";

import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Spinner,
} from "../../ui/index.ts";
import { officialService } from "../account/service-choice.ts";
import { useSettingsLink } from "../settings/use-settings-link.ts";
import {
  useAddPhoneAccount,
  useAddPhoneAttempt,
  type AddPhoneAccount,
  type AddPhoneAccountState,
} from "./add-phone.ts";

// "Add phone": DeskAddPhone board, shared between Desktop and local browser. The QR code is assembled in
// `add-phone.ts` (local environment-signed AddDeviceTicket + one-time login handoff); this view handles
// rendering, countdown, refreshing expired codes, and showing "connected" after the phone redeems it.
// Closing the dialog cancels any unused code.

const PROVIDER_NAMES: Record<AccountProvider, string> = {
  github: "GitHub",
  google: "Google",
  apple: "Apple",
};

function remaining(expiresAt: number, now: number) {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** QR code: one rect per dark module with white padding so contrast stays scannable in light and dark themes. */
function QrCode({ link }: { link: string }) {
  const { modules } = createQrCode(link, { errorCorrectionLevel: "M" });
  const cells: { x: number; y: number }[] = [];
  for (let y = 0; y < modules.size; y++)
    for (let x = 0; x < modules.size; x++) if (modules.get(y, x)) cells.push({ x, y });
  return (
    <div className="ring-hairline box-border size-qr-code rounded-card bg-white p-3.5 ring-line-hair">
      <svg
        role="img"
        aria-label="QR code for adding a phone"
        viewBox={`0 0 ${modules.size} ${modules.size}`}
        shapeRendering="crispEdges"
        className="size-full fill-black"
      >
        {cells.map(({ x, y }) => (
          <rect key={`${x}:${y}`} x={x} y={y} width={1} height={1} />
        ))}
      </svg>
    </div>
  );
}

function PhoneDoneIcon() {
  return (
    <svg
      width="44"
      height="44"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <rect x="4.5" y="1.5" width="7" height="13" rx="1.6" />
      <path
        d="M6.2 8.2l1.3 1.3 2.4-2.8"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Step({ index, title, children }: { index: number; title: string; children: string }) {
  return (
    <li className="flex gap-3">
      <span className="grid size-5.5 flex-none place-items-center rounded-capsule bg-fill-regular text-label font-semibold">
        {index}
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="font-semibold">{title}</span>
        <span className="text-body text-fg-muted">{children}</span>
      </span>
    </li>
  );
}

/** One-second clock active only while the dialog is open. */
function useClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function AddPhoneSignedOutBody({ reason }: { reason: "signed_out" | "unlinked" }) {
  const navigate = useNavigate();
  const accountSettings = useSettingsLink("account");
  return (
    <div className="flex flex-col items-start gap-4 px-6 py-6">
      <Alert variant="destructive">
        <AlertDescription>
          {reason === "signed_out"
            ? "Sign in to your account and link this computer before adding a phone."
            : "This computer is not linked to an account yet. Sign in under Account and devices or run sigo login."}
        </AlertDescription>
      </Alert>
      <Button
        type="button"
        variant="primary"
        size="small"
        onClick={() => void navigate(accountSettings)}
      >
        Open Account and devices
      </Button>
    </div>
  );
}

function LinkedAddPhoneBody({ account, onDone }: { account: AddPhoneAccount; onDone: () => void }) {
  const now = useClock();
  const { attempt, issue } = useAddPhoneAttempt(account);
  const active = attempt.kind === "active" ? attempt : undefined;
  const redeemed = active?.status?.state === "redeemed" ? active.status.device : undefined;
  const approval = active?.status?.state === "pending" ? active.status.approval : undefined;
  const unavailable =
    active?.status &&
    active.status.state !== "waiting" &&
    active.status.state !== "pending" &&
    active.status.state !== "redeemed";
  const expiresAt = redeemed || approval || unavailable ? undefined : active?.expiresAt;
  const refresh = useEffectEvent(issue);

  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = setTimeout(() => refresh(), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);

  const { display } = account;
  const provider = display.provider && PROVIDER_NAMES[display.provider];
  const server = officialService?.host === display.server ? "official server" : display.server;
  return (
    <>
      <div className="flex flex-wrap gap-7 px-6 pt-4.5 pb-6">
        <div className="flex w-qr-code flex-none flex-col items-center gap-2.5">
          {redeemed ? (
            <div
              role="status"
              className="flex size-qr-code flex-col items-center justify-center gap-3 rounded-card bg-fill-regular text-status-done"
            >
              <PhoneDoneIcon />
              <span className="text-body-lg font-semibold text-fg">
                {redeemed.name ?? "Phone"} connected
              </span>
            </div>
          ) : approval ? (
            <div
              role="status"
              className="flex size-qr-code flex-col items-center justify-center gap-3 rounded-card bg-fill-regular"
            >
              <span className="text-body-lg font-semibold">{approval.name ?? "Phone"}</span>
              <span className="text-label text-fg-muted">Verification code</span>
              <span className="text-body-lg font-semibold">{approval.code}</span>
            </div>
          ) : active && !unavailable ? (
            <>
              <QrCode link={active.link} />
              <span className="text-label text-fg-subtle">
                Refreshes in {remaining(active.expiresAt, now)} · single use
              </span>
            </>
          ) : (
            <div className="grid size-qr-code place-items-center rounded-card bg-fill-regular">
              {(attempt.kind === "idle" || attempt.kind === "pending") && <Spinner />}
            </div>
          )}
        </div>

        <div className="flex min-w-65 flex-1 flex-col gap-4.5">
          {approval ? (
            <p className="m-0 text-body text-fg-muted">
              Match this code on your phone before approving the request in Account and devices.
            </p>
          ) : !redeemed && !unavailable ? (
            <ol className="m-0 flex list-none flex-col gap-3.5 p-0">
              <Step index={1} title="Scan from Add computer in Sigo">
                Install Sigo from the App Store on iPhone or Google Play on Android first if needed.
              </Step>
              <Step index={2} title="Confirm on your phone">
                Check the Account and Computer shown on your phone before connecting.
              </Step>
            </ol>
          ) : null}
          {unavailable && (
            <div className="flex flex-col items-start gap-2">
              <p role="status" className="m-0 text-body text-fg-muted">
                {active.status?.state === "denied" || active.status?.state === "revoked"
                  ? "Restore the phone in Account and devices before trying again."
                  : "This code is no longer available."}
              </p>
              <Button type="button" variant="secondary" onClick={issue}>
                Get a new code
              </Button>
            </div>
          )}

          <div className="flex items-center gap-2.5 rounded-card bg-fill-regular px-3.5 py-2.5">
            <span
              aria-hidden="true"
              className="grid size-6 flex-none place-items-center rounded-capsule bg-fill-strong text-caption font-semibold text-fg"
            >
              {display.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="flex flex-1 flex-col">
              <span className="font-medium">{display.name}</span>
              <span className="text-label text-fg-subtle">
                {provider ? `${provider} account` : display.email} · {server}
              </span>
            </span>
          </div>

          {attempt.kind === "failed" && (
            <div className="flex flex-col items-start gap-2">
              <Alert variant="destructive">
                <AlertDescription>
                  {attempt.error instanceof EnvironmentUpdateRequired
                    ? "Update Sigo on this Computer and try again."
                    : "Could not create the QR code. Check your connection to this Computer and try again."}
                </AlertDescription>
              </Alert>
              <Button type="button" variant="secondary" onClick={issue}>
                Retry
              </Button>
            </div>
          )}
          {attempt.kind === "signed_out" && (
            <Alert variant="destructive">
              <AlertDescription>
                Sign in to your account and link this computer before adding a phone.
              </AlertDescription>
            </Alert>
          )}
          {redeemed ? (
            <div className="mt-auto flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                className="px-4 text-body font-medium"
                onClick={issue}
              >
                Add another
              </Button>
              <Button
                type="button"
                variant="primary"
                className="px-4 text-body font-semibold"
                onClick={onDone}
              >
                Done
              </Button>
            </div>
          ) : (
            active &&
            !approval &&
            !unavailable && (
              <span className="flex items-center gap-2 text-fg-muted">
                <Spinner />
                Waiting for phone scan…
              </span>
            )
          )}
        </div>
      </div>
      <footer className="border-t border-line-hair px-6 pt-3 pb-4 text-body-sm text-fg-subtle">
        Can't scan? Open Sigo on your phone and sign in with the same
        {provider ? ` ${provider}` : ""} account.
      </footer>
    </>
  );
}

/** Dialog body: shows the QR code when signed in and linked; otherwise prompts to sign in first. */
function AddPhoneBody({ account, onDone }: { account: AddPhoneAccountState; onDone: () => void }) {
  if (account.kind === "pending")
    return (
      <div className="grid place-items-center px-6 py-6">
        <Spinner />
      </div>
    );
  if (account.kind !== "ready") return <AddPhoneSignedOutBody reason={account.kind} />;
  return <LinkedAddPhoneBody account={account.account} onDone={onDone} />;
}

/** "Add phone" dialog: shared shell; body shows either the QR code or a sign-in prompt based on Account state. */
export function AddPhoneDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const account = useAddPhoneAccount();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="wide"
        aria-describedby={undefined}
        className="gap-0 overflow-hidden p-0 text-body"
      >
        <header data-slot="dialog-header" className="flex items-center gap-3 pt-4.5 pr-4 pl-6">
          <DialogTitle className="flex-1 text-title font-semibold">Add phone</DialogTitle>
        </header>
        {open && <AddPhoneBody account={account} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

/** Sidebar footer "Add phone" button: opens even when signed out; renders icon-only in the signed-in Labs footer (DeskShell board). */
export function AddPhoneFooterButton({ iconOnly = false }: { iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label="Add phone"
        title="Add phone"
        onClick={() => setOpen(true)}
        className={
          iconOnly
            ? "grid size-7.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
            : "flex h-9 flex-1 cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent px-2 text-body-lg text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        }
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          aria-hidden="true"
          className="flex-none"
        >
          <rect x="4.5" y="1.5" width="7" height="13" rx="1.6" />
          <path d="M7 12.5h2" />
        </svg>
        {!iconOnly && <span className="flex-1 text-left">Add phone</span>}
      </button>
      <AddPhoneDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

/** Section-header "Add phone" button and dialog; shown only when signed in and linked. */
export function AddPhoneButton() {
  const [open, setOpen] = useState(false);
  const account = useAddPhoneAccount();
  if (account.kind !== "ready") return null;
  return (
    <>
      <Button
        type="button"
        variant="primary"
        size="small"
        aria-haspopup="dialog"
        className="px-3 font-semibold"
        onClick={() => setOpen(true)}
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M8 3v10M3 8h10" />
        </svg>
        Add phone…
      </Button>
      <AddPhoneDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
