import { type Accessor, Clipboard, signal, Text, View } from "nsh";
import {
  type ComputerSnapshot,
  SigoComputer,
  SigoUpdater,
  type UpdaterSnapshot,
} from "sigo-native";

import { Button } from "../ui/index.ts";
import {
  describeComputerService,
  formatStartupFailureHeadline,
  type ServiceCopy,
} from "./computer-format.ts";

export interface ComputerServiceCardProps {
  readonly snapshot: Accessor<ComputerSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly theme?: "dark" | "light" | Accessor<"dark" | "light">;
}

async function performAction(action: ServiceCopy["actionKind"]) {
  switch (action) {
    case "goOffline":
      return SigoComputer.goOffline();
    case "goOnline":
      return SigoComputer.goOnline();
    case "retry":
      return SigoComputer.retry();
    case "updateComputer":
      return SigoComputer.updateComputer();
    case "updateDesktop":
      return SigoUpdater.checkAndDownload();
    case "restartDesktop":
      return SigoUpdater.installAndRestart();
  }
}

function moduleName(module: string): string {
  if (module === "bots") return "Bots";
  if (module === "connectors") return "Connected service";
  return module;
}

export function ComputerServiceCard(props: ComputerServiceCardProps) {
  const actionError = signal("");
  const dispatch = async (action: ServiceCopy["actionKind"]) => {
    actionError.set("");
    try {
      await performAction(action);
    } catch (error) {
      actionError.set(String(error));
    }
  };
  async function copyDetails(value: string) {
    try {
      await Clipboard.writeText(value);
    } catch (error) {
      actionError.set(String(error));
    }
  }
  return (
    <View testID="desktop-computer-service" class="flex-col gap-2">
      <Text class="px-3 text-(--text-body) font-semibold text-fg">This computer</Text>
      <View class="rounded-(--radius-card) bg-surface-group px-3">
        {() => {
          const snap = props.snapshot();
          const updater = props.updaterSnapshot?.();
          const copy = describeComputerService(snap, updater);
          const attention = [
            "startFailed",
            "attention",
            "updateDesktop",
            "updateComputer",
          ].includes(snap.servicePhase);
          const busy =
            snap.actionInFlight ||
            (snap.servicePhase === "updateDesktop" &&
              ["checking", "downloading"].includes(updater?.state ?? ""));
          const error =
            actionError() ||
            snap.actionError ||
            (snap.servicePhase === "updateDesktop" ? updater?.errorMessage : "");
          return (
            <View testID="desktop-computer-status" class="flex-col">
              <View role="status" class="flex-row items-center gap-3 py-2">
                <View class="flex-1 min-w-0 flex-col gap-0.5">
                  <Text
                    testID="desktop-computer-status-label"
                    class={
                      attention
                        ? "text-(--text-body) text-status-attention"
                        : "text-(--text-body) text-fg"
                    }
                  >
                    {snap.actionInFlight && snap.servicePhase === "updateComputer"
                      ? "Updating this computer"
                      : copy.label}
                  </Text>
                  <Text
                    testID="desktop-computer-status-description"
                    class="text-(--text-label) text-fg-muted"
                  >
                    {copy.description}
                  </Text>
                  {error ? <Text class="text-(--text-label) text-danger">{error}</Text> : null}
                </View>
                {copy.actionLabel ? (
                  <Button
                    testID="desktop-computer-service-action"
                    size="sm"
                    variant={attention || copy.actionKind === "goOnline" ? "primary" : "secondary"}
                    label={copy.actionLabel}
                    disabled={busy}
                    onPress={() => void dispatch(copy.actionKind)}
                  />
                ) : null}
              </View>
              {snap.startupFailureCount > 0 ? (
                <View
                  testID="desktop-computer-startup-failure"
                  class="border-t border-line-hair flex-row items-center gap-3 py-2"
                >
                  <View class="flex-1 min-w-0 flex-col gap-0.5">
                    <Text class="text-(--text-body) text-fg">
                      {formatStartupFailureHeadline(snap)}
                    </Text>
                    <Text class="text-(--text-label) text-fg-muted">
                      {snap.startupFailureMessage}
                    </Text>
                    <View class="flex-row flex-wrap gap-2">
                      <Text class="font-mono text-(--text-label) text-fg">
                        {snap.startupFailureCode}
                      </Text>
                      <Text class="text-(--text-label) text-fg-muted">
                        Last failure {new Date(snap.startupFailureAtMs).toLocaleString()}
                      </Text>
                    </View>
                  </View>
                  <Button
                    size="sm"
                    variant="ghost"
                    label="Copy details"
                    onPress={() =>
                      void copyDetails(
                        [
                          formatStartupFailureHeadline(snap),
                          snap.startupFailureMessage,
                          snap.startupFailureCode,
                          new Date(snap.startupFailureAtMs).toISOString(),
                        ].join(" | "),
                      )
                    }
                  />
                </View>
              ) : null}
              {snap.degradedModules.map((module) => {
                const command = module.recoveryAction.startsWith("sigo ");
                return (
                  <View
                    testID="desktop-computer-degraded"
                    class="border-t border-line-hair flex-row items-center gap-3 py-2"
                  >
                    <View class="flex-1 min-w-0 flex-col gap-0.5">
                      <View class="flex-row items-center gap-2">
                        <View class="w-1.5 h-1.5 rounded-full bg-status-attention" />
                        <Text class="text-(--text-body) text-fg">{moduleName(module.module)}</Text>
                      </View>
                      <Text class="text-(--text-label) text-fg-muted">{module.message}</Text>
                      <Text class="font-mono text-(--text-label) text-fg">{module.code}</Text>
                      <Text class="text-(--text-label) text-fg-muted">{module.recoveryAction}</Text>
                    </View>
                    {command ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        label="Copy command"
                        onPress={() => void copyDetails(module.recoveryAction)}
                      />
                    ) : null}
                  </View>
                );
              })}
            </View>
          );
        }}
      </View>
    </View>
  );
}
