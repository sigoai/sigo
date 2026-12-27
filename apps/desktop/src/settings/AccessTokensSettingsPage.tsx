import { type Accessor, cleanup, computed, effect, signal, View } from "nsh";
import { type AccountSnapshot, SigoAccount } from "sigo-native";

import {
  SettingsButton,
  SettingsEmpty,
  SettingsLoading,
  SettingsMenuButton,
  SettingsNotice,
  SettingsRow,
  toast,
} from "../ui/index.ts";
import {
  type AccessTokensInlineView,
  type CreatedPersonalAccessTokenData,
  currentEpochMs,
  describeToken,
  formatShortDate,
  type PersonalAccessTokenSummaryData,
} from "./access-tokens-helpers.ts";
import {
  CreatedTokenDialog,
  CreateTokenDialog,
  RevokeTokenDialog,
} from "./AccessTokensInlineViews.tsx";
import { createLoadCounter } from "./plan-usage-helpers.ts";
import type { DesktopSettingsSection } from "./settings-sections.ts";
import { SettingsPageFrame } from "./SettingsPageFrame.tsx";

export type {
  AccessTokensInlineView,
  CreatedPersonalAccessTokenData,
  PersonalAccessTokenSummaryData,
};

export interface AccessTokensSettingsPageProps {
  readonly account?: Accessor<AccountSnapshot>;
  readonly initialTokens?: Accessor<readonly PersonalAccessTokenSummaryData[] | undefined>;
  readonly initialLoading?: Accessor<boolean>;
  readonly initialError?: Accessor<string>;
  readonly initialInlineView?: AccessTokensInlineView;
  readonly initialExpiryDays?: number | null;
  readonly onListTokens?: () => Promise<readonly PersonalAccessTokenSummaryData[]>;
  readonly onCreateToken?: (
    name: string,
    expiresInDays: number | null,
  ) => Promise<CreatedPersonalAccessTokenData>;
  readonly onRevokeToken?: (id: string) => Promise<void>;
  readonly onNavigateSection?: (section: DesktopSettingsSection) => void;
}

/**
 * Personal access tokens, inside Account (`DeskAccessTokens.dc.html`, Decisions 0100 and 0167).
 *
 * Security: a new token's plaintext lives only in this component, for the one dialog that shows it.
 * It is wiped on Done or unmount, and never reaches a view model, a log or an automation snapshot.
 */
export function AccessTokensSettingsPage(props: AccessTokensSettingsPageProps) {
  const signedIn = computed(() => props.account?.().phase === "signedIn");
  const canManage = computed(() => props.account?.().canManagePersonalAccessTokens ?? true);
  const tokens = signal<readonly PersonalAccessTokenSummaryData[]>(props.initialTokens?.() ?? []);
  const loading = signal<boolean>(props.initialLoading?.() ?? false);
  const errorMessage = signal<string>(props.initialError?.() ?? "");
  const inlineView = signal<AccessTokensInlineView>(props.initialInlineView ?? { kind: "list" });

  const nameDraft = signal<string>("");
  const expiryDays = signal<number | null>(
    props.initialExpiryDays !== undefined ? props.initialExpiryDays : 90,
  );
  const referenceNowMs = signal<number>(1_795_000_000_000);
  const createError = signal<string>("");
  const limitReached = signal<boolean>(
    props.initialInlineView?.kind === "create" && Boolean(props.initialInlineView.limitError),
  );
  const pending = signal<boolean>(false);
  const loadCounter = createLoadCounter();
  let disposed = false;

  function wipeOneTimeSecret() {
    if (inlineView().kind === "created") {
      inlineView.set({ kind: "list" });
    }
  }

  cleanup(() => {
    disposed = true;
    wipeOneTimeSecret();
  });

  async function loadTokens() {
    if (!signedIn() || !canManage()) return;
    if (props.initialTokens?.() !== undefined) {
      tokens.set(props.initialTokens() ?? []);
      loading.set(false);
      errorMessage.set("");
      return;
    }
    const gen = loadCounter.next();
    loading.set(true);
    errorMessage.set("");
    try {
      const list = props.onListTokens
        ? await props.onListTokens()
        : (await SigoAccount.listPersonalAccessTokens()).map((token) =>
            Object.assign({}, token, {
              expiresAt: token.expiresAt ?? null,
              lastUsedAt: token.lastUsedAt ?? null,
            }),
          );
      if (disposed || !loadCounter.isCurrent(gen)) return;
      referenceNowMs.set(currentEpochMs());
      tokens.set(list);
    } catch (err) {
      if (disposed || !loadCounter.isCurrent(gen)) return;
      errorMessage.set(err instanceof Error ? err.message : "Check your network");
    } finally {
      if (!disposed && loadCounter.isCurrent(gen)) loading.set(false);
    }
  }

  effect(() => {
    const provided = props.initialTokens?.();
    if (provided !== undefined) {
      tokens.set(provided);
      return;
    }
    if (props.initialLoading?.() || props.initialError?.()) {
      loading.set(Boolean(props.initialLoading?.()));
      errorMessage.set(props.initialError?.() ?? "");
      return;
    }
    if (signedIn() && canManage()) {
      void loadTokens();
    } else {
      loadCounter.next();
      tokens.set([]);
      loading.set(false);
      errorMessage.set("");
      wipeOneTimeSecret();
    }
  });

  function openCreate() {
    nameDraft.set("");
    expiryDays.set(90);
    referenceNowMs.set(currentEpochMs());
    createError.set("");
    limitReached.set(false);
    inlineView.set({ kind: "create" });
  }

  async function submitCreate() {
    const trimmed = nameDraft().trim();
    if (!trimmed || trimmed.length > 64) {
      createError.set("Say what will use it, in up to 64 characters");
      return;
    }
    pending.set(true);
    createError.set("");
    limitReached.set(false);
    const accountId = props.account?.().accountId;
    try {
      const days = expiryDays();
      const result = props.onCreateToken
        ? await props.onCreateToken(trimmed, days)
        : await SigoAccount.createPersonalAccessToken(trimmed, days ?? 0);
      const created = { ...result, expiresAt: result.expiresAt ?? null };
      if (disposed || !signedIn() || props.account?.().accountId !== accountId) return;
      nameDraft.set("");
      inlineView.set({ kind: "created", token: created });
      if (props.initialTokens === undefined) {
        void loadTokens();
      } else {
        tokens.set([
          {
            id: created.id,
            name: created.name,
            displayPrefix: created.displayPrefix,
            expiresAt: created.expiresAt,
            lastUsedAt: null,
            createdAt: created.createdAt,
          },
          ...tokens(),
        ]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Couldn't create the token";
      if (msg.toLowerCase().includes("limit")) {
        limitReached.set(true);
      } else if (!msg.toLowerCase().includes("cancel")) {
        createError.set(msg);
      }
    } finally {
      pending.set(false);
    }
  }

  async function executeRevoke(token: PersonalAccessTokenSummaryData) {
    pending.set(true);
    try {
      if (props.onRevokeToken) {
        await props.onRevokeToken(token.id);
      } else {
        await SigoAccount.revokePersonalAccessToken(token.id);
      }
      tokens.set(tokens().filter((t) => t.id !== token.id));
      inlineView.set({ kind: "list" });
    } catch {
      toast({
        title: "Couldn't revoke the token. Check your network",
        tone: "danger",
      });
    } finally {
      pending.set(false);
    }
  }

  const closeDialog = () => inlineView.set({ kind: "list" });
  const hasList = () =>
    signedIn() && canManage() && !loading() && !errorMessage() && tokens().length > 0;

  return (
    <SettingsPageFrame
      title="Personal access tokens"
      backLabel="Back to Account"
      onBack={() => props.onNavigateSection?.("account")}
      action={
        hasList() ? (
          <SettingsButton
            testID="desk-settings-tokens-create-btn"
            icon="plus"
            label="Create token"
            onPress={openCreate}
          />
        ) : null
      }
    >
      <View testID="desk-settings-page-tokens" class="flex-col">
        {() => content()}
        {() => dialog()}
      </View>
    </SettingsPageFrame>
  );

  function dialog() {
    const view = inlineView();
    if (!signedIn() || !canManage()) return null;
    switch (view.kind) {
      case "create":
        return (
          <CreateTokenDialog
            nameDraft={nameDraft}
            onNameChange={(value) => nameDraft.set(value)}
            expiryDays={expiryDays}
            onExpiryChange={(days) => expiryDays.set(days)}
            referenceNowMs={referenceNowMs}
            limitReached={limitReached}
            createError={createError}
            pending={pending}
            onCancel={closeDialog}
            onSubmit={() => void submitCreate()}
          />
        );
      case "created":
        return <CreatedTokenDialog token={view.token} onDone={wipeOneTimeSecret} />;
      case "revoke":
        return (
          <RevokeTokenDialog
            token={view.token}
            pending={pending}
            onCancel={closeDialog}
            onConfirm={() => void executeRevoke(view.token)}
          />
        );
      default:
        return null;
    }
  }

  function content() {
    if (!signedIn()) {
      return (
        <SettingsEmpty
          testID="desk-settings-signed-out-tokens"
          text="Sign in to create tokens for scripts and servers"
        >
          <SettingsButton
            testID="desk-settings-tokens-go-account"
            variant="primary"
            label="Sign in"
            onPress={() => props.onNavigateSection?.("account")}
          />
        </SettingsEmpty>
      );
    }
    if (!canManage()) {
      return (
        <SettingsEmpty
          testID="desk-settings-tokens-restricted"
          text="This computer signed in with a token, and a token can't manage other tokens. Sign in with your account first"
        />
      );
    }
    if (loading()) {
      return <SettingsLoading testID="desk-settings-tokens-loading" label="Loading tokens" />;
    }
    if (errorMessage()) {
      return (
        <SettingsNotice
          testID="desk-settings-tokens-error"
          role="alert"
          title="Couldn't load your tokens"
          description={errorMessage()}
        >
          <SettingsButton
            testID="desk-settings-tokens-retry"
            inset
            variant="fix"
            label="Try again"
            onPress={() => void loadTokens()}
          />
        </SettingsNotice>
      );
    }
    if (tokens().length === 0) {
      return (
        <SettingsEmpty
          testID="desk-settings-tokens-empty"
          text="Let a script or a server sign in as you, without a browser"
        >
          <SettingsButton
            testID="desk-settings-tokens-empty-create"
            variant="primary"
            label="Create token"
            onPress={openCreate}
          />
        </SettingsEmpty>
      );
    }
    return (
      <View testID="desk-settings-tokens-list" class="flex-col">
        {tokens().map((token) => tokenRow(token))}
      </View>
    );
  }

  function tokenRow(token: PersonalAccessTokenSummaryData) {
    const { word, expired, soon } = describeToken(token, referenceNowMs());
    const ends = token.expiresAt === null ? "never expires" : formatShortDate(token.expiresAt);
    return (
      <SettingsRow
        testID={`desk-settings-token-row-${token.id}`}
        title={token.name}
        value={word}
        valueTone={soon ? "attention" : "default"}
      >
        <SettingsMenuButton
          testID={`desk-settings-token-action-${token.id}`}
          menuId="desk-settings-token"
          accessibilityLabel={`More for ${token.name}`}
          disabled={pending()}
          items={() => [
            { id: "prefix", label: `${token.displayPrefix}…`, disabled: true },
            {
              id: "dates",
              label: `Created ${formatShortDate(token.createdAt)}, ${
                token.expiresAt === null ? ends : `${expired ? "expired" : "expires"} ${ends}`
              }`,
              disabled: true,
            },
            { type: "separator" },
            expired
              ? { id: "delete", label: "Delete", onSelect: () => void executeRevoke(token) }
              : {
                  id: "revoke",
                  label: "Revoke…",
                  onSelect: () => inlineView.set({ kind: "revoke", token }),
                },
          ]}
        />
      </SettingsRow>
    );
  }
}
