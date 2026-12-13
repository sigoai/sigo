import {
  DEFAULT_PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS,
  type CreatedPersonalAccessToken,
  type CreatePersonalAccessToken,
  PERSONAL_ACCESS_TOKEN_LIMIT,
} from "@sigo/accounts/contract";
import { useId, useState, type FormEvent, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
  SegmentedToggleGroup,
  SegmentedToggleGroupItem,
} from "../../ui/index.ts";
import { createdExpiryLabel, expiresOnLabel } from "./access-token-display.ts";

// Dialogs stacked over Settings for Personal access tokens (board DeskAccessTokens, decision 0100): create, show once,
// and revoke. Presentational: the section owns the requests, and the full token is passed in only for show once.

const EXPIRATIONS = [
  { value: "7", label: "7 days", days: 7 },
  { value: "30", label: "30 days", days: 30 },
  { value: "90", label: "90 days", days: 90 },
  { value: "365", label: "1 year", days: 365 },
  { value: "none", label: "No expiry", days: null },
] as const;
type Expiration = (typeof EXPIRATIONS)[number];

const DEFAULT_EXPIRATION: Expiration["value"] = String(
  DEFAULT_PERSONAL_ACCESS_TOKEN_EXPIRATION_DAYS,
) as Expiration["value"];

const DIALOG = "gap-3.5 bg-surface-card p-5 sm:max-w-125";
const FIELD_LABEL = "text-label font-medium text-fg-muted";

function iconProps(size: number) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    "aria-hidden": true,
  } as const;
}

function CopyIcon({ size }: { size: number }) {
  return (
    <svg {...iconProps(size)} strokeWidth="1.5" strokeLinejoin="round">
      <rect x="5" y="5" width="8.5" height="8.5" rx="1.5" />
      <path d="M10.5 3.5V3a1 1 0 00-1-1h-6a1 1 0 00-1 1v6a1 1 0 001 1h.5" />
    </svg>
  );
}

function Note({
  tone,
  icon,
  children,
}: {
  tone: "neutral" | "attention";
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      role="note"
      className={
        tone === "attention"
          ? "flex gap-2.5 rounded-card bg-status-attention-dim px-3 py-2.5"
          : "flex gap-2.5 rounded-card bg-fill-regular px-3 py-2.5"
      }
    >
      <span
        className={
          tone === "attention"
            ? "mt-0.5 flex-none text-status-attention"
            : "mt-0.5 flex-none text-fg-muted"
        }
      >
        {icon}
      </span>
      <span className="text-body-sm text-fg">{children}</span>
    </div>
  );
}

const WARNING_ICON = (
  <svg {...iconProps(14)} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 1.8l6.4 11.4H1.6z" />
    <path d="M8 6.4v3.2M8 11.6v.1" />
  </svg>
);
const LOCK_ICON = (
  <svg {...iconProps(14)} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="7" width="10" height="7" rx="1.5" />
    <path d="M5.5 7V5a2.5 2.5 0 015 0v2" />
  </svg>
);
const ERROR_ICON = (
  <svg {...iconProps(14)} strokeWidth="1.5" strokeLinecap="round" className="mt-0.5 flex-none">
    <circle cx="8" cy="8" r="6.2" />
    <path d="M8 4.8v3.6M8 11v.1" />
  </svg>
);

/** Create a token: Name (1-64), Expiration (default 90 days), and the full-access note. */
export function CreateTokenDialog({
  open,
  now,
  pending,
  failure,
  onCreate,
  onOpenChange,
  initialName = "",
  initialExpiration = DEFAULT_EXPIRATION,
}: {
  open: boolean;
  /** When the dialog opened; the expiry date line counts from it. */
  now: number;
  pending: boolean;
  /** `limit` at PERSONAL_ACCESS_TOKEN_LIMIT active tokens; `failed` for any other error. The dialog keeps its input either way. */
  failure: "limit" | "failed" | undefined;
  onCreate: (input: CreatePersonalAccessToken) => void;
  onOpenChange: (open: boolean) => void;
  initialName?: string;
  initialExpiration?: Expiration["value"];
}) {
  const [name, setName] = useState(initialName);
  const [value, setValue] = useState<Expiration["value"]>(initialExpiration);
  const ids = useId();
  const expiration = EXPIRATIONS.find((option) => option.value === value) ?? EXPIRATIONS[2];
  const trimmed = name.trim();
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!trimmed || pending) return;
    onCreate({ name: trimmed, expiresInDays: expiration.days });
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent showCloseButton={false} aria-describedby={undefined} className={DIALOG}>
        <form onSubmit={submit} className="mt-0 flex w-full max-w-none min-w-0 flex-col gap-3.5">
          <DialogTitle className="m-0 text-body-lg font-semibold">
            Create Personal access token
          </DialogTitle>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-name`} className={FIELD_LABEL}>
              Name
            </label>
            <Input
              id={`${ids}-name`}
              aria-describedby={`${ids}-name-hint`}
              aria-required="true"
              maxLength={64}
              autoComplete="off"
              value={name}
              disabled={pending}
              onChange={(event) => setName(event.target.value)}
              className="h-7.5 bg-surface-card px-2.5 text-body"
            />
            <span id={`${ids}-name-hint`} className="text-label text-fg-subtle">
              What will use this token? Up to 64 characters.
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            <span id={`${ids}-expiry`} className={FIELD_LABEL}>
              Expiration
            </span>
            <SegmentedToggleGroup
              type="single"
              segmentSize="sm"
              aria-labelledby={`${ids}-expiry`}
              value={value}
              disabled={pending}
              onValueChange={(next) => {
                const option = EXPIRATIONS.find((item) => item.value === next);
                if (option) setValue(option.value);
              }}
              className="w-full"
            >
              {EXPIRATIONS.map((option) => (
                <SegmentedToggleGroupItem
                  key={option.value}
                  value={option.value}
                  className="flex-1 px-2"
                >
                  {option.label}
                </SegmentedToggleGroupItem>
              ))}
            </SegmentedToggleGroup>
            {expiration.days !== null && (
              <span className="text-label text-fg-subtle">
                Expires on {expiresOnLabel(expiration.days, now)}.
              </span>
            )}
          </div>
          {expiration.days === null && (
            <Note tone="attention" icon={WARNING_ICON}>
              This token never expires. If it leaks, it keeps working until you revoke it. Choose an
              expiry unless a long-running server needs this token.
            </Note>
          )}
          <Note tone="neutral" icon={LOCK_ICON}>
            Tokens grant full access to your account. Treat them like passwords.
          </Note>
          {failure && (
            <p role="alert" className="m-0 flex gap-2 text-body-sm text-danger">
              {ERROR_ICON}
              <span>
                {failure === "limit"
                  ? `You already have ${PERSONAL_ACCESS_TOKEN_LIMIT} active tokens, the most an account can have. Revoke one you no longer use, then try again.`
                  : "Could not create the token. Check your network, then check the list before trying again."}
              </span>
            </p>
          )}
          <div className="mt-0.5 flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="small"
              disabled={pending}
              className="h-7 bg-fill-strong px-3 font-medium hover:bg-fill-strong/80"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="accent"
              size="small"
              loading={pending}
              disabled={!trimmed}
              className="h-7 px-3 font-semibold"
            >
              Create token
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Show once: the full token with Copy and ready-to-paste snippets. `Done` is the only way back; then it is gone. */
export function CreatedTokenDialog({
  token,
  onCopy,
  onDone,
}: {
  token: CreatedPersonalAccessToken;
  onCopy: (text: string, label: string) => void;
  onDone: () => void;
}) {
  const ids = useId();
  const snippets = [
    {
      title: "Link a computer",
      code: `sigo computer link --token ${token.token}`,
      label: "Copy sigo computer link command",
    },
    { title: "Scripts and CI", code: `SIGO_TOKEN=${token.token}`, label: "Copy SIGO_TOKEN line" },
  ];
  return (
    <Dialog open onOpenChange={(open) => !open && onDone()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={`${ids}-once`}
        onPointerDownOutside={(event) => event.preventDefault()}
        className={DIALOG}
      >
        <DialogTitle className="m-0 text-body-lg font-semibold">Copy your new token</DialogTitle>
        <DialogDescription className="m-0 text-body leading-5 text-fg-muted">
          {token.name} · {createdExpiryLabel(token.expiresAt)}. Store it in a secrets manager or
          your CI’s secrets.{" "}
          <strong id={`${ids}-once`} className="font-semibold text-fg">
            You won't be able to see it again.
          </strong>
        </DialogDescription>
        <div className="flex items-center gap-2 rounded-card bg-surface-card py-1.5 pr-1.5 pl-3 ring-1 ring-line-well ring-inset">
          <code
            aria-label="Personal access token"
            className="min-w-0 flex-1 font-mono text-label break-all text-fg"
          >
            {token.token}
          </code>
          <Button
            type="button"
            variant="accent"
            size="small"
            className="h-7 px-3 font-semibold"
            onClick={() => onCopy(token.token, "Copied token")}
          >
            <CopyIcon size={12} />
            Copy
          </Button>
        </div>
        {snippets.map((snippet) => (
          <div key={snippet.title} className="flex flex-col gap-1.5">
            <span className={FIELD_LABEL}>{snippet.title}</span>
            <span className="flex items-center gap-2 rounded-card bg-fill-regular py-1 pr-1 pl-2.5">
              <code className="min-w-0 flex-1 truncate font-mono text-caption text-fg">
                {snippet.code}
              </code>
              <Button
                type="button"
                variant="ghost"
                size="small"
                iconOnly
                aria-label={snippet.label}
                className="text-fg-muted"
                onClick={() => onCopy(snippet.code, "Copied")}
              >
                <CopyIcon size={13} />
              </Button>
            </span>
          </div>
        ))}
        <div className="mt-0.5 flex justify-end">
          <Button
            type="button"
            variant="accent"
            size="small"
            className="h-7 px-3 font-semibold"
            onClick={onDone}
          >
            Done
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Revoke confirmation: the token stops working immediately. */
export function RevokeTokenDialog({
  name,
  pending,
  failed,
  onRevoke,
  onCancel,
}: {
  name: string;
  pending: boolean;
  failed: boolean;
  onRevoke: () => void;
  onCancel: () => void;
}) {
  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onCancel()}>
      <AlertDialogContent className="gap-3.5 bg-surface-card p-5 sm:max-w-100">
        <AlertDialogHeader className="gap-3.5">
          <AlertDialogTitle className="m-0 text-body-lg font-semibold">
            Revoke {name}?
          </AlertDialogTitle>
          <AlertDialogDescription className="text-body leading-5 text-fg-muted">
            Scripts and apps using this token stop working immediately. This can't be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failed && (
          <p role="alert" className="m-0 flex gap-2 text-body-sm text-danger">
            {ERROR_ICON}
            <span>Could not revoke the token. Check your network and try again.</span>
          </p>
        )}
        <AlertDialogFooter className="mt-1 [&>button]:h-7 [&>button]:flex-none [&>button]:px-3 [&>button]:text-label [&>button]:leading-none">
          <AlertDialogCancel disabled={pending} className="bg-fill-strong font-medium">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="font-semibold"
            loading={pending}
            onClick={onRevoke}
          >
            Revoke token
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
