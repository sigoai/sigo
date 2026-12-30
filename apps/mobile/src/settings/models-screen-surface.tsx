import type { ByokProviderId, CliSubscriptionKind } from "@sigo/model-access/contract";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { ProviderMarkIcon } from "../bots/add-provider/index.ts";
import { openLink } from "../platform/open-link.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { ActionMenu, AgentMark, Skeleton, SkeletonList } from "../ui/index.ts";
import { Message, RowChevron } from "./settings-parts.tsx";

/** The one thing that makes a broken provider work again. */
export type ModelsRowFix =
  | { readonly kind: "replace_key" | "sign_in" }
  | { readonly kind: "add_credit"; readonly url: string };

const FIX_LABEL: Readonly<Record<ModelsRowFix["kind"], string>> = {
  replace_key: "Replace key",
  add_credit: "Add credit",
  sign_in: "Sign in",
};

interface ModelsRowBase {
  readonly id: string;
  readonly name: string;
  /** Who uses it, or what happened to it. */
  readonly line: string;
  readonly broken: boolean;
  readonly opens: boolean;
  readonly fix?: ModelsRowFix | undefined;
}

export type ModelsProviderRowView = ModelsRowBase &
  (
    | { readonly kind: "coding_plan"; readonly codingPlan: CliSubscriptionKind }
    | {
        readonly kind: "api_key";
        readonly credentialId: string;
        readonly providerId: ByokProviderId;
      }
  );

export interface ModelsComputerSectionView {
  readonly environmentId: string;
  readonly name: string;
  readonly online: boolean;
  readonly rows: readonly ModelsProviderRowView[];
  /** Stands in the card when there are no rows. */
  readonly bare: string;
}

export type ModelsView =
  | { readonly kind: "list"; readonly computers: readonly ModelsComputerSectionView[] }
  | { readonly kind: "empty" | "loading" | "error" }
  | { readonly kind: "slow"; readonly computerName: string };

export interface ModelsScreenSurfaceProps {
  readonly view: ModelsView;
  readonly onRetry: () => void;
  readonly onAddProvider: (environmentId?: string) => void;
  readonly onSelectRow: (environmentId: string, row: ModelsProviderRowView) => void;
  readonly onFix: (environmentId: string, row: ModelsProviderRowView) => void;
}

/** What Bots think with, by computer (board IOSModels, decision 0236). A page of Settings, which scrolls it. */
export function ModelsScreenSurface({
  view,
  onRetry,
  onAddProvider,
  onSelectRow,
  onFix,
}: ModelsScreenSurfaceProps) {
  switch (view.kind) {
    case "loading":
      return <LoadingCard />;
    case "slow":
      return (
        <>
          <LoadingCard />
          <Message
            title={`Still waiting for ${view.computerName}`}
            text="Models are kept on your computers, so Sigo has to ask it."
            action="Try again"
            onAction={onRetry}
            testID="models-slow"
          />
        </>
      );
    case "error":
      return (
        <Message
          title="The models could not be loaded"
          text="Check your network. Your Bots are not affected."
          action="Try again"
          onAction={onRetry}
          testID="models-load-error"
        />
      );
    case "empty":
      return (
        <Message
          title="Your Bots have nothing to think with yet"
          text="Use a plan you already pay for, or paste a key."
          action="Add provider"
          onAction={() => onAddProvider()}
          testID="models-empty"
        />
      );
    case "list":
      return (
        <View testID="settings-models-list">
          {view.computers.map((computer, index) => (
            <ComputerSection
              key={computer.environmentId}
              computer={computer}
              first={index === 0}
              onSelectRow={onSelectRow}
              onFix={onFix}
            />
          ))}
          <View className="px-[16px] pt-[16px]">
            <AddProvider computers={view.computers} onAddProvider={onAddProvider} />
          </View>
        </View>
      );
  }
}

function useCard(): string {
  return useMobilePlatform() === "android"
    ? "overflow-hidden rounded-[24px] bg-surface-card"
    : "overflow-hidden rounded-[26px] bg-fill-chip";
}

function ComputerSection({
  computer,
  first,
  onSelectRow,
  onFix,
}: Pick<ModelsScreenSurfaceProps, "onSelectRow" | "onFix"> & {
  readonly computer: ModelsComputerSectionView;
  readonly first: boolean;
}) {
  const card = useCard();
  const android = useMobilePlatform() === "android";
  return (
    <View className="px-[16px]" testID={`models-computer-${computer.environmentId}`}>
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        className={`px-[18px] pb-[8px] text-body text-fg-muted ${first ? "pt-[8px]" : "pt-[22px]"} ${android ? "font-medium" : "font-semibold"}`}
      >
        {computer.name}
      </Text>
      <View className={card}>
        {computer.rows.map((row, index) => (
          <ProviderRow
            key={row.id}
            row={row}
            divided={index > 0}
            onPress={() => onSelectRow(computer.environmentId, row)}
            onFix={() => {
              if (row.fix?.kind === "add_credit") void openLink(row.fix.url);
              else onFix(computer.environmentId, row);
            }}
          />
        ))}
        {computer.rows.length === 0 && (
          <Text className="px-[18px] py-[22px] text-title text-fg-muted">{computer.bare}</Text>
        )}
      </View>
    </View>
  );
}

const PLAN_AGENT: Readonly<Record<CliSubscriptionKind, string>> = {
  "claude-code": "claude",
  codex: "codex",
  antigravity: "antigravity",
};

function ProviderRow({
  row,
  divided,
  onPress,
  onFix,
}: {
  readonly row: ModelsProviderRowView;
  readonly divided: boolean;
  readonly onPress: () => void;
  readonly onFix: () => void;
}) {
  const opens = row.opens && row.fix === undefined;
  return (
    <View className="flex-row gap-[14px] pl-[18px]" testID={`models-row-${row.id}`}>
      <View className="pt-[21px]">
        {row.kind === "coding_plan" ? (
          <AgentMark agent={PLAN_AGENT[row.codingPlan]} size={24} />
        ) : (
          <ProviderMarkIcon markId={row.providerId} size={24} />
        )}
      </View>
      <View
        className="min-w-0 flex-1 border-line-overlay-divider py-[11px] pr-[18px]"
        style={divided && styles.divided}
      >
        <Pressable
          accessibilityRole={row.opens ? "button" : undefined}
          accessibilityLabel={`${row.name}, ${row.line}`}
          disabled={!row.opens}
          onPress={onPress}
          testID={`models-row-trigger-${row.id}`}
          className="min-h-[44px] flex-row items-center gap-[12px] active:opacity-60"
        >
          <View className="min-w-0 flex-1 gap-px">
            <Text className={`text-title text-fg ${row.broken ? "font-semibold" : ""}`}>
              {row.name}
            </Text>
            <Text className={`text-body ${row.broken ? "text-danger" : "text-fg-muted"}`}>
              {row.line}
            </Text>
          </View>
          {opens && <RowChevron />}
        </Pressable>
        {row.fix && (
          <Pressable
            accessibilityRole={row.fix.kind === "add_credit" ? "link" : "button"}
            accessibilityLabel={`${FIX_LABEL[row.fix.kind]}, ${row.name}`}
            onPress={onFix}
            testID={`models-row-fix-${row.id}`}
            className="mb-[4px] mt-[10px] h-[44px] justify-center self-start rounded-full bg-fill-strong px-[20px] active:opacity-70"
          >
            <Text className="text-body font-semibold text-fg">{FIX_LABEL[row.fix.kind]}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

/** One button for the page. A key is kept on one computer, so with several online it asks which. */
function AddProvider({
  computers,
  onAddProvider,
}: {
  readonly computers: readonly ModelsComputerSectionView[];
  readonly onAddProvider: (environmentId?: string) => void;
}) {
  // The menu of iOS is as wide as what it hangs from, so the button takes the width of the page itself.
  const [width, setWidth] = useState<number>();
  const online = computers.filter((computer) => computer.online);
  const face = (
    <View
      className="min-h-[50px] items-center justify-center rounded-full bg-fill-strong px-[20px]"
      style={{ width }}
    >
      <Text className="text-title font-semibold text-fg">Add provider</Text>
    </View>
  );
  return (
    <View onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}>
      {online.length < 2 ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => onAddProvider(online[0]?.environmentId)}
          testID="models-add-provider"
          className="active:opacity-70"
        >
          {face}
        </Pressable>
      ) : (
        <ActionMenu
          title="Add provider"
          actions={online.map(({ environmentId, name }) => ({ key: environmentId, label: name }))}
          onAction={onAddProvider}
          accessibilityLabel="Add provider"
          testID="models-add-provider"
        >
          {face}
        </ActionMenu>
      )}
    </View>
  );
}

const LOADING_ROWS = ["w-[96px]", "w-[132px]", "w-[84px]"] as const;

function LoadingCard() {
  const card = useCard();
  return (
    <View className={`mx-[16px] mt-[4px] ${card}`}>
      <SkeletonList
        count={LOADING_ROWS.length}
        accessibilityLabel="Loading models"
        testID="models-loading"
        renderItem={({ index }) => (
          <View className="h-[66px] flex-row items-center gap-[14px] px-[18px]">
            <Skeleton className="size-[24px] rounded-full" />
            <View className="gap-[9px]">
              <Skeleton className={`h-[12px] rounded-full ${LOADING_ROWS[index]}`} />
              <Skeleton className="h-[10px] w-[150px] rounded-full" />
            </View>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({ divided: { borderTopWidth: StyleSheet.hairlineWidth } });
