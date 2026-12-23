import { expect, test } from "vitest";

import {
  FIRST_PARTY_CONNECTOR_MANIFESTS,
  getConnectorManifest,
  recommendedConnectorsForPreset,
} from "./contract.ts";

test("defines GitHub, Linear, Sentry, and Slack with fixed EffectClass on every tool", () => {
  const ids = FIRST_PARTY_CONNECTOR_MANIFESTS.map((m) => m.id);
  expect(ids).toEqual(["github", "linear", "sentry", "slack"]);

  const github = getConnectorManifest("github");
  expect(github?.tools.find((t) => t.name === "github_list_issues")?.effect).toBe("read");
  expect(github?.tools.find((t) => t.name === "github_update_own_draft")?.effect).toBe("own_write");
  expect(github?.tools.find((t) => t.name === "github_comment_issue")?.effect).toBe(
    "external_send",
  );
  expect(github?.tools.find((t) => t.name === "github_create_pr")?.effect).toBe("external_send");
  expect(github?.tools.find((t) => t.name === "github_merge_pr")?.effect).toBe("external_send");

  const linear = getConnectorManifest("linear");
  expect(linear?.tools.find((t) => t.name === "linear_list_issues")?.effect).toBe("read");
  expect(linear?.tools.find((t) => t.name === "linear_update_issue_state")?.effect).toBe(
    "own_write",
  );
  expect(linear?.tools.find((t) => t.name === "linear_comment_issue")?.effect).toBe(
    "external_send",
  );

  const sentry = getConnectorManifest("sentry");
  expect(sentry?.tools.find((t) => t.name === "sentry_list_issues")?.effect).toBe("read");
  expect(sentry?.tools.find((t) => t.name === "sentry_update_issue_status")?.effect).toBe(
    "own_write",
  );
  expect(sentry?.tools.find((t) => t.name === "sentry_comment_issue")?.effect).toBe(
    "external_send",
  );

  const slack = getConnectorManifest("slack");
  expect(slack?.tools.find((t) => t.name === "slack_list_channels")?.effect).toBe("read");
  expect(slack?.tools.find((t) => t.name === "slack_post_message")?.effect).toBe("external_send");

  expect(recommendedConnectorsForPreset("issue-to-pr")).toEqual(["github", "linear"]);
  expect(recommendedConnectorsForPreset("sentry-hotfix")).toEqual(["sentry", "github"]);
  expect(recommendedConnectorsForPreset("pr-acceptance")).toEqual(["github"]);
});
