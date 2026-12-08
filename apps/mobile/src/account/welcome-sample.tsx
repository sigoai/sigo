// Two sample summary cards for the IOSStateEmpty welcome screen: previews post-login entries without reading account data or handling taps.
// The design board marks them aria-hidden decorative elements; hidden from screen readers here with an "Example" caption above
// so users recognize it as a preview rather than real pending items.

import { Fragment } from "react";
import { Text, View } from "react-native";

import { Card, Divider, StatusDot, type Status } from "../ui/index.ts";

interface WelcomeSample {
  readonly status: Status;
  readonly title: string;
  readonly request: string;
  readonly computer: string;
}

/** Copy and order match the IOSStateEmpty design board. */
const WELCOME_SAMPLES: readonly WelcomeSample[] = [
  {
    status: "attention",
    title: "claude · sigo",
    request: "Move to done?",
    computer: "MacBook Pro",
  },
  {
    status: "active",
    title: "codex · edgex-web",
    request: "running tests · 3 min",
    computer: "vps-tokyo",
  },
];

export function WelcomeSamplePreview() {
  return (
    <View className="gap-2">
      <Text className="px-1 text-label text-fg-subtle">
        Example · Your agents will appear here after signing in
      </Text>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Card pad="none" radius="grouped" testID="welcome-samples">
          {WELCOME_SAMPLES.map((sample, index) => (
            <Fragment key={sample.title}>
              {index > 0 && <Divider className="ml-9" />}
              <View className="flex-row items-center gap-3 px-4 py-2.5">
                <StatusDot status={sample.status} />
                <View className="flex-1">
                  <Text className="text-body font-semibold text-fg">{sample.title}</Text>
                  <Text className="text-label text-fg-muted">{sample.request}</Text>
                </View>
                <Text className="text-label text-fg-subtle">{sample.computer}</Text>
              </View>
            </Fragment>
          ))}
        </Card>
      </View>
    </View>
  );
}
