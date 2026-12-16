import type { PublicReviewFinding } from "@sigo/explainers/contract";
import { setStringAsync } from "expo-clipboard";
import { useState } from "react";
import { Text, TextInput, View } from "react-native";

import { Button } from "../ui/index.ts";

const labels: Record<PublicReviewFinding["kind"], string> = {
  "api-key": "API key",
  "private-key": "Private key",
  "access-token": "Access token",
  email: "Email address",
  "internal-host": "Internal host name",
  "local-path": "Local path",
  "person-name": "Personal name",
  "hidden-text": "Hidden text",
};

const locations: Record<PublicReviewFinding["location"], string> = {
  page: "In the page",
  title: "In the title",
  byline: "In the byline",
  source: "In the authored source",
};

export function MobileReviewFindings({
  id,
  version,
  findings,
  html,
  show,
}: {
  id: string;
  version: number;
  findings: PublicReviewFinding[];
  html: string;
  show: (id: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const [copyStatus, setCopyStatus] = useState<string>();
  const firstBlocker = findings.find(({ blocking }) => blocking);
  function openDraft(finding: PublicReviewFinding) {
    const selected = finding.blocking ? findings.filter(({ blocking }) => blocking) : [finding];
    const subject = finding.blocking ? "credentials" : "the flagged information";
    const value = finding.blocking ? "credential values" : "flagged value";
    setCopyStatus(undefined);
    setDraft(
      [
        `Remove ${subject} from Explainer ${id}, version ${version}, and publish a new private version for review.`,
        `Inspect the original source locally. Do not repeat the ${value}.`,
        ...selected.map(
          (item) => `- Finding ${item.id}: ${labels[item.kind]} (${locations[item.location]})`,
        ),
      ].join("\n"),
    );
  }

  if (!findings.length)
    return (
      <Text className="rounded-card bg-fill-regular p-3 text-body text-fg">
        No secrets found by automatic check
      </Text>
    );
  return (
    <View className="gap-2">
      {findings.map((item) => (
        <View key={item.id} className="gap-2 rounded-card bg-fill-regular p-3">
          <Text className="text-body font-semibold text-fg">{`${item.id}. ${labels[item.kind]}`}</Text>
          <Text className="text-caption text-fg-muted">{`${locations[item.location]}. ${item.blocking ? "Remove it to continue." : "Keep it if readers may know it."}`}</Text>
          {!item.blocking && item.display && (
            <Text className="text-caption text-fg-muted">{item.display}</Text>
          )}
          <View className="flex-row flex-wrap gap-3">
            {(!item.blocking || item === firstBlocker) && (
              <Button
                variant={item.blocking ? "accent" : "secondary"}
                onPress={() => openDraft(item)}
              >
                Ask agent to remove
              </Button>
            )}
            {html.includes(`<mark data-sigo-finding="${item.id}"`) && (
              <Button
                variant="secondary"
                accessibilityLabel={`Show on page, finding ${item.id}`}
                onPress={() => show(item.id)}
              >
                Show on page
              </Button>
            )}
          </View>
        </View>
      ))}
      {draft !== undefined && (
        <View className="gap-2 rounded-card bg-fill-regular p-3">
          <TextInput
            accessibilityLabel="Draft for your agent"
            value={draft}
            onChangeText={setDraft}
            multiline
            className="min-h-24 rounded-card bg-surface-card p-2 text-body text-fg"
          />
          <View className="flex-row flex-wrap gap-3">
            <Button
              variant="secondary"
              onPress={() => {
                void setStringAsync(draft)
                  .then((ok) => setCopyStatus(ok ? "Prompt copied." : "Could not copy the prompt."))
                  .catch(() => setCopyStatus("Could not copy the prompt."));
              }}
            >
              Copy prompt
            </Button>
            <Button
              variant="ghost"
              onPress={() => {
                setDraft(undefined);
                setCopyStatus(undefined);
              }}
            >
              Close draft
            </Button>
          </View>
          {copyStatus && (
            <Text accessibilityLiveRegion="polite" className="text-caption text-fg-muted">
              {copyStatus}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}
