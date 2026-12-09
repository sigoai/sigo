import { execFileSync } from "node:child_process";

const repository = "sigoai/sigo";
const prefix = "desktop-v";
const stableVersion = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

function compareVersions(left, right) {
  const rightParts = right.split(".").map(BigInt);
  for (const [index, part] of left.split(".").map(BigInt).entries()) {
    if (part !== rightParts[index]) return part > rightParts[index] ? 1 : -1;
  }
  return 0;
}

function githubApi(endpoint, paginated = false) {
  const flags = paginated ? ["--paginate", "--slurp"] : [];
  return JSON.parse(
    execFileSync("gh", ["api", ...flags, `repos/${repository}/${endpoint}`], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    }),
  );
}

export function preflight(requested, api = githubApi) {
  if (requested !== undefined && (!stableVersion.test(requested) || requested === "0.0.0")) {
    throw new Error("Specify a stable X.Y.Z version greater than 0.0.0.");
  }

  const releases = api("releases?per_page=100", true)
    .flat()
    .filter(
      (release) =>
        !release.draft &&
        !release.prerelease &&
        release.tag_name.startsWith(prefix) &&
        stableVersion.test(release.tag_name.slice(prefix.length)),
    )
    .sort((left, right) =>
      compareVersions(right.tag_name.slice(prefix.length), left.tag_name.slice(prefix.length)),
    );
  const previous = releases[0]?.tag_name.slice(prefix.length);
  if (requested === undefined && previous === undefined) {
    throw new Error("Specify a version for the first Desktop release.");
  }
  let version = requested;
  if (version === undefined) {
    const [major, minor, patch] = previous.split(".");
    version = `${major}.${minor}.${BigInt(patch) + 1n}`;
  }
  const tag = prefix + version;
  const published = releases.find((release) => release.tag_name === tag);
  if (published) return { state: "published", version, tag, url: published.html_url };

  const tagRefs = api(`git/matching-refs/tags/${tag}`);
  if (tagRefs.some(({ ref }) => ref === `refs/tags/${tag}`)) {
    return { state: "existing-tag", version, tag, commit: api(`commits/refs/tags/${tag}`).sha };
  }
  if (previous !== undefined && compareVersions(version, previous) <= 0) {
    throw new Error(`New Desktop versions must be greater than ${previous}.`);
  }

  const commit = api("git/ref/heads/main").object.sha;
  const runs = api(
    `actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${commit}&per_page=100`,
    true,
  ).flatMap((page) => page.workflow_runs);
  let currentRun;
  for (const run of runs) {
    const gate = api(`actions/runs/${run.id}/jobs?per_page=100`, true)
      .flatMap((page) => page.jobs)
      .find(({ name }) => name === "ci-ok");
    if (gate?.conclusion === "success") {
      return { state: "ready", version, tag, commit, ciUrl: gate.html_url };
    }
    currentRun ??= { url: run.html_url, status: run.status, conclusion: gate?.conclusion };
  }
  return { state: "waiting-for-ci", version, tag, commit, ci: currentRun ?? null };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1) throw new Error("Usage: node preflight.mjs [X.Y.Z]");
    process.stdout.write(`${JSON.stringify(preflight(args[0]), null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
