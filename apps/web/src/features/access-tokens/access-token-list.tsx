import {
  PERSONAL_ACCESS_TOKEN_LIMIT,
  type PersonalAccessTokenSummary,
} from "@sigo/accounts/contract";

import { Button, cn, SettingsGroup, SettingsSection } from "../../ui/index.ts";
import { activeTokenCount, isTokenExpired, tokenRowDisplay } from "./access-token-display.ts";

// Personal access tokens page body (board DeskAccessTokens, decision 0100): intro, empty state with usage snippets, or
// the token list with the active count. Presentational only; the section wires data and dialogs.

const ROW =
  "flex min-h-row-comfy items-center gap-3.5 py-2.5 pr-3 pl-panel-p not-first:ml-panel-p not-first:border-t not-first:border-line-hair not-first:pl-0";

function PlusIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
      className="size-3"
    >
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

function KeyIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="5.5" cy="10.5" r="3" />
      <path d="M7.6 8.4L13.5 2.5M11.5 4.5l1.5 1.5M10 6l1.2 1.2" />
    </svg>
  );
}

function ClockIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
      className="flex-none"
    >
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.8V8l2.2 1.4" />
    </svg>
  );
}

/** Intro paragraph: what a token is for and what it can't do (ADR-0050). */
export function AccessTokensIntro() {
  return (
    <p className="m-0 text-body leading-5 text-fg-muted">
      Personal access tokens let scripts, CI, and the{" "}
      <code className="font-mono text-label text-fg">sigo</code> CLI sign in to your account without
      a browser. A token can’t manage tokens, sign-in methods, or your account, and it never makes a
      device trusted.
    </p>
  );
}

const USAGE = [
  { title: "Link a computer without a browser", code: "sigo computer link --token <token>" },
  {
    title: "Or set it in the environment for scripts and CI",
    code: "SIGO_TOKEN=<token> sigo computer link",
  },
  { title: "Call the Sigo API", code: "Authorization: Bearer <token>" },
] as const;

/** Empty state: one centered card with Create token, then how to use a token. */
export function AccessTokensEmpty({ onCreate }: { onCreate: () => void }) {
  return (
    <>
      <SettingsGroup
        role="region"
        aria-label="No tokens"
        className="items-center gap-2.5 px-6 py-7 text-center"
      >
        <span
          aria-hidden="true"
          className="grid size-10 place-items-center rounded-capsule bg-fill-strong text-fg-muted"
        >
          <KeyIcon />
        </span>
        <h2 className="m-0 text-body-lg font-semibold">No Personal access tokens yet</h2>
        <p className="m-0 max-w-105 text-body-sm text-fg-muted">
          Create one for each script, CI pipeline, or server, so you can revoke it on its own later.
        </p>
        <Button
          type="button"
          variant="accent"
          size="small"
          className="mt-1 h-7 px-3 font-semibold"
          onClick={onCreate}
        >
          Create token
        </Button>
      </SettingsGroup>
      <SettingsSection title="How to use a token">
        {/* Reference content, not settings: no group fill, so snippets are the only filled surface. */}
        <div className="flex flex-col gap-3.5 pt-1 pl-3">
          {USAGE.map((usage) => (
            <div key={usage.code} className="flex flex-col gap-1.5">
              <span className="text-body font-medium">{usage.title}</span>
              <code className="block rounded-row bg-fill-strong px-2.5 py-1.5 font-mono text-label text-fg">
                {usage.code}
              </code>
            </div>
          ))}
        </div>
      </SettingsSection>
    </>
  );
}

function TokenRow({
  token,
  now,
  pending,
  onRevoke,
}: {
  token: PersonalAccessTokenSummary;
  now: number;
  pending: boolean;
  onRevoke: (token: PersonalAccessTokenSummary) => void;
}) {
  const display = tokenRowDisplay(token, now);
  const { expiry } = display;
  const expired = isTokenExpired(token, now);
  const action = expired ? "Delete" : "Revoke";
  return (
    <li className={ROW}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className={cn("truncate text-body font-medium", expired && "text-fg-muted")}>
          {token.name}
        </span>
        <span className="truncate text-body-sm text-fg-subtle">
          <code className="font-mono text-caption text-fg-muted">{display.prefix}</code> · Created{" "}
          {display.created} · {display.used}
        </span>
      </span>
      <span
        className={cn(
          "flex w-37.5 flex-none items-center gap-1.5 text-body-sm",
          expiry.kind === "soon" ? "font-medium text-status-attention" : "text-fg-muted",
        )}
      >
        {expiry.kind === "soon" && <ClockIcon />}
        {expiry.kind === "expired" && (
          <span className="inline-flex h-4.5 items-center rounded-capsule bg-fill-strong px-1.5 text-caption font-medium text-fg-muted">
            Expired
          </span>
        )}
        {expiry.label}
      </span>
      <Button
        type="button"
        variant="secondary"
        size="small"
        aria-label={`${action} ${token.name}`}
        disabled={pending}
        className="bg-fill-strong px-3 font-medium hover:bg-fill-strong/80"
        onClick={() => onRevoke(token)}
      >
        {action}
      </Button>
    </li>
  );
}

/** Token list: `Tokens` header with the active count and Create token, one row per token, then a usage hint. */
export function AccessTokenList({
  tokens,
  now,
  pending,
  onCreate,
  onRevoke,
}: {
  tokens: readonly PersonalAccessTokenSummary[];
  now: number;
  pending: boolean;
  onCreate: () => void;
  onRevoke: (token: PersonalAccessTokenSummary) => void;
}) {
  return (
    <SettingsSection
      title="Tokens"
      actions={
        <>
          <span className="text-label text-fg-subtle">
            {activeTokenCount(tokens, now)} of {PERSONAL_ACCESS_TOKEN_LIMIT} active
          </span>
          <Button
            type="button"
            variant="accent"
            size="small"
            className="h-7 px-3 font-semibold"
            onClick={onCreate}
          >
            <PlusIcon />
            Create token
          </Button>
        </>
      }
    >
      <ul
        aria-label="Personal access tokens"
        className="m-0 flex list-none flex-col overflow-hidden rounded-card bg-fill-regular p-0"
      >
        {tokens.map((token) => (
          <TokenRow key={token.id} token={token} now={now} pending={pending} onRevoke={onRevoke} />
        ))}
      </ul>
      <p className="m-0 px-3 text-body-sm text-fg-subtle">
        Send a token as{" "}
        <code className="font-mono text-caption text-fg-muted">Authorization: Bearer</code>, or link
        a computer with{" "}
        <code className="font-mono text-caption text-fg-muted">sigo computer link --token</code>.
        Expired tokens stop working but stay here until you delete them.
      </p>
    </SettingsSection>
  );
}
