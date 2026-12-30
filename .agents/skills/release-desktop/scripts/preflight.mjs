import { execFileSync } from "node:child_process";

import { clientRelease } from "../../../../tooling/check/client-release.mjs";

export const repository = "sigoai/sigo";
export const prefix = "desktop-v";
export const stableVersion = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

export function compareVersions(left, right) {
  const rightParts = right.split(".").map(BigInt);
  for (const [index, part] of left.split(".").map(BigInt).entries()) {
    if (part !== rightParts[index]) return part > rightParts[index] ? 1 : -1;
  }
  return 0;
}

export function githubApi(endpoint, paginated = false) {
  const flags = paginated ? ["--paginate", "--slurp"] : [];
  return JSON.parse(
    execFileSync("gh", ["api", ...flags, `repos/${repository}/${endpoint}`], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    }),
  );
}

export function workflowRuns(api, workflow, filters) {
  return api(`actions/workflows/${workflow}/runs?${filters}&per_page=100`, true).flatMap(
    (page) => page.workflow_runs,
  );
}

function jobsFor(api, run) {
  return api(`actions/runs/${run.id}/jobs?per_page=100`, true).flatMap((page) => page.jobs);
}

function publicationReceipt(version) {
  const response = execFileSync(
    "curl",
    [
      "--silent",
      "--show-error",
      "--max-time",
      "20",
      "--write-out",
      "\n%{http_code}",
      `https://updates.sigo.sh/nsh/releases/v${version}/publication.json`,
    ],
    { encoding: "utf8" },
  );
  const status = response.slice(-3);
  if (status === "404") return undefined;
  if (status !== "200") throw new Error(`Publication receipt returned HTTP ${status}.`);
  return JSON.parse(response.slice(0, -4));
}

function signingConfiguration(api) {
  const requirements = {
    "desktop-signing": [
      "MAC_CSC_LINK",
      "MAC_CSC_KEY_PASSWORD",
      "APPLE_API_KEY_BASE64",
      "APPLE_API_KEY_ID",
      "APPLE_API_ISSUER",
    ],
    "desktop-release": [
      "CLOUDFLARE_ACCOUNT_ID",
      "R2_UPDATES_ACCESS_KEY_ID",
      "R2_UPDATES_SECRET_ACCESS_KEY",
      "SIGO_DESKTOP_UPDATE_SIGNING_KEY",
    ],
  };
  const missing = [];
  const pins = [];
  for (const [environment, required] of Object.entries(requirements)) {
    const path = `environments/${environment}`;
    const secrets = new Set(
      api(`${path}/secrets?per_page=100`, true)
        .flatMap((page) => page.secrets)
        .map(({ name }) => name),
    );
    missing.push(
      ...required.filter((name) => !secrets.has(name)).map((name) => `${environment}/${name}`),
    );
    const pin = api(`${path}/variables?per_page=100`, true)
      .flatMap((page) => page.variables)
      .find(({ name }) => name === "SIGO_DESKTOP_UPDATE_PUBLIC_KEY");
    if (pin?.value) pins.push(pin.value);
    else missing.push(`${environment}/SIGO_DESKTOP_UPDATE_PUBLIC_KEY`);
  }
  const runtime = api("actions/variables?per_page=100", true).flatMap((page) => page.variables);
  if (!runtime.some(({ name, value }) => name === "SIGO_RUNTIME_PUBLIC_KEY" && value)) {
    missing.push("SIGO_RUNTIME_PUBLIC_KEY");
  }
  const mismatchedPins = pins.length === 2 && pins[0] !== pins[1];
  return { missing, mismatchedPins };
}

/** Versions that have a release tag, the highest first. */
export function taggedVersions(api = githubApi) {
  return api(`git/matching-refs/tags/${prefix}`)
    .map(({ ref }) => ref.slice(`refs/tags/${prefix}`.length))
    .filter((version) => stableVersion.test(version) && version !== "0.0.0")
    .sort((left, right) => compareVersions(right, left));
}

export function nextPatch(version) {
  const [major, minor, patch] = version.split(".");
  return `${major}.${minor}.${BigInt(patch) + 1n}`;
}

/** The CI and macOS checks that a commit needs before it is released. */
export function commitChecks(commit, api = githubApi) {
  const branch = clientRelease(process.cwd(), commit)?.branch ?? "main";
  const filters = `branch=${branch}&head_sha=${commit}`;
  const ci = workflowRuns(api, "ci.yml", `${filters}&event=push`);
  const gate = ci
    .flatMap((run) => jobsFor(api, run))
    .find((job) => job.name === "ci-ok" && job.conclusion === "success");
  if (!gate) return { state: "waiting-for-ci", ci: ci[0] ?? null };

  // The required tier has no macOS checks (ADR-0041), so the candidate needs its own green run.
  const macosRuns = workflowRuns(api, "macos.yml", filters);
  const macos = macosRuns.find((run) => run.conclusion === "success");
  if (!macos)
    return { state: "waiting-for-macos", ciUrl: gate.html_url, macos: macosRuns[0] ?? null };
  return { state: "ready", ciUrl: gate.html_url, macosUrl: macos.html_url };
}

export function candidate(commit, api = githubApi) {
  const checks = commitChecks(commit, api);
  if (checks.state !== "ready") return checks;

  const branch = clientRelease(process.cwd(), commit)?.branch ?? "main";
  const filters = `branch=${branch}&head_sha=${commit}`;
  const previews = workflowRuns(
    api,
    "desktop-nsh-package.yml",
    `${filters}&event=workflow_dispatch`,
  );
  const preview = previews.find(
    (run) =>
      run.conclusion === "success" &&
      api(`actions/runs/${run.id}/artifacts?per_page=100`, true)
        .flatMap((page) => page.artifacts)
        .some(({ name, expired }) => name === "desktop-nsh-preview-macos-aarch64" && !expired),
  );
  if (!preview)
    return {
      ...checks,
      state: "waiting-for-preview",
      preview: previews[0] ?? null,
    };
  return { ...checks, previewUrl: preview.html_url };
}

export function preflight(
  requested,
  api = githubApi,
  receipt = api === githubApi ? publicationReceipt : () => undefined,
) {
  if (requested !== undefined && (!stableVersion.test(requested) || requested === "0.0.0")) {
    throw new Error("Specify a stable X.Y.Z version greater than 0.0.0.");
  }

  const versions = taggedVersions(api);
  const highest = versions[0];
  if (!requested && !highest) throw new Error("Specify a version for the first Desktop release.");

  const releases = api("releases?per_page=100", true).flat();
  function tagged(version) {
    const tag = prefix + version;
    const commit = api(`commits/refs/tags/${tag}`).sha;
    const release = releases.find(
      (item) => item.tag_name === tag && !item.draft && !item.prerelease,
    );
    const runs = workflowRuns(
      api,
      "desktop-nsh-package.yml",
      `branch=${tag}&event=push&head_sha=${commit}`,
    );
    const run = runs[0];
    const completed = runs.find((item) => item.conclusion === "success");
    const installer = release?.assets?.find(
      (asset) => asset.name === `Sigo-${version}-macos-aarch64.dmg` && asset.state === "uploaded",
    );
    const base = { version, tag, commit };
    const checksums = release?.assets?.some(
      ({ name, state }) => name === "SHA256SUMS" && state === "uploaded",
    );
    if (installer && checksums) {
      const record = completed ? undefined : receipt(version);
      if (
        completed ||
        (record?.version === version && record.commit === commit && /^[0-9]+$/.test(record.run))
      ) {
        return {
          ...base,
          state: "published",
          url: release.html_url,
          runUrl:
            completed?.html_url ?? `https://github.com/${repository}/actions/runs/${record.run}`,
        };
      }
    }
    if (completed) return { ...base, state: "missing-public-release", runUrl: completed.html_url };
    if (!run || run.status !== "completed")
      return { ...base, state: "waiting-for-release", run: run ?? null };
    const failedJob = jobsFor(api, run).find(({ conclusion }) =>
      ["failure", "timed_out", "cancelled"].includes(conclusion),
    );
    const state = failedJob?.name === "publish-nsh" ? "resume-publication" : "release-failed";
    return { ...base, state, run, ...(failedJob && { failedJob }) };
  }

  let version = requested;
  if (!version) {
    const previous = tagged(highest);
    if (previous.state !== "published") return previous;
    version = nextPatch(highest);
  }
  if (versions.includes(version)) return tagged(version);
  if (highest && compareVersions(version, highest) <= 0) {
    throw new Error(`New Desktop versions must be greater than ${highest}.`);
  }

  const commit = api("git/ref/heads/main").object.sha;
  const eligibility = candidate(commit, api);
  const base = { version, tag: prefix + version, commit, ...eligibility };
  if (eligibility.state !== "ready") return base;
  const config = signingConfiguration(api);
  return config.missing.length || config.mismatchedPins
    ? { ...base, state: "signing-blocked", ...config }
    : base;
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args[0] === "--candidate" && /^[0-9a-f]{40}$/.test(args[1] ?? "") && args.length === 2) {
      const result = candidate(args[1]);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (result.state !== "ready") process.exitCode = 1;
    } else {
      if (args.length > 1) throw new Error("Usage: node preflight.mjs [X.Y.Z]");
      process.stdout.write(`${JSON.stringify(preflight(args[0]), null, 2)}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
