import {
  type Accessor,
  computed,
  effect,
  keymap,
  nativeComponent,
  signal,
  untracked,
  View,
  type ViewRef,
} from "nsh";
import { SigoWebSurface, type WebSurfaceSnapshot } from "sigo-native";

import { DialogBody } from "../ui/index.ts";
import { stageKind } from "./web-stage.ts";
import { WebHostProgress } from "./WebHostStatus.tsx";

const NativeWebDialog = nativeComponent("sigo.webview.dialog", { props: [] });

export interface WebDialogViewProps {
  readonly webSurface: Accessor<WebSurfaceSnapshot>;
  readonly onClose?: () => void;
  readonly onRetry?: () => void;
}

/**
 * A Web dialog (New Bot) over the whole window, which is out of focus behind it (decision 0197).
 *
 * The page draws the dialog and closes it. A card is in its place until there is a page.
 */
export function WebDialogView(props: WebDialogViewProps) {
  const open = computed(() => props.webSurface().dialog);
  const waiting = computed(() => open() && props.webSurface().host.kind !== "ready");

  const close = () => {
    if (props.onClose) return props.onClose();
    void SigoWebSurface.closeTab(props.webSurface().activeTabId).catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };
  const retry = () => (props.onRetry ? props.onRetry() : SigoWebSurface.retryLoad());

  // The terminals stayed where they were, so nothing else gives them the keyboard back.
  let wasOpen = open();
  effect(() => {
    const isOpen = open();
    if (wasOpen && !isOpen && stageKind(untracked(props.webSurface)) === "workbench") {
      void SigoWebSurface.focusPane("").catch(() => {
        // Non-fatal in standalone fixtures.
      });
    }
    wasOpen = isOpen;
  });

  // The card takes the keyboard, so nothing is typed into the terminal behind it.
  const card = signal<ViewRef | null>(null);
  effect(() => {
    if (!waiting()) return;
    card()?.focus();
    return keymap.bind("escape", close, { when: "always", repeat: false, overFocused: true });
  });

  return (
    <>
      {() =>
        waiting() ? (
          <View testID="web-dialog-waiting" class="absolute inset-0 items-center justify-center">
            <View
              role="dialog"
              focusable
              ref={(view) => card.set(view)}
              accessibilityLabel={props.webSurface().activeTitle}
              class="w-[480px] p-6 rounded-(--radius-panel) corner-squircle border-[0.5px] border-line bg-surface-popover shadow-xl"
            >
              <DialogBody
                title={props.webSurface().activeTitle}
                close={{ testID: "web-dialog-close", onPress: close }}
              >
                <View class="h-[220px]">
                  <WebHostProgress
                    phase={() => props.webSurface().host}
                    title={() => props.webSurface().activeTitle}
                    onRetry={retry}
                  />
                </View>
              </DialogBody>
            </View>
          </View>
        ) : null
      }
      {() =>
        open() && !waiting() ? (
          <View testID="web-dialog" class="absolute inset-0">
            <NativeWebDialog class="flex-1" />
          </View>
        ) : null
      }
    </>
  );
}
