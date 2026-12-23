import { setStringAsync } from "expo-clipboard";
import { useState } from "react";
import { Alert, Text, View } from "react-native";

import { Button, SheetHeader, SheetScrollView, Toggle } from "../ui/index.ts";
import type {
  useMobileExplainerShare,
  useMobilePublicLink,
  useMobileShareWorkspaces,
} from "./explainer-sharing.ts";

export function workspaceExplainerLink(service: URL, workspaceId: string, id: string): string {
  const url = new URL("https://app.sigo.sh/");
  url.search = new URLSearchParams({
    service: service.origin,
    workspaces: workspaceId,
    tab: "explainers",
    sharedExplainer: id,
  }).toString();
  return url.href;
}

export function ExplainerShareSheet({
  service,
  workspace,
  publicLink,
  audiences,
  openReview,
}: {
  service: URL;
  workspace: ReturnType<typeof useMobileExplainerShare>;
  publicLink: ReturnType<typeof useMobilePublicLink>;
  audiences: ReturnType<typeof useMobileShareWorkspaces>;
  openReview: () => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const [status, setStatus] = useState<string>();
  const current = workspace.share.isSuccess ? workspace.share.data : undefined;
  const publicState = publicLink.status.isSuccess ? publicLink.status.data : undefined;
  const publicCopy = publicState?.link;
  const workspaceName =
    audiences.data?.find(({ id }) => current?.workspaceId === id)?.name ?? "Workspace";

  const eligible = audiences.isSuccess ? audiences.data.filter(({ role }) => role !== "guest") : [];

  async function copy(url: string) {
    const copied = await setStringAsync(url).catch(() => false);
    setStatus(copied ? "Link copied." : "Could not copy the link.");
  }

  function stopSharing() {
    Alert.alert("Stop sharing?", "People in this Workspace will lose access to this Explainer.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Stop sharing",
        style: "destructive",
        onPress: () => {
          setStatus(undefined);
          workspace.destination.mutate(null);
        },
      },
    ]);
  }

  function turnOffPublicLink() {
    if (!publicCopy) return;
    const { slug, version } = publicCopy;
    Alert.alert("Turn off the public link?", "Anyone with the link will lose access.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Turn off public link",
        style: "destructive",
        onPress: () => {
          setStatus(undefined);
          publicLink.change.mutate({ action: "off", slug, version });
        },
      },
    ]);
  }

  return (
    <>
      <SheetHeader title="Share" />
      <SheetScrollView contentContainerClassName="gap-3 px-4 pb-4">
        <View className="gap-2 rounded-card bg-fill-regular p-3">
          <View className="flex-row items-center justify-between gap-2">
            <View className="flex-1">
              <Text className="text-body font-semibold text-fg">{workspaceName}</Text>
              <Text className="text-caption text-fg-muted">Members can read and comment</Text>
            </View>
            {current ? (
              <Toggle
                on
                accessibilityLabel={`Share with ${workspaceName}`}
                disabled={workspace.destination.isPending}
                onChange={stopSharing}
              />
            ) : workspace.share.isSuccess ? (
              <Button
                variant="secondary"
                onPress={() => setChoosing(!choosing)}
                loading={workspace.destination.isPending}
              >
                Choose
              </Button>
            ) : null}
          </View>
          {current && (
            <Button
              variant="secondary"
              onPress={() =>
                void copy(workspaceExplainerLink(service, current.workspaceId, current.entryId))
              }
            >
              Copy Workspace link
            </Button>
          )}
          {workspace.share.isError && (
            <Text className="text-caption text-danger">Could not check Workspace sharing.</Text>
          )}
          {choosing && !current && (
            <View className="gap-2">
              {audiences.isPending && (
                <Text accessibilityLiveRegion="polite" className="text-caption text-fg-muted">
                  Loading Workspaces…
                </Text>
              )}
              {eligible.map(({ id, name }) => (
                <Button
                  key={id}
                  variant="secondary"
                  disabled={workspace.destination.isPending}
                  onPress={() => {
                    setStatus(undefined);
                    workspace.destination.mutate(id, { onSuccess: () => setChoosing(false) });
                  }}
                >
                  {name}
                </Button>
              ))}
              {audiences.isSuccess && !eligible.length && (
                <Text className="text-caption text-fg-muted">
                  No Workspaces are available for sharing.
                </Text>
              )}
              {audiences.isError && (
                <Button variant="ghost" onPress={() => void audiences.refetch()}>
                  Try loading Workspaces again
                </Button>
              )}
            </View>
          )}
          {workspace.destination.isError && (
            <Text accessibilityRole="alert" className="text-caption text-danger">
              {workspace.destination.error.message}
            </Text>
          )}
        </View>
        <View className="gap-2 rounded-card bg-fill-regular p-3">
          <View className="flex-row items-center justify-between gap-2">
            <View className="flex-1">
              <Text className="text-body font-semibold text-fg">Public link</Text>
              <Text className="text-caption text-fg-muted">
                {publicCopy ? "Anyone with the link can read it" : "For people outside Sigo"}
              </Text>
            </View>
            {publicCopy ? (
              <Toggle
                on
                accessibilityLabel="Public link"
                disabled={publicLink.change.isPending}
                onChange={turnOffPublicLink}
              />
            ) : publicState && !publicState.removedAt ? (
              <Button variant="secondary" onPress={openReview}>
                Review...
              </Button>
            ) : null}
          </View>
          {publicCopy && publicState && (
            <>
              <Button
                variant="secondary"
                onPress={() => void copy(new URL(`/e/${publicCopy.slug}`, publicState.origin).href)}
              >
                Copy public link
              </Button>
              {publicState.latest > publicCopy.version && (
                <>
                  <Button
                    variant="secondary"
                    onPress={openReview}
                  >{`Review v${publicState.latest}...`}</Button>
                  <Text className="text-caption text-fg-muted">{`Shows v${publicCopy.version}. v${publicState.latest} is newer.`}</Text>
                </>
              )}
            </>
          )}
          {publicState?.removedAt != null && (
            <Text className="text-caption text-fg-muted">The public link was removed.</Text>
          )}
          {publicLink.change.isError && (
            <Text accessibilityRole="alert" className="text-caption text-danger">
              {publicLink.change.error.message}
            </Text>
          )}
          {publicLink.status.isError && (
            <Text className="text-caption text-danger">Could not check the public link.</Text>
          )}
        </View>
        {status && (
          <Text accessibilityLiveRegion="polite" className="text-caption text-fg-muted">
            {status}
          </Text>
        )}
      </SheetScrollView>
    </>
  );
}
