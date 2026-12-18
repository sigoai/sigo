import type {
  CreatedPersonalAccessToken,
  PersonalAccessTokenSummary,
} from "@sigo/accounts/contract";
import { useState } from "react";

import { Alert, AlertDescription, toast } from "../../ui/index.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import {
  CreatedTokenDialog,
  CreateTokenDialog,
  RevokeTokenDialog,
} from "./access-token-dialogs.tsx";
import {
  AccessTokenList,
  AccessTokensEmpty,
  AccessTokensError,
  AccessTokensIntro,
  AccessTokensLoading,
} from "./access-token-list.tsx";
import { AccessTokenCreationCancelled, AccessTokenLimitReached } from "./access-tokens-api.ts";
import {
  type AccessTokensClient,
  useAccessTokenList,
  useAccessTokensApi,
  useCreateAccessToken,
  useRevokeAccessToken,
} from "./use-access-tokens.ts";

// Settings -> Personal access tokens (board DeskAccessTokens, decision 0100), shared by Web and Desktop. The full token
// from `create` lives only in this component's dialog state: `Done` drops it, and nothing else ever shows it again.

type DialogState =
  | { readonly kind: "create"; readonly openedAt: number }
  | { readonly kind: "created"; readonly token: CreatedPersonalAccessToken }
  | { readonly kind: "revoke"; readonly token: PersonalAccessTokenSummary };

async function copyText(text: string, label: string, bridge: DesktopWorkbench | undefined) {
  try {
    if (bridge) await bridge.clipboard.writeText(text);
    else await navigator.clipboard.writeText(text);
    toast.success(label);
  } catch {
    toast.error("Could not copy. Select the text and copy it instead.");
  }
}

/** Loading, error, empty or list, plus the stacked dialogs, for one account's tokens. */
export function TokensBody({ tokens }: { tokens: AccessTokensClient }) {
  const bridge = useDesktopBridge();
  const list = useAccessTokenList(tokens);
  const create = useCreateAccessToken(tokens);
  const revoke = useRevokeAccessToken(tokens);
  const [dialog, setDialog] = useState<DialogState | undefined>(undefined);
  const now = list.dataUpdatedAt;

  function openCreate() {
    create.reset();
    setDialog({ kind: "create", openedAt: Date.now() });
  }
  function closeDialog() {
    create.reset();
    revoke.reset();
    setDialog(undefined);
  }
  function requestRevoke(token: PersonalAccessTokenSummary) {
    // An expired token already stopped working, so Delete needs no confirmation (decision 0100).
    if (token.expiresAt !== null && token.expiresAt <= now) revoke.mutate(token.id);
    else setDialog({ kind: "revoke", token });
  }

  if (list.isPending) return <AccessTokensLoading />;
  if (list.isError) return <AccessTokensError onRetry={() => void list.refetch()} />;

  const failure = create.isError
    ? create.error instanceof AccessTokenCreationCancelled
      ? undefined
      : create.error instanceof AccessTokenLimitReached
        ? "limit"
        : "failed"
    : undefined;
  return (
    <>
      {revoke.isError && dialog === undefined && (
        <Alert variant="destructive">
          <AlertDescription>
            Could not delete the token. Check your network and try again.
          </AlertDescription>
        </Alert>
      )}
      {list.data.length === 0 ? (
        <AccessTokensEmpty onCreate={openCreate} />
      ) : (
        <AccessTokenList
          tokens={list.data}
          now={now}
          pending={revoke.isPending}
          onCreate={openCreate}
          onRevoke={requestRevoke}
        />
      )}
      {dialog?.kind === "create" && (
        <CreateTokenDialog
          open
          now={dialog.openedAt}
          pending={create.isPending}
          failure={failure}
          onOpenChange={(open) => !open && closeDialog()}
          onCreate={(input) =>
            create.mutate(input, {
              onSuccess: (token) => setDialog({ kind: "created", token }),
            })
          }
        />
      )}
      {dialog?.kind === "created" && (
        <CreatedTokenDialog
          token={dialog.token}
          onCopy={(text, label) => void copyText(text, label, bridge)}
          onDone={closeDialog}
        />
      )}
      {dialog?.kind === "revoke" && (
        <RevokeTokenDialog
          name={dialog.token.name}
          pending={revoke.isPending}
          failed={revoke.isError}
          onCancel={closeDialog}
          onRevoke={() => revoke.mutate(dialog.token.id, { onSuccess: closeDialog })}
        />
      )}
    </>
  );
}

/** Personal access tokens section body. Signed out, Settings hides the section; a stale deep link lands here. */
export function AccessTokensSection() {
  const tokens = useAccessTokensApi();
  return (
    <>
      <AccessTokensIntro />
      {tokens ? <TokensBody key={tokens.origin} tokens={tokens} /> : <AccessTokensLoading />}
    </>
  );
}
