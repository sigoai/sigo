import { RNHostView, Button as SwiftButton, Menu as SwiftMenu } from "@expo/ui/swift-ui";
import {
  accessibilityIdentifier,
  accessibilityLabel as swiftAccessibilityLabel,
  menuOrder,
} from "@expo/ui/swift-ui/modifiers";
// Action pull-down menu (iOS): native SwiftUI `Menu` + `Button(systemImage:)`.
// Android and tests fall back to the ChoiceSheet implementation in `ActionMenu.tsx`.
import type { ComponentProps, ReactElement } from "react";

import { SwiftUIHost } from "../../infra/swift-ui-host/SwiftUIHost.tsx";
import type { ActionMenuAction } from "./ActionMenu.tsx";

export interface IosActionMenuProps<K extends string> {
  readonly title: string;
  readonly actions: ReadonlyArray<ActionMenuAction<K>>;
  readonly onAction: (key: K) => void;
  readonly testID: string;
  readonly accessibilityLabel?: string;
  readonly children: ReactElement;
}

export function ActionMenu<K extends string>({
  actions,
  onAction,
  testID,
  accessibilityLabel,
  children,
}: IosActionMenuProps<K>) {
  return (
    <SwiftUIHost matchContents>
      <SwiftMenu
        label={<RNHostView matchContents>{children}</RNHostView>}
        modifiers={[
          accessibilityIdentifier(testID),
          // Listed order from top to bottom, also when the menu opens upwards.
          menuOrder("fixed"),
          ...(accessibilityLabel === undefined
            ? []
            : [swiftAccessibilityLabel(accessibilityLabel)]),
        ]}
      >
        {actions.map((action) => (
          <SwiftButton
            key={action.key}
            {...({
              label: action.label,
              onPress: () => onAction(action.key),
              ...(action.systemImage === undefined
                ? {}
                : {
                    systemImage: action.systemImage as unknown as ComponentProps<
                      typeof SwiftButton
                    >["systemImage"],
                  }),
              ...(action.tone === "destructive" ? { role: "destructive" as const } : {}),
            } as ComponentProps<typeof SwiftButton>)}
          />
        ))}
      </SwiftMenu>
    </SwiftUIHost>
  );
}
