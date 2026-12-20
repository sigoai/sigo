import { type Accessor, cleanup, computed, effect, signal, Text, View } from "nsh";
import { type AccountSnapshot, SigoAccount } from "sigo-native";

import { Button, Icon, toast } from "../ui/index.ts";
import {
  type AccessTokensInlineView,
  type CreatedPersonalAccessTokenData,
  currentEpochMs,
  formatExpiryMeta,
  formatLastUsed,
  formatShortDate,
  parseCreatedTokenJson,
  parseTokenListJson,
  PAT_LIMIT,
  type PersonalAccessTokenSummaryData,
} from "./access-tokens-helpers.ts";
import {
  AccessTokensEmptyView,
  CreatedTokenInlinePanel,
  CreateTokenInlinePanel,
  RevokeTokenInlinePanel,
} from "./AccessTokensInlineViews.tsx";
import { createLoadCounter } from "./plan-usage-helpers.ts";
import type { DesktopSettingsSection } from "./settings-sections.ts";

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
 * Native Settings -> `Personal access tokens` page (`DeskAccessTokens.dc.html`, Decision 0100 &
 * 0158, `DU-015`, SIGO-1120).
 *
 * Lists, creates (via native confirmation broker, SESSION_ONLY), and revokes/deletes personal
 * access tokens. All secondary flows expand inline inside the Settings right column.
 *
 * Security: newly created plaintext tokens live strictly in local component state for the
 * one-time copy screen and are wiped immediately on `Done` or unmount. They are never written
 * to view-model slices, logs, or automation snapshots.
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
        : parseTokenListJson(await SigoAccount.listPersonalAccessTokens());
      if (disposed || !loadCounter.isCurrent(gen)) return;
      referenceNowMs.set(currentEpochMs());
      tokens.set(list);
    } catch (err) {
      if (disposed || !loadCounter.isCurrent(gen)) return;
      errorMessage.set(err instanceof Error ? err.message : "Check your network and try again.");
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
      createError.set("Enter a token name between 1 and 64 characters.");
      return;
    }
    pending.set(true);
    createError.set("");
    limitReached.set(false);
    const accountId = props.account?.().accountId;
    try {
      const days = expiryDays();
      const created = props.onCreateToken
        ? await props.onCreateToken(trimmed, days)
        : parseCreatedTokenJson(await SigoAccount.createPersonalAccessToken(trimmed, days ?? 0));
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
      const msg = err instanceof Error ? err.message : "Could not create token.";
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
        title: "Could not revoke the token. Check your network and try again.",
        tone: "danger",
      });
    } finally {
      pending.set(false);
    }
  }

  return (
    <View testID="desk-settings-page-tokens" class="flex-col gap-5">
      {() => {
        if (!signedIn()) {
          return (
            <View
              testID="desk-settings-signed-out-tokens"
              class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-3"
            >
              <View class="flex-col gap-1">
                <Text class="text-(--text-body) font-semibold text-fg select-none">
                  Sign in to manage Personal access tokens
                </Text>
                <Text class="text-(--text-label) text-fg-muted select-none">
                  Sign in under Account and devices to create and revoke tokens for scripts, CI, and
                  the sigo CLI.
                </Text>
              </View>
              <View class="flex-row">
                <Button
                  testID="desk-settings-tokens-go-account"
                  variant="primary"
                  size="sm"
                  label="Sign in"
                  accessibilityLabel="Go to Account and devices to sign in"
                  onPress={() => props.onNavigateSection?.("account")}
                />
              </View>
            </View>
          );
        }

        if (!canManage()) {
          return (
            <View
              testID="desk-settings-tokens-restricted"
              role="status"
              class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-1"
            >
              <Text class="text-(--text-body) font-semibold text-fg select-none">
                Interactive sign-in required
              </Text>
              <Text class="text-(--text-label) text-fg-muted select-none">
                Personal access tokens cannot manage other tokens. Sign in with your account in
                Account and devices to create or revoke tokens.
              </Text>
            </View>
          );
        }

        const view = inlineView();
        if (view.kind === "create") {
          return (
            <CreateTokenInlinePanel
              nameDraft={nameDraft}
              onNameChange={(val) => nameDraft.set(val)}
              expiryDays={expiryDays}
              onExpiryChange={(days) => expiryDays.set(days)}
              referenceNowMs={referenceNowMs}
              limitReached={limitReached}
              createError={createError}
              pending={pending}
              onCancel={() => inlineView.set({ kind: "list" })}
              onSubmit={() => void submitCreate()}
            />
          );
        }
        if (view.kind === "created") {
          return <CreatedTokenInlinePanel token={view.token} onDone={wipeOneTimeSecret} />;
        }
        if (view.kind === "revoke") {
          return (
            <RevokeTokenInlinePanel
              token={view.token}
              pending={pending}
              onCancel={() => inlineView.set({ kind: "list" })}
              onConfirm={() => void executeRevoke(view.token)}
            />
          );
        }

        const nowMs = referenceNowMs();
        const list = tokens();
        const activeCount = list.filter((t) => t.expiresAt === null || t.expiresAt > nowMs).length;

        return (
          <View class="flex-col gap-5">
            <Text class="px-1 text-(--text-label) text-fg-muted select-none">
              Let scripts, CI, and the sigo CLI sign in to your account without a browser.
            </Text>

            {loading() ? (
              <View
                testID="desk-settings-tokens-loading"
                role="status"
                class="rounded-(--radius-card) bg-surface-card border border-line-hair px-3 py-3 flex-row items-center gap-2"
              >
                <Icon name="loader-2" size="sm" tone="muted" />
                <Text class="text-(--text-body) text-fg-muted select-none">Loading tokens...</Text>
              </View>
            ) : errorMessage() ? (
              <View
                testID="desk-settings-tokens-error"
                role="alert"
                class="rounded-(--radius-card) bg-surface-card border border-line-hair p-4 flex-col gap-3"
              >
                <View class="flex-col gap-1">
                  <Text class="text-(--text-body) font-semibold text-fg select-none">
                    Could not load Personal access tokens
                  </Text>
                  <Text class="text-(--text-label) text-fg-muted select-none">
                    {errorMessage()}
                  </Text>
                </View>
                <View class="flex-row">
                  <Button
                    testID="desk-settings-tokens-retry"
                    variant="secondary"
                    size="sm"
                    label="Retry"
                    accessibilityLabel="Retry loading tokens"
                    onPress={() => void loadTokens()}
                  />
                </View>
              </View>
            ) : list.length === 0 ? (
              <AccessTokensEmptyView onCreate={openCreate} />
            ) : (
              <View class="flex-col gap-3">
                <View class="px-1 flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2">
                    <Text class="text-(--text-body) font-semibold text-fg select-none">Tokens</Text>
                    <Text class="text-(--text-label) text-fg-muted select-none">
                      {`${activeCount} of ${PAT_LIMIT}`}
                    </Text>
                  </View>
                  <Button
                    testID="desk-settings-tokens-create-btn"
                    variant="primary"
                    size="sm"
                    icon="plus"
                    label="Create token"
                    accessibilityLabel="Create personal access token"
                    onPress={openCreate}
                  />
                </View>

                <View
                  testID="desk-settings-tokens-list"
                  class="rounded-(--radius-card) bg-surface-card border border-line-hair flex-col overflow-hidden"
                >
                  <Each of={tokens()} key={(t) => t.id}>
                    {(tokenAccessor, idx) => {
                      const token = tokenAccessor();
                      const expiry = formatExpiryMeta(token.expiresAt, nowMs);
                      const actionLabel = expiry.expired ? "Delete" : "Revoke";
                      return (
                        <View
                          testID={`desk-settings-token-row-${token.id}`}
                          class={`px-3 py-2.5 flex-row items-center justify-between gap-3 ${idx() > 0 ? "border-t border-line-hair" : ""}`}
                        >
                          <View class="flex-1 min-w-0 flex-col gap-0.5">
                            <View class="flex-row items-center gap-2">
                              <Text class="text-(--text-body) font-semibold text-fg select-none">
                                {token.name}
                              </Text>
                              {expiry.expired ? (
                                <View class="px-1.5 py-0.5 rounded-(--radius-capsule) bg-fill-strong">
                                  <Text class="text-(--text-caption) text-fg-muted select-none">
                                    Expired
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                            <Text class="text-(--text-caption) text-fg-muted select-none">
                              {`${token.displayPrefix} · Created ${formatShortDate(token.createdAt)} · ${formatLastUsed(token.lastUsedAt, nowMs)}`}
                            </Text>
                          </View>
                          <View class="flex-row items-center gap-2.5 shrink-0">
                            {expiry.soon ? (
                              <Icon name="alert-triangle" size="sm" tone="attention" />
                            ) : null}
                            <Text
                              class={`text-(--text-caption) select-none ${expiry.soon ? "text-status-attention" : "text-fg-muted"}`}
                            >
                              {expiry.label}
                            </Text>
                            <Button
                              testID={`desk-settings-token-action-${token.id}`}
                              variant="ghost"
                              size="sm"
                              label={actionLabel}
                              disabled={pending()}
                              accessibilityLabel={`${actionLabel} ${token.name}`}
                              onPress={() =>
                                expiry.expired
                                  ? void executeRevoke(token)
                                  : inlineView.set({ kind: "revoke", token })
                              }
                            />
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                </View>

                <Text class="px-1 text-(--text-caption) text-fg-subtle select-none">
                  Send a token as Authorization: Bearer, or link a computer with sigo computer link
                  --token. Expired tokens stay listed until you delete them.
                </Text>
              </View>
            )}
          </View>
        );
      }}
    </View>
  );
}
