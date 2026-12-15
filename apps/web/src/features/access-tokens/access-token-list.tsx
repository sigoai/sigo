import {
  PERSONAL_ACCESS_TOKEN_LIMIT,
  type PersonalAccessTokenSummary,
} from "@sigo/accounts/contract";

import {
  Button,
  cn,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Skeleton,
} from "../../ui/index.ts";
import { activeTokenCount, isTokenExpired, tokenRowDisplay } from "./access-token-display.ts";

// Personal access tokens page body (board DeskAccessTokens, decisions 0100 and 0143): intro, loading and error states,
// empty state with usage snippets, or the token list with the active count. Presentational only; the section wires
// data and dialogs.

/** Rows sit 12px in from both edges; every row after the first draws a hairline above (decision 0143). */
const INSET_ROW =
  "px-3 not-first:mx-3 not-first:border-t not-first:border-line-hair not-first:px-0";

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

/** One-line intro (decision 0143); what a token cannot do lives in the Create dialog. */
export function AccessTokensIntro() {
  return (
    <p className="m-0 px-3 text-body text-fg-muted">
      Let scripts, CI, and the <code className="font-mono text-label text-fg">sigo</code> CLI sign
      in to your account without a browser.
    </p>
  );
}

const SKELETON_BARS = [
  ["w-2/5", "w-3/5"],
  ["w-1/3", "w-1/2"],
  ["w-5/12", "w-7/12"],
] as const;

/** Loading: the Tokens group's shape with quiet bars, so the page does not jump when rows arrive. */
export function AccessTokensLoading() {
  return (
    <SettingsSection title="Tokens" aria-label="Loading tokens" aria-busy="true">
      <SettingsGroup>
        {SKELETON_BARS.map(([first, second]) => (
          <div
            key={first}
            className={cn("flex min-h-row-comfy flex-col justify-center gap-1.5 py-2", INSET_ROW)}
          >
            <Skeleton className={cn("h-2 rounded-capsule bg-fill-regular", first)} />
            <Skeleton className={cn("h-2 rounded-capsule bg-fill-regular", second)} />
          </div>
        ))}
      </SettingsGroup>
    </SettingsSection>
  );
}

/** Load error: one row where the list would be, with the one fix. */
export function AccessTokensError({ onRetry }: { onRetry: () => void }) {
  return (
    <SettingsSection title="Tokens">
      <SettingsGroup>
        <SettingsRow
          role="alert"
          className="gap-3"
          label={<span className="text-danger">Could not load Personal access tokens</span>}
          description="Check your network and try again."
        >
          <Button type="button" variant="secondary" size="small" className="px-3" onClick={onRetry}>
            Retry
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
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
        className="items-center gap-1.5 px-6 py-7 text-center"
      >
        <h2 className="m-0 text-body-lg font-semibold">No Personal access tokens yet</h2>
        <p className="m-0 max-w-105 text-label text-fg-muted">
          Create one for each script, CI pipeline, or server, so you can revoke it on its own later.
        </p>
        <Button
          type="button"
          variant="accent"
          size="small"
          className="mt-2 px-3 font-semibold"
          onClick={onCreate}
        >
          Create token
        </Button>
      </SettingsGroup>
      <SettingsSection title="How to use a token">
        <SettingsGroup>
          {USAGE.map((usage) => (
            <div key={usage.code} className={cn("flex flex-col gap-1.5 py-3", INSET_ROW)}>
              <span className="text-label font-medium text-fg-muted">{usage.title}</span>
              <code className="block rounded-inner bg-fill-regular px-2.5 py-1.5 font-mono text-body-sm text-fg">
                {usage.code}
              </code>
            </div>
          ))}
        </SettingsGroup>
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
    <SettingsRow
      role="listitem"
      className="gap-3"
      label={<span className={cn("block truncate", expired && "text-fg-muted")}>{token.name}</span>}
      description={
        <span className="block truncate">
          <code className="font-mono text-caption text-fg-muted">{display.prefix}</code> · Created{" "}
          {display.created} · {display.used}
        </span>
      }
    >
      <span
        className={cn(
          "flex w-37.5 flex-none items-center gap-1.5 text-label",
          expiry.kind === "soon" ? "font-medium text-status-attention" : "text-fg-muted",
        )}
      >
        {expiry.kind === "soon" && <ClockIcon />}
        {expiry.kind === "expired" && (
          <span className="inline-flex h-4.5 items-center rounded-capsule bg-fill-strong px-1.5 text-caption font-medium text-fg">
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
        className="px-3"
        onClick={() => onRevoke(token)}
      >
        {action}
      </Button>
    </SettingsRow>
  );
}

/** Token list: `Tokens` with the active count as its description and Create token, one row per token, then a usage hint. */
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
      description={`${activeTokenCount(tokens, now)} of ${PERSONAL_ACCESS_TOKEN_LIMIT} active`}
      actions={
        <Button
          type="button"
          variant="accent"
          size="small"
          className="px-3 font-semibold"
          onClick={onCreate}
        >
          <PlusIcon />
          Create token
        </Button>
      }
    >
      <SettingsGroup role="list" aria-label="Personal access tokens">
        {tokens.map((token) => (
          <TokenRow key={token.id} token={token} now={now} pending={pending} onRevoke={onRevoke} />
        ))}
      </SettingsGroup>
      <p className="m-0 px-3 text-label text-fg-subtle">
        Send a token as{" "}
        <code className="font-mono text-caption text-fg-muted">Authorization: Bearer</code>, or link
        a computer with{" "}
        <code className="font-mono text-caption text-fg-muted">sigo computer link --token</code>.
        Expired tokens stay listed until you delete them.
      </p>
    </SettingsSection>
  );
}
