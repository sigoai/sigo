import type { IconName } from "../../foundation/iconName.ts";

/** Single option in the header filter. Shared across platforms: dropdown item on iOS, filter chip on Android. */
export interface FilterHeaderOption {
  readonly value: string;
  /** Label for the menu item and chip. */
  readonly label: string;
  /** Short label shown in the iOS dropdown capsule; defaults to `label`. */
  readonly triggerLabel?: string;
  /** Test anchor for the Android chip. */
  readonly testID?: string;
}

/** Icon action on the right side of the header (e.g. settings gear): glass capsule on iOS, top app bar action on Android. */
export interface HeaderAction {
  readonly icon: IconName;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly testID?: string;
}

export interface FilterHeaderProps {
  /** Page title: large title on iOS, top app bar title on Android. */
  readonly title: string;
  /** Filter control; omit to render only the title. */
  readonly filter?: {
    /** Accessibility label and menu title for the filter, e.g. "Filter by computer". */
    readonly label: string;
    /** First option is "All": shown in the iOS capsule when the current value is not in the list. */
    readonly options: readonly FilterHeaderOption[];
    readonly value: string;
    readonly onSelect: (value: string) => void;
    /** Test anchor for the iOS dropdown. */
    readonly testID: string;
  };
  /** Trailing actions; omitted when not provided. */
  readonly actions?: readonly HeaderAction[];
}
