import assert from "node:assert/strict";

import { test } from "vitest";

import { preflight } from "./preflight.mjs";

const commit = "a".repeat(40);

function release(version, fields = {}) {
  const tag = `desktop-v${version}`;
  return {
    tag_name: tag,
    html_url: `https://github.com/sigoai/sigo/releases/tag/${tag}`,
    ...fields,
  };
}

function mockApi({ releases = [[release("0.1.1")]], refs = [], runs = [], jobs = {} } = {}) {
  return (endpoint) => {
    if (endpoint.startsWith("releases?")) return releases;
    if (endpoint.startsWith("git/matching-refs/")) return refs;
    if (endpoint.startsWith("commits/refs/tags/")) return { sha: commit };
    if (endpoint === "git/ref/heads/main") return { object: { sha: commit } };
    if (endpoint.startsWith("actions/workflows/ci.yml/runs?")) {
      assert.ok(endpoint.includes(`branch=main&event=push&head_sha=${commit}`));
      return [{ workflow_runs: runs }];
    }
    const runId = /^actions\/runs\/(\d+)\/jobs\?/.exec(endpoint)?.[1];
    if (runId && jobs[runId]) return jobs[runId];
    throw new Error(`Unexpected API call: ${endpoint}`);
  };
}

test("defaults to the next patch of the numerically highest published stable Desktop release", () => {
  const api = mockApi({
    releases: [
      [release("0.1.9"), release("9.0.0", { draft: true }), release("2.0.0", { prerelease: true })],
      [release("0.1.10"), { tag_name: "terminal-v3.0.0" }],
    ],
  });
  assert.deepEqual(preflight(undefined, api), {
    state: "waiting-for-ci",
    version: "0.1.11",
    tag: "desktop-v0.1.11",
    commit,
    ci: null,
  });
});

test("uses a successful ci-ok job even when the overall workflow failed", () => {
  const api = mockApi({
    runs: [{ id: 42, status: "completed", conclusion: "failure" }],
    jobs: {
      42: [
        { jobs: [{ name: "ci-ok", conclusion: "success", html_url: "https://ci.example/job" }] },
      ],
    },
  });
  assert.deepEqual(preflight("0.2.0", api), {
    state: "ready",
    version: "0.2.0",
    tag: "desktop-v0.2.0",
    commit,
    ciUrl: "https://ci.example/job",
  });
});

test("waits when a push run has not reached ci-ok", () => {
  const url = "https://ci.example/run";
  const api = mockApi({
    runs: [{ id: 42, html_url: url, status: "in_progress" }],
    jobs: { 42: [{ jobs: [] }] },
  });
  const result = preflight(undefined, api);
  assert.equal(result.state, "waiting-for-ci");
  assert.equal(result.ci.status, "in_progress");
  assert.equal(result.ci.url, url);
});

test("resumes an unpublished exact tag even when a draft exists", () => {
  const api = mockApi({
    releases: [[release("0.1.1"), release("0.1.2", { draft: true })]],
    refs: [{ ref: "refs/tags/desktop-v0.1.20" }, { ref: "refs/tags/desktop-v0.1.2" }],
  });
  assert.deepEqual(preflight(undefined, api), {
    state: "existing-tag",
    version: "0.1.2",
    tag: "desktop-v0.1.2",
    commit,
  });
});

test("ignores tags whose names only start with the requested tag", () => {
  const api = mockApi({ refs: [{ ref: "refs/tags/desktop-v0.1.20" }] });
  assert.equal(preflight(undefined, api).state, "waiting-for-ci");
});

test("resumes an explicit unpublished tag after a newer version was published", () => {
  const api = mockApi({
    releases: [[release("0.2.0")]],
    refs: [{ ref: "refs/tags/desktop-v0.1.2" }],
  });
  assert.deepEqual(preflight("0.1.2", api), {
    state: "existing-tag",
    version: "0.1.2",
    tag: "desktop-v0.1.2",
    commit,
  });
});

test("returns the existing published release and rejects an unused older version", () => {
  const api = mockApi();
  assert.deepEqual(preflight("0.1.1", api), {
    state: "published",
    version: "0.1.1",
    tag: "desktop-v0.1.1",
    url: release("0.1.1").html_url,
  });
  assert.throws(() => preflight("0.0.9", api), /greater than 0.1.1/);
});

test("rejects invalid versions and requires an explicit version for the first release", () => {
  for (const version of ["v0.2.0", "0.0.0", "00.2.0", "0.2.0-rc.1", "0.2.0+metadata", ""]) {
    assert.throws(
      () => preflight(version, () => assert.fail("Unexpected API call")),
      /stable X.Y.Z/,
    );
  }
  const api = mockApi({ releases: [[]] });
  assert.throws(() => preflight(undefined, api), /first Desktop release/);
  assert.equal(preflight("0.1.0", api).tag, "desktop-v0.1.0");
});
