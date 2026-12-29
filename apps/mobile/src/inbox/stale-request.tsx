import type { StaleRequest } from "@sigo/terminals/contract";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, GlassIconButton, Icon, statusColor } from "../ui/index.ts";
import { folderName } from "./inbox-view.ts";
import { agentNow, ago, describeInput, handlerName, staleCopy } from "./quick-reply-view.ts";

/**
 * Stale request screen (IOSStateStale): disables replies once the request is answered, superseded, or the terminal has ended.
 * Displays "Replied · <device> · <time>" when a Sigo takeover record matches, or "Handled elsewhere" otherwise, with current agent state at the bottom.
 */
export function StaleRequestPanel({
  stale,
  message,
  askedAt,
  computerName,
  cwd,
  now,
  onOpenTerminal,
  onBack,
}: {
  stale: StaleRequest;
  /** Prompt content (question text) from the original notification. */
  message: string | null;
  askedAt: number;
  computerName: string;
  cwd: string | null;
  now: number;
  onOpenTerminal: () => void;
  onBack: () => void;
}) {
  const colors = useThemeColors();
  const { handler } = stale;
  const where = handler ? handlerName(handler.holder, computerName) : null;
  const copy = staleCopy(stale, where);
  const agent = agentNow(stale.agent);
  return (
    <View style={[styles.root, { backgroundColor: colors.surfaceCanvas }]} testID="stale-request">
      <View style={styles.bar}>
        <GlassIconButton
          name="chevron-back"
          accessibilityLabel="Back to Terminals"
          onPress={onBack}
        />
      </View>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.hero}>
          <View style={[styles.badge, { backgroundColor: colors.statusDoneDim }]}>
            <Icon accessible={false} name="checkmark-circle" size={34} color={colors.statusDone} />
          </View>
          <Text accessibilityRole="header" className="text-center text-headline font-bold text-fg">
            {copy.title}
          </Text>
          <Text className="text-center text-body text-fg-muted">{copy.body}</Text>
        </View>
        <View style={[styles.card, { backgroundColor: colors.surfaceCard }]}>
          <View style={styles.section}>
            <Text className="text-label text-fg-subtle">{`Request · ${ago(askedAt, now)}`}</Text>
            <Text className="text-body text-fg">{message?.trim() || "Needs you"}</Text>
          </View>
          <View style={[styles.section, styles.rule, { borderTopColor: colors.line }]}>
            <Text className="text-label text-fg-subtle" testID="stale-handler">
              {handler ? `Replied · ${where} · ${ago(handler.at, now)}` : "Handled elsewhere"}
            </Text>
            {handler && (
              <Text className="font-mono text-body text-fg">{describeInput(handler.input)}</Text>
            )}
          </View>
          <View
            style={[styles.section, styles.agent, styles.rule, { borderTopColor: colors.line }]}
          >
            <View
              style={[
                styles.dot,
                agent.group
                  ? { backgroundColor: colors[statusColor(agent.group)] }
                  : { borderWidth: 1.5, borderColor: colors.fgSubtle },
              ]}
            />
            <Text style={styles.grow} className="text-body text-fg">
              {agent.text}
            </Text>
            <Text style={styles.where} className="text-label text-fg-subtle" numberOfLines={1}>
              {[folderName(cwd), computerName].filter(Boolean).join(" · ")}
            </Text>
          </View>
        </View>
      </ScrollView>
      <View style={styles.actions}>
        {copy.canOpen && (
          <Button full onPress={onOpenTerminal} testID="stale-open-terminal">
            Open terminal to see latest frame
          </Button>
        )}
        <Button full variant="secondary" onPress={onBack} testID="stale-back">
          Back to Terminals
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  bar: { height: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: 16 },
  scroll: { paddingBottom: 24 },
  hero: { alignItems: "center", gap: 14, paddingTop: 40, paddingHorizontal: 28, paddingBottom: 28 },
  badge: {
    width: 64,
    height: 64,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  card: { marginHorizontal: 16, borderRadius: 22, overflow: "hidden" },
  section: { paddingHorizontal: 16, paddingVertical: 14, gap: 4 },
  rule: { borderTopWidth: StyleSheet.hairlineWidth },
  agent: { flexDirection: "row", alignItems: "center", gap: 8 },
  grow: { flexGrow: 1, flexShrink: 0 },
  where: { flexShrink: 1, textAlign: "right" },
  dot: { width: 8, height: 8, borderRadius: 999 },
  actions: { gap: 8, paddingHorizontal: 16, paddingBottom: 34 },
});
