import type { TerminalReference } from "@sigo/terminals/contract";
import { View } from "react-native";

import { relayConnectionFor } from "../environment/relay.ts";
import type { ComputerInbox } from "../inbox/account-inbox-feed.ts";
import { useNow } from "../inbox/use-now.ts";
import { PageHeaderDeclaration } from "../page-header/page-header-slot.tsx";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import type { TerminalPlace } from "../terminal-link.ts";
import { Callout, EmptyState, SkeletonList } from "../ui/index.ts";
import { spaceDetailPageHeader, SpaceRowList } from "./space-detail.tsx";
import { outsideRows } from "./space-rows.ts";
import { OUTSIDE_NAME, type OpenedOutsideTarget } from "./space-target.ts";
import { SpacesScrollContext, SpacesScrollView } from "./spaces-scroll.tsx";
import { useComputerLayouts } from "./use-computer-layouts.ts";
import { useComputerAccess, useComputerConnectionNotice } from "./use-computer.ts";

/** Agents and terminals of a computer that no Space shows (board IOSSpaceDetail, state=outside). */
export function OutsideScreen({
  service,
  target,
  inboxes,
  active,
  networkEpoch,
  onOpenTerminal,
}: {
  readonly service: URL;
  readonly target: OpenedOutsideTarget;
  readonly inboxes: readonly ComputerInbox[];
  readonly active: boolean;
  readonly networkEpoch: number;
  readonly onOpenTerminal: (
    reference: TerminalReference,
    title: string,
    place?: TerminalPlace,
  ) => void;
}) {
  const connection = relayConnectionFor(service, target.environmentId);
  const now = useNow();
  const { scrolled, scrollProps } = usePageScrolled();
  const { state, projection, banner, offlineSnapshotAt, retry } = useComputerAccess(
    connection,
    active,
    networkEpoch,
  );
  const { interrupted, connectionBanner, retryNotice } = useComputerConnectionNotice(
    banner,
    projection,
    retry,
    active,
  );
  const directory = state.kind === "ready" ? state.directory : undefined;
  const layouts = useComputerLayouts(
    connection,
    directory?.cores ?? [],
    active && directory !== undefined && !interrupted,
  );
  const off = offlineSnapshotAt !== undefined;
  const rows = directory
    ? outsideRows({
        directory,
        layouts: layouts.views,
        failedCoreIds: layouts.failedCoreIds,
        entries: inboxes.flatMap(({ inbox }) => inbox?.entries ?? []),
        off,
        now,
      })
    : [];
  const loading = state.kind === "loading" || (layouts.loading && rows.length === 0);
  const unreachable = !directory && state.kind !== "loading";

  return (
    <View className="flex-1">
      <PageHeaderDeclaration
        header={spaceDetailPageHeader({
          title: OUTSIDE_NAME,
          subtitle: target.computerName,
          scrolled,
        })}
      />
      <SpacesScrollContext value={scrollProps}>
        <SpacesScrollView
          className="bg-surface-grouped"
          contentContainerClassName="gap-3 pb-8"
          testID="outside-detail"
        >
          {(connectionBanner || unreachable) && (
            <View className="px-4 pt-3">
              <Callout
                tone="neutral"
                alert
                {...((unreachable || retryNotice) && {
                  action: { label: "Try again", onPress: retry },
                })}
                testID="outside-connection"
              >
                {unreachable
                  ? `Could not open ${target.computerName}. Go back to Spaces to see why.`
                  : [connectionBanner?.title, connectionBanner?.detail].filter(Boolean).join(". ")}
              </Callout>
            </View>
          )}
          {loading ? (
            <View className="px-4 pt-3">
              <SkeletonList
                count={2}
                accessibilityLabel={`Loading ${OUTSIDE_NAME}`}
                itemClassName="h-[66px] w-full rounded-grouped"
                className="gap-2.5"
              />
            </View>
          ) : rows.length > 0 ? (
            <SpaceRowList rows={rows} off={off} onOpenTerminal={onOpenTerminal} />
          ) : (
            directory && (
              <View className="px-4">
                <EmptyState
                  icon="terminal-outline"
                  title="Nothing here any more"
                  text="Every terminal on this computer is in a Space, or it ended."
                />
              </View>
            )
          )}
        </SpacesScrollView>
      </SpacesScrollContext>
    </View>
  );
}
