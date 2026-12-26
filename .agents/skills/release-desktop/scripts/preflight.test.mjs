import assert from "node:assert/strict";

import { test } from "vitest";

import { candidate, preflight } from "./preflight.mjs";

const commit = "a".repeat(40);
const ci = { id: 1, status: "completed", conclusion: "failure", html_url: "ci" };
const macos = { id: 5, status: "completed", conclusion: "success", html_url: "macos" };
const preview = { id: 2, status: "completed", conclusion: "success", html_url: "preview" };
const shipped = { id: 3, status: "completed", conclusion: "success", html_url: "shipped" };
const failed = { id: 4, status: "completed", conclusion: "failure", html_url: "failed" };
const failedJob = { name: "package-macos-arm64", conclusion: "failure" };

function mockApi({
  tags = ["0.1.27"],
  ciRuns = [ci],
  macosRuns = [macos],
  previews = [preview],
  releases = [
    {
      tag_name: "desktop-v0.1.27",
      html_url: "release",
      assets: [
        { name: "Sigo-0.1.27-macos-aarch64.dmg", state: "uploaded" },
        { name: "SHA256SUMS", state: "uploaded" },
      ],
    },
  ],
  taggedRuns = [shipped],
  previewExpired = false,
  releasePin = "pin",
  failure = failedJob,
} = {}) {
  return (endpoint) => {
    if (endpoint.startsWith("releases?")) return [releases];
    if (endpoint.startsWith("git/matching-refs/")) {
      return tags.map((version) => ({ ref: `refs/tags/desktop-v${version}` }));
    }
    if (endpoint.startsWith("commits/refs/tags/")) return { sha: commit };
    if (endpoint === "git/ref/heads/main") return { object: { sha: commit } };
    if (endpoint.startsWith("actions/workflows/")) {
      assert.ok(endpoint.includes(`head_sha=${commit}`));
      if (endpoint.includes("ci.yml")) return [{ workflow_runs: ciRuns }];
      if (endpoint.includes("macos.yml")) return [{ workflow_runs: macosRuns }];
      if (endpoint.includes("workflow_dispatch")) return [{ workflow_runs: previews }];
      return [{ workflow_runs: taggedRuns }];
    }
    if (endpoint.startsWith("actions/runs/1/jobs")) {
      return [{ jobs: [{ name: "ci-ok", conclusion: "success", html_url: "gate" }] }];
    }
    if (endpoint.startsWith("actions/runs/2/artifacts")) {
      return [
        { artifacts: [{ name: "desktop-nsh-preview-macos-aarch64", expired: previewExpired }] },
      ];
    }
    if (endpoint.startsWith("actions/runs/4/jobs")) return [{ jobs: [failure] }];
    if (endpoint.includes("/secrets?")) {
      const names = endpoint.includes("desktop-signing")
        ? [
            "MAC_CSC_LINK",
            "MAC_CSC_KEY_PASSWORD",
            "APPLE_API_KEY_BASE64",
            "APPLE_API_KEY_ID",
            "APPLE_API_ISSUER",
          ]
        : [
            "CLOUDFLARE_ACCOUNT_ID",
            "R2_UPDATES_ACCESS_KEY_ID",
            "R2_UPDATES_SECRET_ACCESS_KEY",
            "SIGO_DESKTOP_UPDATE_SIGNING_KEY",
          ];
      return [{ secrets: names.map((name) => ({ name })) }];
    }
    if (endpoint.includes("/variables?")) {
      const variable = endpoint.startsWith("actions/")
        ? { name: "SIGO_RUNTIME_PUBLIC_KEY", value: "runtime-pin" }
        : {
            name: "SIGO_DESKTOP_UPDATE_PUBLIC_KEY",
            value: endpoint.includes("desktop-release") ? releasePin : "pin",
          };
      return [{ variables: [variable] }];
    }
    throw new Error(`Unexpected API call: ${endpoint}`);
  };
}

test("increments the highest reserved version after both channels were published", () => {
  assert.deepEqual(preflight(undefined, mockApi({ tags: ["0.1.9", "0.1.27"] })), {
    state: "ready",
    version: "0.1.28",
    tag: "desktop-v0.1.28",
    commit,
    ciUrl: "gate",
    macosUrl: "macos",
    previewUrl: "preview",
  });
});

test("requires CI, macOS checks, and a verified preview artifact for the same commit", () => {
  assert.equal(candidate(commit, mockApi({ ciRuns: [] })).state, "waiting-for-ci");
  assert.equal(candidate(commit, mockApi({ macosRuns: [] })).state, "waiting-for-macos");
  const failedMacos = { ...macos, conclusion: "failure" };
  assert.equal(candidate(commit, mockApi({ macosRuns: [failedMacos] })).state, "waiting-for-macos");
  assert.equal(candidate(commit, mockApi({ previews: [] })).state, "waiting-for-preview");
  assert.equal(candidate(commit, mockApi({ previewExpired: true })).state, "waiting-for-preview");
  assert.equal(candidate(commit, mockApi()).state, "ready");
});

test("blocks a new release when the updater pins disagree", () => {
  const result = preflight("0.1.28", mockApi({ releasePin: "wrong" }));
  assert.equal(result.state, "signing-blocked");
  assert.equal(result.mismatchedPins, true);
});

test("returns the exact tagged run and its failed job instead of incrementing", () => {
  const result = preflight(
    undefined,
    mockApi({
      tags: ["0.1.9", "0.1.30", "0.1.27"],
      taggedRuns: [failed],
    }),
  );
  assert.equal(result.tag, "desktop-v0.1.30");
  assert.equal(result.state, "release-failed");
  assert.deepEqual(result.failedJob, failedJob);
});

test("distinguishes public installer publication from updater completion", () => {
  assert.equal(preflight("0.1.27", mockApi({ releases: [] })).state, "missing-public-release");
  assert.equal(preflight("0.1.27", mockApi({ taggedRuns: [] })).state, "waiting-for-release");
  assert.equal(preflight("0.1.27", mockApi()).state, "published");
  const api = mockApi({
    taggedRuns: [failed],
    failure: { name: "publish-nsh", conclusion: "failure" },
  });
  assert.equal(preflight("0.1.27", api).state, "resume-publication");
});

test("uses the matching publication record after the workflow is no longer available", () => {
  const api = mockApi({ taggedRuns: [] });
  assert.equal(
    preflight("0.1.27", api, (version) => ({ version, commit, run: "42" })).state,
    "published",
  );
  assert.equal(
    preflight("0.1.27", api, (version) => ({ version, commit: "wrong", run: "42" })).state,
    "waiting-for-release",
  );
});

test("rejects invalid or unused older versions and requires a first version", () => {
  for (const version of ["v0.2.0", "0.0.0", "00.2.0", "0.2.0-rc.1", "0.2.0+metadata", ""]) {
    assert.throws(
      () => preflight(version, () => assert.fail("Unexpected API call")),
      /stable X.Y.Z/,
    );
  }
  assert.throws(() => preflight("0.1.26", mockApi()), /greater than 0.1.27/);
  assert.throws(() => preflight(undefined, mockApi({ tags: [] })), /first Desktop release/);
});
