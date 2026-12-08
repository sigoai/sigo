import type { ReactNode } from "react";
import { Text } from "react-native";

interface SectionTitleProps {
  readonly children: ReactNode;
}

/** Section title: sentence case (no all-caps transform), 600 weight, top 22 / bottom 8 / horizontal 4. */
export function SectionTitle({ children }: SectionTitleProps) {
  return (
    <Text className="mx-1 mb-2 mt-[22px] text-body font-semibold text-fg-subtle">{children}</Text>
  );
}
