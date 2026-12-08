// Three button heights (px) matching iOS `controlSize` small / regular / large (ADR-0203 decision 5,
// from CONTROL_HEIGHTS.mobile in design-tokens) - shared by `Button` / `HoldButton` / `CardButton`. Shape is always capsule.
import type { ButtonSize } from "@sigo/design-tokens";

import { controlHeights } from "../../platform/theme/shape.generated.ts";

// `satisfies`: fails tsc if any generated size is missing (vocabulary = design-tokens ButtonSize, ADR-0331 section 5).
export const BUTTON_SIZE_HEIGHT = controlHeights satisfies Record<ButtonSize, number>;
export type { ButtonSize };
