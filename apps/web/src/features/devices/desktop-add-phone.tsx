import type { AccountProvider } from "@sigo/accounts/contract";
import { useNavigate } from "@tanstack/react-router";
import { create as createQrCode } from "qrcode";
import { useEffect, useState } from "react";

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
  useAddPhoneCode,
  useAddPhoneStatus,
  useStopAddPhone,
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
  const [attempt, setAttempt] = useState(0);
  const now = useClock();
  const code = useAddPhoneCode(attempt, account);
  const active = code.data && "link" in code.data ? code.data : undefined;
  const status = useAddPhoneStatus(attempt, Boolean(active));
  const redeemed = status.data?.state === "redeemed" ? status.data.device : undefined;
  const expiresAt = redeemed ? undefined : active?.expiresAt;

  // Issue a new code as soon as it expires (main process cancels the old one first) so the user never has to refresh manually.
  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = setTimeout(
      () => setAttempt((value) => value + 1),
      Math.max(0, expiresAt - Date.now()),
    );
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
          ) : active ? (
            <>
              <QrCode link={active.link} />
              <span className="text-label text-fg-subtle">
                Refreshes in {remaining(active.expiresAt, now)} · single use
              </span>
            </>
          ) : (
            <div className="grid size-qr-code place-items-center rounded-card bg-fill-regular">
              {code.isPending && <Spinner />}
            </div>
          )}
        </div>

        <div className="flex min-w-65 flex-1 flex-col gap-4.5">
          <ol className="m-0 flex list-none flex-col gap-3.5 p-0">
            <Step index={1} title="Scan with your phone camera">
              If Sigo is not installed, the App Store or Google Play opens first; setup continues
              automatically after install.
            </Step>
            <Step index={2} title="Phone signs in to your account automatically">
              No password needed on the phone. This computer and your other computers on the account
              will appear.
            </Step>
          </ol>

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

          {code.isError && (
            <div className="flex flex-col items-start gap-2">
              <Alert variant="destructive">
                <AlertDescription>
                  Failed to generate QR code: could not reach the account service or Sigo's
                  background service.
                </AlertDescription>
              </Alert>
              <Button type="button" variant="secondary" onClick={() => setAttempt((v) => v + 1)}>
                Retry
              </Button>
            </div>
          )}
          {code.data && "unavailable" in code.data && (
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
                onClick={() => setAttempt((v) => v + 1)}
              >
                Add another
              </Button>
              <Button
                type="button"
                variant="accent"
                className="px-4 text-body font-semibold"
                onClick={onDone}
              >
                Done
              </Button>
            </div>
          ) : (
            active && (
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
        <AddPhoneBody account={account} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

/** Sidebar footer "Add phone" button: opens even when signed out; renders icon-only alongside the signed-in account row (DeskShell board). */
export function AddPhoneFooterButton({ iconOnly = false }: { iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const stopAddPhone = useStopAddPhone();
  function change(next: boolean) {
    setOpen(next);
    if (!next) stopAddPhone();
  }
  return (
    <>
      <button
        type="button"
        aria-label="Add phone"
        title="Add phone"
        onClick={() => change(true)}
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
      <AddPhoneDialog open={open} onOpenChange={change} />
    </>
  );
}

/** Section-header "Add phone" button and dialog; shown only when signed in and linked. */
export function AddPhoneButton() {
  const [open, setOpen] = useState(false);
  const stopAddPhone = useStopAddPhone();
  const account = useAddPhoneAccount();
  function change(next: boolean) {
    setOpen(next);
    if (!next) stopAddPhone();
  }
  if (account.kind !== "ready") return null;
  return (
    <>
      <Button type="button" variant="accent" size="small" onClick={() => change(true)}>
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
        Add phone
      </Button>
      <AddPhoneDialog open={open} onOpenChange={change} />
    </>
  );
}
