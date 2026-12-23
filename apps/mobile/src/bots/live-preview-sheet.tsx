// In-app authenticated WebView for Bot Live Previews (Decision 0050 & 0053) plus read-only diff and QA media viewers.
// Redeems single-use grant tokens from `openLivePreview` inside an isolated WebView (`useExpoModulesBridge={false}`),
// never exposing preview grants to external browsers.
import { DomWebView } from "@expo/dom-webview";
import type {
  BotProofMedia,
  GetProofDiffResponse,
  OpenLivePreviewResponse,
} from "@sigo/bots/contract";
import { environmentPreviewPath } from "@sigo/cloud-environments/contract";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { readServiceRelay } from "../account/service-relay.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, Callout, Icon, LoadingPanel } from "../ui/index.ts";

export type ActiveLivePreviewGrant = Extract<OpenLivePreviewResponse, { readonly ok: true }>;

/**
 * Builds the authenticated Relay-tunneled redeem URL for in-app WebView grant redemption on the Relay origin from the
 * Service's discovery document (ADR-0040), isolated from the Service origin that holds Account endpoints.
 */
export function buildLivePreviewRedeemUrl(
  relay: URL,
  grant: ActiveLivePreviewGrant,
  environmentId?: string,
): string {
  const path = environmentId
    ? environmentPreviewPath(environmentId, grant.redeemPath)
    : grant.redeemPath.startsWith("/")
      ? grant.redeemPath
      : `/${grant.redeemPath}`;
  const url = new URL(path, relay.origin);
  if (!url.searchParams.has("grant")) {
    url.searchParams.set("grant", grant.grantToken);
  }
  return url.href;
}

export function LivePreviewModal({
  service,
  environmentId,
  grant,
  onClose,
}: {
  readonly service: URL;
  readonly environmentId?: string | undefined;
  readonly grant: ActiveLivePreviewGrant | undefined;
  readonly onClose: () => void;
}) {
  if (!grant) return null;
  return (
    <LivePreviewScreen
      service={service}
      environmentId={environmentId}
      grant={grant}
      onClose={onClose}
    />
  );
}

function LivePreviewScreen({
  service,
  environmentId,
  grant,
  onClose,
}: {
  readonly service: URL;
  readonly environmentId?: string | undefined;
  readonly grant: ActiveLivePreviewGrant;
  readonly onClose: () => void;
}) {
  const colors = useThemeColors();
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadError, setLoadError] = useState(false);
  // The Relay origin is a deployment constant of the Service, so one successful discovery read stays valid.
  const relay = useQuery({
    queryKey: ["service-relay", service.origin],
    queryFn: ({ signal }) => readServiceRelay(service, signal),
    staleTime: Infinity,
  });
  const redeemUrl = relay.data && buildLivePreviewRedeemUrl(relay.data, grant, environmentId);

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <SafeAreaView className="flex-1 bg-surface-canvas" testID="live-preview-modal">
        <View
          style={[styles.header, { borderBottomColor: colors.lineHair }]}
          className="flex-row items-center gap-2 px-4 py-2.5"
        >
          <Button size="small" variant="ghost" testID="live-preview-close" onPress={onClose}>
            Done
          </Button>
          <View className="min-w-0 flex-1 items-center">
            <View className="flex-row items-center gap-1.5">
              <Icon
                accessible={false}
                name="lock-closed-outline"
                size={13}
                color={colors.fgMuted}
              />
              <Text numberOfLines={1} className="text-body font-semibold text-fg">
                {grant.title}
              </Text>
            </View>
            <Text className="text-caption text-fg-subtle">Authenticated in-app preview</Text>
          </View>
          <Pressable
            testID="live-preview-reload"
            accessibilityRole="button"
            accessibilityLabel="Reload preview"
            onPress={() => {
              setLoadError(false);
              setReloadNonce((n) => n + 1);
              if (relay.isError) void relay.refetch();
            }}
            style={styles.iconBtn}
          >
            <Icon accessible={false} name="refresh" size={18} color={colors.fg} />
          </Pressable>
        </View>

        {relay.isError ? (
          <View className="flex-1 justify-center p-4">
            <Callout
              tone="warning"
              testID="live-preview-error"
              action={{ label: "Retry", onPress: () => void relay.refetch() }}
            >
              Could not reach the server for this Live Preview. Check your connection and try again.
            </Callout>
          </View>
        ) : !redeemUrl ? (
          <LoadingPanel label="Loading preview" />
        ) : loadError ? (
          <View className="flex-1 justify-center p-4">
            <Callout
              tone="warning"
              testID="live-preview-error"
              action={{
                label: "Retry",
                onPress: () => {
                  setLoadError(false);
                  setReloadNonce((n) => n + 1);
                },
              }}
            >
              Could not load this Live Preview. Check that the preview server is running.
            </Callout>
          </View>
        ) : (
          <DomWebView
            key={`${grant.proofId}:${reloadNonce}`}
            testID="live-preview-webview"
            source={{ uri: redeemUrl }}
            useExpoModulesBridge={false}
            style={styles.webview}
            onRenderProcessGone={() => setLoadError(true)}
            onContentProcessDidTerminate={() => setLoadError(true)}
          />
        )}
      </SafeAreaView>
    </Modal>
  );
}

/** Read-only diff viewer modal for Delivery card file lists (Decision 0038 & 0050). */
export function ProofDiffModal({
  visible,
  loading,
  error,
  data,
  initialFilePath,
  onClose,
}: {
  readonly visible: boolean;
  readonly loading: boolean;
  readonly error?: string | undefined;
  readonly data?: GetProofDiffResponse | undefined;
  readonly initialFilePath?: string | undefined;
  readonly onClose: () => void;
}) {
  const colors = useThemeColors();
  if (!visible) return null;
  const files = initialFilePath
    ? (data?.files.filter((item) => item.path === initialFilePath) ?? [])
    : (data?.files ?? []);

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView className="flex-1 bg-surface-grouped" testID="proof-diff-modal">
        <View
          style={[styles.header, { borderBottomColor: colors.lineHair }]}
          className="flex-row items-center justify-between px-4 py-3"
        >
          <Button size="small" variant="ghost" testID="proof-diff-close" onPress={onClose}>
            Done
          </Button>
          <Text numberOfLines={1} className="flex-1 text-center text-body font-semibold text-fg">
            {data ? `#${data.taskNumber} Changes` : "Changes"}
          </Text>
          <View className="w-12" />
        </View>

        {loading ? (
          <LoadingPanel label="Loading diff" />
        ) : error ? (
          <View className="p-4">
            <Callout tone="destructive" alert>
              {error}
            </Callout>
          </View>
        ) : (
          <ScrollView contentContainerClassName="gap-3 p-4 pb-10">
            {files.length === 0 && (
              <Text testID="proof-diff-empty" className="p-2 text-center text-body text-fg-muted">
                {initialFilePath
                  ? `No change to show for ${initialFilePath}.`
                  : "No changes to show."}
              </Text>
            )}
            {files.map((file) => (
              <View
                key={file.path}
                className="overflow-hidden rounded-card border border-line-hair bg-surface-card"
              >
                <View className="flex-row items-center justify-between border-b border-line-hair px-3 py-2">
                  <Text numberOfLines={1} className="flex-1 font-mono text-caption text-fg">
                    {file.path}
                  </Text>
                  <Text className="font-mono text-caption">
                    <Text className="text-fg-diff-added">{`+${file.add}`}</Text>{" "}
                    <Text className="text-fg-diff-removed">{`−${file.del}`}</Text>
                  </Text>
                </View>
                <View className="bg-surface-terminal p-3">
                  <Text selectable className="font-mono text-caption text-fg-terminal">
                    {file.binary
                      ? "Binary file changed."
                      : file.oversized
                        ? "Diff omitted because file exceeds preview size limit."
                        : (file.diff ?? "No textual diff hunks available.")}
                  </Text>
                </View>
              </View>
            ))}
          </ScrollView>
        )}
      </SafeAreaView>
    </Modal>
  );
}

/** Read-only QA screenshot / recording detail modal for Delivery cards. */
export function ProofMediaModal({
  visible,
  title,
  media,
  initialMediaId,
  onClose,
}: {
  readonly visible: boolean;
  readonly title: string;
  readonly media: readonly BotProofMedia[];
  readonly initialMediaId?: string | undefined;
  readonly onClose: () => void;
}) {
  const colors = useThemeColors();
  if (!visible) return null;
  const active = media.find((item) => item.id === initialMediaId) ?? media[0];
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView className="flex-1 bg-surface-grouped" testID="proof-media-modal">
        <View
          style={[styles.header, { borderBottomColor: colors.lineHair }]}
          className="flex-row items-center justify-between px-4 py-3"
        >
          <Button size="small" variant="ghost" onPress={onClose}>
            Done
          </Button>
          <Text numberOfLines={1} className="flex-1 text-center text-body font-semibold text-fg">
            {active?.label ?? title}
          </Text>
          <View className="w-12" />
        </View>
        <ScrollView contentContainerClassName="gap-3 p-4">
          {media.map((item) => (
            <View
              key={item.id}
              className="gap-2 rounded-card border border-line-hair bg-surface-card p-3.5"
            >
              <View className="flex-row items-center gap-2">
                <Icon
                  accessible={false}
                  name={item.kind === "recording" ? "play" : "browsers-outline"}
                  size={16}
                  color={colors.fgMuted}
                />
                <Text className="text-body font-semibold text-fg">{item.label}</Text>
              </View>
              {item.kind === "screenshot" && item.dataUrl ? (
                <Image
                  source={{ uri: item.dataUrl }}
                  accessibilityLabel={item.label}
                  resizeMode="contain"
                  style={[
                    styles.screenshot,
                    item.width && item.height ? { aspectRatio: item.width / item.height } : null,
                  ]}
                />
              ) : (
                <Text testID={`proof-media-note-${item.id}`} className="text-label text-fg-subtle">
                  {`Open this delivery in Sigo on your computer to ${item.kind === "recording" ? "watch the recording" : "see the screenshot"}.`}
                </Text>
              )}
            </View>
          ))}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  header: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  webview: {
    flex: 1,
  },
  screenshot: {
    width: "100%",
    aspectRatio: 1.6,
  },
});
