import {
  PERSONAL_ACCESS_TOKEN_LIMIT,
  type PersonalAccessTokenSummary,
} from "@sigo/accounts/contract";

import { Button, cn, SettingsGroup, SettingsRow, SettingsSection } from "../../ui/index.ts";
import {
  activeTokenCount,
  isTokenExpired,
  tokenRowDisplay,
  tokenSecondLine,
} from "./access-token-display.ts";

// Personal access tokens page body (board DeskAccessTokens, decisions 0100, 0164 and 0165): intro, loading and error
// states, empty state with usage snippets, or the token list with the active count and expired tokens in their own
// group. Presentational only; the section wires data and dialogs.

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

/** One-line intro (decision 0143); what a token cannot do lives in the Create dialog. */
export function AccessTokensIntro() {
  return (
    <p className="m-0 -mb-4 text-body text-fg-muted">
      Let scripts, CI, and the <code className="font-mono text-label text-fg">sigo</code> CLI sign
      in to your account without a browser
    </p>
  );
}

const SKELETON_BARS = [
  ["w-2/5", "w-3/5"],
  ["w-1/3", "w-1/2"],
  ["w-5/12", "w-7/12"],
] as const;

/** A quiet skeleton bar drawn as a span, so it can sit in a row's label. */
function SkeletonBar({ width }: { width: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("block h-2 animate-pulse rounded-capsule bg-fill-regular", width)}
    />
  );
}

/** Loading: the Tokens group's shape with quiet bars, so the page does not jump when rows arrive. */
export function AccessTokensLoading() {
  return (
    <SettingsSection title="Tokens" aria-label="Loading tokens" aria-busy="true">
      <SettingsGroup>
        {SKELETON_BARS.map(([first, second]) => (
          <SettingsRow
            key={first}
            label={
              <span className="flex flex-col gap-1.5">
                <SkeletonBar width={first} />
                <SkeletonBar width={second} />
              </span>
            }
          />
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
          label={<span className="text-danger">Couldn't load Personal access tokens</span>}
          description="Check your network, then try again"
        >
          <Button type="button" variant="secondary" size="small" className="px-3" onClick={onRetry}>
            Try again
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
          variant="primary"
          size="small"
          aria-haspopup="dialog"
          className="mt-2 px-3 font-semibold"
          onClick={onCreate}
        >
          Create token…
        </Button>
      </SettingsGroup>
      <SettingsSection title="How to use a token">
        <SettingsGroup>
          {USAGE.map((usage) => (
            <SettingsRow
              key={usage.code}
              layout="stacked"
              className="gap-1.5 py-3"
              label={<span className="text-label font-medium text-fg-muted">{usage.title}</span>}
            >
              <code className="block rounded-inner bg-fill-regular px-2.5 py-1.5 font-mono text-body-sm text-fg">
                {usage.code}
              </code>
            </SettingsRow>
          ))}
        </SettingsGroup>
      </SettingsSection>
    </>
  );
}

/**
 * Token row (decision 0165): name then the gray prefix; the second line is last use and expiry, led by a dot and the
 * expiry when the token is close to it; the creation date is in the tooltip; one quiet action on the right.
 */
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
  const { lead, rest } = tokenSecondLine(display);
  const soon = display.expiry.kind === "soon";
  const expired = isTokenExpired(token, now);
  return (
    <SettingsRow
      role="listitem"
      title={`Created ${display.created}`}
      label={
        <span className="flex min-w-0 items-baseline gap-2">
          <span className={cn("truncate", expired && "text-fg-muted")}>{token.name}</span>
          {/* fg-muted, not fg-subtle: small text on a Settings block needs 4.5:1 in dark mode. */}
          <code className="flex-none font-mono text-caption text-fg-muted">{display.prefix}</code>
        </span>
      }
      description={
        <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
          {soon && (
            <span
              aria-hidden="true"
              className="size-1.75 flex-none rounded-capsule bg-status-attention"
            />
          )}
          <span className="min-w-0 truncate">
            <span
              className={cn(
                soon && "font-medium text-status-attention",
                expired && "text-fg-muted",
              )}
            >
              {lead}
            </span>{" "}
            · {rest}
          </span>
        </span>
      }
    >
      {/* An expired token already stopped working: Delete acts at once; Revoke confirms (decision 0100). */}
      <Button
        type="button"
        variant="ghost"
        size="small"
        aria-label={`${expired ? "Delete" : "Revoke"} ${token.name}`}
        {...(!expired && { "aria-haspopup": "dialog" as const })}
        disabled={pending}
        className="-mr-2 px-2 font-medium text-fg-muted"
        onClick={() => onRevoke(token)}
      >
        {expired ? "Delete" : "Revoke…"}
      </Button>
    </SettingsRow>
  );
}

/**
 * Token list: `Tokens` with the active count as its description and Create token, one row per active token, expired
 * tokens in their own short group, then a usage hint.
 */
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
  const active = tokens.filter((token) => !isTokenExpired(token, now));
  const expired = tokens.filter((token) => isTokenExpired(token, now));
  const rows = (list: readonly PersonalAccessTokenSummary[]) =>
    list.map((token) => (
      <TokenRow key={token.id} token={token} now={now} pending={pending} onRevoke={onRevoke} />
    ));
  return (
    <>
      <SettingsSection
        title="Tokens"
        description={`${activeTokenCount(tokens, now)} of ${PERSONAL_ACCESS_TOKEN_LIMIT} active`}
        actions={
          <Button
            type="button"
            variant="primary"
            size="small"
            aria-haspopup="dialog"
            className="px-3 font-semibold"
            onClick={onCreate}
          >
            <PlusIcon />
            Create token…
          </Button>
        }
      >
        {active.length > 0 && (
          <SettingsGroup role="list" aria-label="Personal access tokens">
            {rows(active)}
          </SettingsGroup>
        )}
      </SettingsSection>
      {expired.length > 0 && (
        <SettingsSection
          className="-mt-3"
          title={<span className="text-body text-fg-muted">Expired</span>}
        >
          <SettingsGroup role="list" aria-label="Expired tokens">
            {rows(expired)}
          </SettingsGroup>
        </SettingsSection>
      )}
      <p className="m-0 -mt-6 text-label text-fg-subtle">
        Send a token as{" "}
        <code className="font-mono text-caption text-fg-muted">Authorization: Bearer</code>, or link
        a computer with{" "}
        <code className="font-mono text-caption text-fg-muted">sigo computer link --token</code>
      </p>
    </>
  );
}
