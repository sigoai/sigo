// The Environment protocol version of a tree, and of the Desktop release that people can install
// (ADR-0108). The checks that keep apps and computers in step all read it here.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { git } from "./git.mjs";

const RUST = "crates/sigo-protocol/src/lib.rs";
const TYPESCRIPT = "contexts/environment/src/protocol.ts";
const DESKTOP_FEED = "https://updates.sigo.sh/nsh/stable/latest.json";
const STABLE_VERSION = /^\d+\.\d+\.\d+$/u;

function onlyVersion(text, pattern, file) {
  const version = Number(pattern.exec(text)?.[1]);
  if (!Number.isInteger(version) || version < 1) {
    throw new Error(`${file} does not state one Environment protocol version.`);
  }
  return version;
}

function environmentProtocol(read) {
  const rust = onlyVersion(
    read(RUST),
    /SUPPORTED_PROTOCOL_VERSIONS: &\[u32\] = &\[(\d+)\];/u,
    RUST,
  );
  const typescript = onlyVersion(read(TYPESCRIPT), /protocolVersion: \[(\d+)\]/u, TYPESCRIPT);
  if (rust !== typescript) {
    throw new Error(
      `Environment protocol is ${rust} in ${RUST} but ${typescript} in ${TYPESCRIPT}.`,
    );
  }
  return rust;
}

export function workingEnvironmentProtocol(cwd) {
  return environmentProtocol((file) => readFileSync(join(cwd, file), "utf8"));
}

export function environmentProtocolAt(cwd, ref) {
  return environmentProtocol((file) => git(cwd, ["show", `${ref}:${file}`]));
}

/** The newest stable Desktop tag; rehearsals do not count. */
export function latestDesktopTag(cwd) {
  const tag = git(cwd, ["tag", "--list", "desktop-v*", "--sort=-version:refname"])
    .split("\n")
    .find((name) => STABLE_VERSION.test(name.slice("desktop-v".length)));
  if (!tag) throw new Error("No desktop-v* release tag here. Run git fetch --tags first.");
  return tag;
}

/**
 * The Desktop release that the update feed offers now, its tag, and the protocol it speaks. A tag alone does
 * not count: its release can have failed.
 */
export async function publishedDesktop(cwd, request = fetch) {
  const response = await request(DESKTOP_FEED, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`The Desktop update feed answered ${response.status}.`);
  const { version } = await response.json();
  if (typeof version !== "string" || !STABLE_VERSION.test(version)) {
    throw new Error("The Desktop update feed names no stable version.");
  }
  const tag = `refs/tags/desktop-v${version}`;
  if (!git(cwd, ["tag", "--list", `desktop-v${version}`])) {
    git(cwd, ["fetch", "--quiet", "--no-tags", "origin", `${tag}:${tag}`]);
  }
  return { version, tag, protocol: environmentProtocolAt(cwd, tag) };
}

/**
 * Whether a client of protocol `candidate` has to wait for a Desktop release. A client that is already
 * `live` with this protocol gains nothing by waiting.
 */
export function waitsForDesktop({ candidate, published, live }) {
  return candidate > published && candidate !== live;
}
