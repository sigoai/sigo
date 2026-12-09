import type {
  CreatedPersonalAccessToken,
  PersonalAccessTokenSummary,
} from "@sigo/accounts/contract";
import { useState } from "react";

import { Alert, AlertDescription, Button, Skeleton, toast } from "../../ui/index.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import {
  CreatedTokenDialog,
  CreateTokenDialog,
  RevokeTokenDialog,
} from "./access-token-dialogs.tsx";
import { AccessTokenList, AccessTokensEmpty, AccessTokensIntro } from "./access-token-list.tsx";
import { AccessTokenLimitReached, type AccessTokensApi } from "./access-tokens-api.ts";
import {
  useAccessTokenList,
  useAccessTokensApi,
  useCreateAccessToken,
  useRevokeAccessToken,
} from "./use-access-tokens.ts";

// Settings -> Personal access tokens (board DeskAccessTokens, decision 0096), shared by Web and Desktop. The full token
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

function TokensBody({ tokens }: { tokens: { origin: string; api: AccessTokensApi } }) {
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
    // An expired token already stopped working, so Delete needs no confirmation (decision 0096).
    if (token.expiresAt !== null && token.expiresAt <= now) revoke.mutate(token.id);
    else setDialog({ kind: "revoke", token });
  }

  if (list.isPending) return <Skeleton className="h-44 w-full" />;
  if (list.isError)
    return (
      <div className="flex flex-col items-start gap-2">
        <Alert variant="destructive">
          <AlertDescription>
            Could not load Personal access tokens. Check your network and try again.
          </AlertDescription>
        </Alert>
        <Button type="button" variant="secondary" onClick={() => void list.refetch()}>
          Retry
        </Button>
      </div>
    );

  const failure = create.isError
    ? create.error instanceof AccessTokenLimitReached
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
      {tokens ? (
        <TokensBody key={tokens.origin} tokens={tokens} />
      ) : (
        <Skeleton className="h-44 w-full" />
      )}
    </>
  );
}
