import { mobileExplainerDocument } from "@sigo/explainers/client";
import { EXPLAINER_RETENTION_MS } from "@sigo/explainers/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { use, useMemo, useState } from "react";
import {
  Alert,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";

import { useNow } from "../inbox/use-now.ts";
import type { MobileExplainerPlace, MobileExplainerTarget } from "../mobile-launch.ts";
import { PageHeaderDeclaration } from "../page-header/page-header-slot.tsx";
import type { PageHeaderItem } from "../page-header/page-header.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  Button,
  EmptyState,
  LoadingPanel,
  Segmented,
  Skeleton,
  SkeletonList,
} from "../ui/index.ts";
import { MobileExplainerContext } from "./explainer-context.ts";
import {
  useExplainerAccount,
  useExplainerBody,
  useExplainerList,
  useExplainerThumbnail,
} from "./explainer-data.ts";
import { MobileExplainerInteractions } from "./explainer-interactions.tsx";
import { MobileExplainerPublicReview } from "./explainer-public-review.tsx";
import { useExplainerReaderAccount } from "./explainer-reader-account.ts";
import { ExplainerSearchResults } from "./explainer-search.tsx";
import { NativeExplainerReader } from "./native-explainer-reader.tsx";

function ExplainerCard({
  service,
  accountId,
  target,
  title,
  version,
  thumbnail,
  byline,
  compact,
  onOpen,
}: {
  service: URL;
  accountId: string | undefined;
  target: MobileExplainerTarget;
  title: string;
  version: number;
  thumbnail: number | undefined;
  byline: string;
  compact?: boolean;
  onOpen: () => void;
}) {
  const image = useExplainerThumbnail(
    service,
    accountId,
    target,
    version,
    compact ? undefined : thumbnail,
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onOpen}
      className="gap-1"
    >
      {!compact &&
        (image.data ? (
          <Image
            accessible={false}
            className="aspect-video w-full rounded-card"
            resizeMode="cover"
            source={{ uri: image.data }}
          />
        ) : (
          <View className="aspect-video justify-end rounded-card border border-line-hair bg-surface-card p-4">
            <Text className="text-title font-semibold text-fg">{title}</Text>
          </View>
        ))}
      <Text className="text-body font-semibold text-fg">{title}</Text>
      <Text className="text-caption text-fg-muted">{byline}</Text>
    </Pressable>
  );
}

function List({ service }: { service: URL }) {
  const context = use(MobileExplainerContext);
  const { accountId } = useExplainerAccount(service);
  const [audience, setAudience] = useState<"mine" | "shared">("mine");
  const [showOlder, setShowOlder] = useState(false);
  const [query, setQuery] = useState("");
  const items = useExplainerList(service, accountId, audience === "shared");
  const now = useNow();
  const rows = items.data?.filter((item) => !("deletedAt" in item) || item.deletedAt == null) ?? [];
  const older = rows.filter(
    (item) => "id" in item && now - (item.lastUsedAt ?? item.updatedAt) >= EXPLAINER_RETENTION_MS,
  );
  function card(item: (typeof rows)[number], compact = false) {
    const target =
      "entryId" in item ? { id: item.entryId, workspaceId: item.workspaceId } : { id: item.id };
    const date = new Date(item.updatedAt).toLocaleDateString();
    const author =
      "authorName" in item
        ? item.formerMember
          ? `by ${item.authorName}, former member`
          : item.authorName
        : undefined;
    return (
      <ExplainerCard
        key={JSON.stringify(target)}
        service={service}
        accountId={accountId}
        target={target}
        title={item.title}
        version={item.version}
        thumbnail={item.thumbnail}
        byline={author ? `${author} · ${date}` : date}
        compact={compact}
        onOpen={() => context?.open(target)}
      />
    );
  }
  return (
    <>
      <PageHeaderDeclaration
        header={{
          title: "Explainers",
          titleMode: "large",
          contentBehindBar: false,
          search: {
            placeholder: "Search Explainers",
            onChangeText: setQuery,
            onCancel: () => setQuery(""),
          },
        }}
      />
      <ScrollView
        className="flex-1 bg-surface-grouped"
        contentContainerClassName="gap-4 p-4"
        keyboardShouldPersistTaps="handled"
      >
        {query.trim() ? (
          <ExplainerSearchResults query={query} onChoose={() => setQuery("")} />
        ) : (
          <>
            <Segmented
              options={[
                { value: "mine", label: "Mine" },
                { value: "shared", label: "Shared with me" },
              ]}
              value={audience}
              onChange={setAudience}
              accessibilityRole="tab"
              accessibilityLabel="Explainers"
            />
            {items.isPending && (
              <SkeletonList
                count={2}
                accessibilityLabel="Loading Explainers"
                className="gap-4"
                renderItem={() => (
                  <View className="gap-2">
                    <Skeleton className="aspect-video w-full rounded-card" />
                    <Skeleton className="h-3 w-[70%] rounded-full" />
                    <Skeleton className="h-2.5 w-[40%] rounded-full" />
                  </View>
                )}
              />
            )}
            {items.isError && (
              <EmptyState
                icon="alert-circle-outline"
                title="Could not load Explainers"
                text="Try again when the Service is available."
              />
            )}
            {items.isSuccess && rows.length === 0 && (
              <EmptyState
                icon="document-text-outline"
                title={
                  audience === "mine" ? "Ask an agent to explain something" : "No shared Explainers"
                }
                text={
                  audience === "mine"
                    ? "The page it makes is kept here, on every device."
                    : "Explainers shared with you will appear here."
                }
              />
            )}
            {rows.filter((item) => !older.includes(item)).map((item) => card(item))}
            {older.length > 0 && (
              <Button
                variant="ghost"
                onPress={() => setShowOlder(!showOlder)}
                accessibilityLabel={
                  showOlder ? "Collapse Older Explainers" : "Expand Older Explainers"
                }
              >
                Older
              </Button>
            )}
            {showOlder && older.map((item) => card(item, true))}
          </>
        )}
      </ScrollView>
    </>
  );
}

function Reader({
  service,
  target,
  openTerminal,
}: {
  service: URL;
  target: MobileExplainerPlace;
  openTerminal?: ((reference: TerminalReference) => void) | undefined;
}) {
  const {
    accountId,
    bearerHash,
    offline,
    loading: accountLoading,
    checking: accountChecking,
    retry: retryAccount,
  } = useExplainerReaderAccount(service);
  const query = useExplainerBody(service, accountId, target, offline);
  const match = "match" in target ? target.match : undefined;
  const queryData = query.isError ? undefined : query.data;
  const body = queryData?.body;
  const { fontScale } = useWindowDimensions();
  const colors = useThemeColors();
  const [finding, setFinding] = useState(false);
  const [term, setTerm] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const document = useMemo(
    () => (body ? mobileExplainerDocument(body.version.html, match, fontScale) : undefined),
    [body, match, fontScale],
  );
  const sourceNote = body?.audience === "owner" ? body.version.sourceNote : undefined;
  const menu: PageHeaderItem[] = body
    ? [
        {
          kind: "menu",
          icon: "ellipsis-horizontal",
          accessibilityLabel: "More Explainer actions",
          actions: [
            ...(sourceNote
              ? [{ title: "Source note", onPress: () => Alert.alert("Source note", sourceNote) }]
              : []),
            { title: "Find in page", onPress: () => setFinding(true) },
          ],
          footer: { title: `v${body.version.version}` },
        },
      ]
    : [];
  return (
    <View style={styles.fill} className="bg-surface-canvas">
      <PageHeaderDeclaration
        header={{
          title: body?.version.title ?? "Explainer",
          right: menu,
        }}
      />
      {queryData?.offline && body && (
        <Text className="px-4 py-2 text-label text-fg-muted" accessibilityRole="text">
          Offline
        </Text>
      )}
      {finding && (
        <View className="flex-row items-center gap-2 px-4">
          <TextInput
            autoFocus
            value={term}
            onChangeText={setTerm}
            accessibilityLabel="Find in page"
            placeholder="Find in page"
            placeholderTextColor={colors.fgMuted}
            className="flex-1 rounded-card bg-fill-regular p-2 text-body text-fg"
          />
          <Button
            variant="ghost"
            onPress={() => {
              setTerm("");
              setFinding(false);
            }}
          >
            Done
          </Button>
        </View>
      )}
      {accountLoading || (accountId && query.isPending) ? (
        <LoadingPanel fill label="Opening Explainer" />
      ) : document && !unavailable ? (
        body && accountId && bearerHash && !queryData?.offline ? (
          <MobileExplainerInteractions
            key={`${service.origin}:${accountId}:${bearerHash}:${body.version.version}`}
            access={{ service, accountId, bearerHash }}
            body={body}
            document={document}
            documentKey={`${body.version.version}:${fontScale}`}
            find={term}
            onUnavailable={() => setUnavailable(true)}
            openTerminal={openTerminal}
          />
        ) : (
          <NativeExplainerReader
            style={styles.fill}
            document={document}
            find={term}
            onUnavailable={() => setUnavailable(true)}
          />
        )
      ) : (
        <View className="flex-1 items-center justify-center gap-3 p-4">
          <EmptyState
            icon="document-text-outline"
            title={queryData?.offline ? "Not saved on this phone" : "Explainer unavailable"}
            text={
              queryData?.offline
                ? "Recently opened Explainers are available offline. This one opens when you are back online."
                : "This page could not be opened."
            }
          />
          <Button
            variant="ghost"
            loading={query.isFetching || accountChecking}
            onPress={() => {
              setUnavailable(false);
              if (accountId && !offline) void query.refetch();
              else void retryAccount();
            }}
          >
            Try again
          </Button>
        </View>
      )}
    </View>
  );
}

function ReviewDestination({
  service,
  id,
  onClose,
}: {
  service: URL;
  id: string;
  onClose: () => void;
}) {
  const account = useExplainerReaderAccount(service);
  if (account.loading) return <LoadingPanel fill label="Opening public review" />;
  if (!account.accountId || !account.bearerHash || account.offline)
    return (
      <EmptyState
        icon="alert-circle-outline"
        title="Public review is unavailable"
        text="Connect to the Service and try again."
      />
    );
  return (
    <MobileExplainerPublicReview
      key={`${service.origin}:${account.accountId}:${account.bearerHash}:${id}`}
      access={{ service, accountId: account.accountId, bearerHash: account.bearerHash }}
      id={id}
      onDone={onClose}
    />
  );
}

export function MobileExplainerScreen({
  service,
  target,
  onCloseReview,
  openTerminal,
}: {
  service: URL;
  target: MobileExplainerPlace | undefined;
  onCloseReview: () => void;
  openTerminal?: ((reference: TerminalReference) => void) | undefined;
}) {
  if (target && "review" in target && target.review)
    return <ReviewDestination service={service} id={target.id} onClose={onCloseReview} />;
  return target ? (
    <Reader service={service} target={target} openTerminal={openTerminal} />
  ) : (
    <List service={service} />
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
