import { mobileExplainerReviewDocument } from "@sigo/explainers/client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";

import { PageHeaderDeclaration } from "../page-header/page-header-slot.tsx";
import { backItem } from "../page-header/page-header.ts";
import { Button, LoadingPanel, Toggle } from "../ui/index.ts";
import type { MobileExplainerAccess } from "./explainer-request.ts";
import { MobileReviewFindings } from "./explainer-review-findings.tsx";
import { useMobilePublicLink } from "./explainer-sharing.ts";
import { NativeExplainerReader } from "./native-explainer-reader.tsx";

export function MobileExplainerPublicReview({
  access,
  id,
  onBack,
  onDone,
}: {
  access: MobileExplainerAccess;
  id: string;
  onBack: (() => void) | undefined;
  onDone: () => void;
}) {
  const { status, review, change } = useMobilePublicLink(access, id, true);
  const started = useRef(false);
  const { mutate: prepare } = review;
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    prepare(false);
  }, [prepare]);

  const { height, fontScale } = useWindowDimensions();
  const [showChanges, setShowChanges] = useState(true);
  const [jump, setJump] = useState<
    | { kind: "explainer-change"; order: number; count: number }
    | { kind: "explainer-review-finding"; id: number; count: number }
  >();
  const [unavailable, setUnavailable] = useState(false);
  const preview = review.data;
  const comparison = preview?.comparison;
  const source = comparison && showChanges ? comparison.html : preview?.html;
  const document = useMemo(
    () => source && mobileExplainerReviewDocument(source, fontScale),
    [source, fontScale],
  );
  const changes = comparison && comparison.added + comparison.removed + comparison.modified;
  const outdated = !!preview && status.data?.latest !== preview.version;
  const enabled =
    status.isSuccess &&
    !status.data?.removedAt &&
    !outdated &&
    !unavailable &&
    !review.isPending &&
    !review.isError &&
    !change.isPending;
  const byline = Boolean(preview?.byline);

  function showFinding(findingId: number) {
    setShowChanges(false);
    setJump((previous) => ({
      kind: "explainer-review-finding",
      id: findingId,
      count: (previous?.count ?? 0) + 1,
    }));
  }

  function jumpToChange() {
    if (!changes) return;
    setShowChanges(true);
    setJump((previous) => ({
      kind: "explainer-change",
      order: previous?.kind === "explainer-change" ? (previous.order % changes) + 1 : 1,
      count: (previous?.count ?? 0) + 1,
    }));
  }

  return (
    <View style={styles.fill} className="bg-surface-canvas">
      <PageHeaderDeclaration
        header={{
          title: "What readers will see",
          ...(onBack && { left: [backItem({ title: "Back", onPress: onBack })] }),
        }}
      />
      {document && !unavailable ? (
        <View style={styles.fill}>
          <NativeExplainerReader
            style={styles.fill}
            document={document}
            find=""
            command={jump && JSON.stringify(jump)}
            onUnavailable={() => setUnavailable(true)}
          />
          {preview && (
            <Text className="border-t border-line-hair px-3 py-2 text-caption text-fg-muted">
              {`Made with Sigo${preview.byline ? ` \u00b7 By ${preview.byline}` : ""} \u00b7 ${new Date(preview.publishedAt).toLocaleDateString()} \u00b7 Content is not verified by Sigo \u00b7 Report`}
            </Text>
          )}
        </View>
      ) : (
        <View style={styles.fill} className="justify-center px-4">
          {review.isPending ? (
            <LoadingPanel label="Preparing preview" />
          ) : (
            <Text className="text-body text-fg-muted">Could not display the public preview.</Text>
          )}
        </View>
      )}
      <View className="gap-2 rounded-t-card bg-surface-grouped p-4">
        <Text accessibilityRole="header" className="text-title font-semibold text-fg">
          {status.data?.link ? "Update the public page" : "Make this page public"}
        </Text>
        <Text className="text-caption text-fg-muted">
          Anyone with the link can read this page and forward it.
        </Text>
        <ScrollView
          style={{ maxHeight: height * 0.2 }}
          contentContainerClassName="gap-2"
          keyboardShouldPersistTaps="handled"
        >
          {comparison && (
            <View className="flex-row flex-wrap items-center gap-2">
              <Text className="flex-1 text-caption text-fg">{`${changes} changes since v${comparison.version}`}</Text>
              <Button variant="secondary" onPress={jumpToChange} disabled={!changes}>
                Next
              </Button>
              <Button
                variant="ghost"
                onPress={() => {
                  setJump(undefined);
                  setShowChanges(!showChanges);
                }}
              >
                {showChanges ? "Hide changes" : "Show changes"}
              </Button>
            </View>
          )}
          {preview && (
            <MobileReviewFindings
              key={preview.token}
              id={id}
              version={preview.version}
              findings={preview.findings}
              show={showFinding}
            />
          )}
          {(outdated || review.isError || unavailable) && (
            <Button
              variant="secondary"
              onPress={() => {
                setUnavailable(false);
                setJump(undefined);
                prepare(byline);
              }}
            >
              Refresh preview
            </Button>
          )}
        </ScrollView>
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-body text-fg">Show my name</Text>
          <Toggle
            accessibilityLabel="Show my name"
            on={byline}
            disabled={!preview || review.isPending || change.isPending}
            onChange={(author) => {
              setJump(undefined);
              prepare(author);
            }}
          />
        </View>
        {preview && (
          <Button
            full
            disabled={!enabled || preview.blocked}
            loading={change.isPending}
            onPress={() => {
              if (enabled && !preview.blocked)
                change.mutate(
                  { action: "approve", version: preview.version, token: preview.token },
                  { onSuccess: onDone },
                );
            }}
          >
            {`Make v${preview.version} public`}
          </Button>
        )}
        {preview?.blocked && (
          <Text className="text-caption text-fg-muted">Remove secrets to continue.</Text>
        )}
        {change.isError && (
          <Text accessibilityRole="alert" className="text-caption text-danger">
            {change.error.message}
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
