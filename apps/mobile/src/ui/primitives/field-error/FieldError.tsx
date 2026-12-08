// Field error -- single red line below an input or next to a submit button: shared by field validation reasons and submit failure summaries.
// Tinted banner notices belong in feedback components; retryable load failures belong in state components.
import type { ReactNode } from "react";
import { Text } from "react-native";

/**
 * Font size follows the form's density:
 * - `sm` (caption) -- compact forms;
 * - `md` (label, default) -- sheet / funding forms;
 * - `lg` (body) -- full-screen wallet / account forms.
 */
type FieldErrorSize = "sm" | "md" | "lg";

const SIZE_TEXT: Record<FieldErrorSize, string> = {
  sm: "text-caption",
  md: "text-label",
  lg: "text-body",
};

interface FieldErrorProps {
  /** Message text. */
  readonly children: ReactNode;
  readonly size?: FieldErrorSize;
  /** Center-aligned (when placed above or below a full-width submit button); left-aligned next to fields by default. */
  readonly centered?: boolean;
  readonly testID?: string;
  /** Accepts layout classes only (margins / width); does not override color, font size, or padding. */
  readonly className?: string;
}

export function FieldError({
  children,
  size = "md",
  centered = false,
  testID,
  className,
}: FieldErrorProps) {
  // Announce error text immediately on appearance (iOS uses alert role, Android uses live region); polite avoids interrupting active input.
  return (
    <Text
      testID={testID}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      className={`font-normal text-danger ${SIZE_TEXT[size]} ${centered ? "text-center" : ""} ${className ?? ""}`}
    >
      {children}
    </Text>
  );
}
