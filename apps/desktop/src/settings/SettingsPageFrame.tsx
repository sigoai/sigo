import { type JSX, View } from "nsh";

import { IconButton, Scroll, SettingsPageTitle } from "../ui/index.ts";

/** The window controls sit in this height, so the sidebar leaves the same room. */
export const SETTINGS_WINDOW_HEADER_HEIGHT = 52;

export interface SettingsPageFrameProps {
  readonly title: string;
  /** Where the arrow goes, on a page inside another one. */
  readonly backLabel?: string | undefined;
  readonly onBack?: (() => void) | undefined;
  /** The page's own action, at the end of the header. */
  readonly action?: JSX.Element;
  readonly children?: JSX.Element;
}

/** Right side of the Settings window: the header stays while the page scrolls. */
export function SettingsPageFrame(props: SettingsPageFrameProps) {
  return (
    <View class="flex-1 min-w-0 flex-col">
      <View
        testID="desk-settings-header"
        class="shrink-0 flex-row items-center gap-1.5 pl-9 pr-10"
        style={{ height: SETTINGS_WINDOW_HEADER_HEIGHT }}
        desktop={{ windowDrag: true }}
      >
        {() =>
          props.onBack ? (
            <View class="-ml-2" desktop={{ windowDrag: false }}>
              <IconButton
                testID="desk-settings-back"
                icon="chevron-left"
                size="sm"
                accessibilityLabel={props.backLabel ?? "Back"}
                onPress={() => props.onBack?.()}
              />
            </View>
          ) : null
        }
        <SettingsPageTitle testID="desk-settings-section-title" title={props.title} />
        <View class="flex-1" />
        <View desktop={{ windowDrag: false }}>{() => props.action}</View>
      </View>
      <Scroll testID="desk-settings-dialog-scroll" class="flex-1">
        <View class="w-full shrink-0 flex-col pl-9 pr-10 pt-2.5 pb-8">{props.children}</View>
      </Scroll>
    </View>
  );
}
