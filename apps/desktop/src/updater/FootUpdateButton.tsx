import { type Accessor, computed, View } from "nsh";
import type { UpdaterSnapshot } from "sigo-native";

import { CapsuleButton, IconButton, ProgressRing, Tooltip } from "../ui/index.ts";
import { footUpdate, type UpdateAction } from "./update-words.ts";

export interface FootUpdateButtonProps {
  readonly updater: Accessor<UpdaterSnapshot | undefined>;
  readonly onRun: (action: UpdateAction) => void;
  /** Settings has the same progress in words. */
  readonly onShowProgress: () => void;
}

/**
 * The next version of Sigo at the foot of the sidebar (`DeskShell.dc.html`, decision 0256): a ring
 * while it downloads, an arrow when the person has to start that, and `Update` until it is
 * installed. Nothing otherwise.
 */
export function FootUpdateButton(props: FootUpdateButtonProps) {
  const update = computed(() => {
    const snapshot = props.updater();
    return snapshot ? footUpdate(snapshot) : null;
  });
  // The percent changes a hundred times during a download. Only the ring and the words follow it.
  const kind = computed(() => update()?.kind);
  const label = () => update()?.label ?? "";
  const percent = () => {
    const shown = update();
    return shown?.kind === "progress" ? shown.percent : 0;
  };
  const readyTip = () => {
    const shown = update();
    return shown?.kind === "ready" ? `${shown.label}. ${shown.detail}` : "";
  };
  const takeOffer = () => {
    const shown = update();
    if (shown?.kind === "offer") props.onRun(shown.run);
  };

  return (
    <>
      {() => {
        switch (kind()) {
          case "progress":
            return (
              <IconButton
                testID="sidebar-update-progress"
                mark={() => <ProgressRing percent={percent()} />}
                accessibilityLabel={label()}
                tooltip={<Tooltip>{label()}</Tooltip>}
                onPress={props.onShowProgress}
              />
            );
          case "offer":
            return (
              <IconButton
                testID="sidebar-update-offer"
                icon="download"
                iconSize="md"
                tone="subtle"
                accessibilityLabel={label()}
                tooltip={<Tooltip>{label()}</Tooltip>}
                onPress={takeOffer}
              />
            );
          case "ready":
            return (
              <View class="shrink-0 mr-1">
                <CapsuleButton
                  testID="sidebar-update-ready"
                  tone="primary"
                  label="Update"
                  accessibilityLabel={label()}
                  tooltip={<Tooltip>{readyTip()}</Tooltip>}
                  onPress={() => props.onRun("restart")}
                />
              </View>
            );
          case undefined:
            return null;
        }
      }}
    </>
  );
}
