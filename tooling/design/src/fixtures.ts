import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The manifest's `fixture`: points a record at the implementation screenshot source it is compared against.
 * Each prefix corresponds to one capture method; `design:check` verifies that the source really exists.
 */
export const FIXTURE_PREFIXES = [
  "gallery",
  "mobile-gallery",
  "desktop-native",
  "e2e",
  "manual",
] as const;
export type FixturePrefix = (typeof FIXTURE_PREFIXES)[number];

export type FixtureTarget =
  | { kind: "gallery"; id: string }
  | { kind: "mobile-gallery"; component: string }
  | { kind: "desktop-native"; mode: "fixture"; path: string }
  | { kind: "desktop-native"; mode: "automation"; spec: string; title: string }
  | { kind: "e2e"; spec: string; title: string }
  | { kind: "manual"; skill: string };

export const WEB_GALLERY_CATALOG = "apps/web/src/gallery/catalog.ts";
export const MOBILE_GALLERY_ENTRIES = "apps/mobile/src/dev/gallery/entries";
export const SKILLS_DIR = ".agents/skills";

export type FixtureSources = {
  /** Page id in the Web Gallery catalog. */
  galleryIds: Set<string>;
  /** Component name registered in the mobile Gallery. */
  mobileComponents: Set<string>;
  /** Skill name under `.agents/skills/`. */
  skills: Set<string>;
};

const PREFIX_BY_KIND = {
  gallery: "gallery",
  "mobile-gallery": "mobile-gallery",
  "desktop-native": "desktop-native",
  e2e: "e2e",
  manual: "manual",
} as const satisfies Record<FixtureTarget["kind"], FixturePrefix>;

/** Renders a fixture string back into a form that can be written to the manifest and error messages. */
export function formatFixture(target: FixtureTarget): string {
  const prefix = PREFIX_BY_KIND[target.kind];
  if (target.kind === "gallery") return `${prefix}:${target.id}`;
  if (target.kind === "mobile-gallery") return `${prefix}:${target.component}`;
  if (target.kind === "desktop-native") {
    return target.mode === "fixture"
      ? `${prefix}:${target.path}`
      : `${prefix}:${target.spec}#${target.title}`;
  }
  if (target.kind === "e2e") return `${prefix}:${target.spec}#${target.title}`;
  return `${prefix}:${target.skill}`;
}

const NON_EMPTY = /^\S+$/;

/** Parses the fixture prefix and value; on a format error, returns a reason for people to read. */
export function parseFixture(
  raw: string,
): { ok: true; target: FixtureTarget } | { ok: false; problem: string } {
  const separator = raw.indexOf(":");
  if (separator <= 0) {
    return {
      ok: false,
      problem: `fixture must be written as <${FIXTURE_PREFIXES.join("|")}>:<value>`,
    };
  }
  const prefix = raw.slice(0, separator);
  const value = raw.slice(separator + 1).trim();
  if (value === "") return { ok: false, problem: `fixture ${prefix} is missing a value` };
  switch (prefix) {
    case "gallery":
      return NON_EMPTY.test(value)
        ? { ok: true, target: { kind: "gallery", id: value } }
        : {
            ok: false,
            problem: `the gallery value must be a single Gallery page id, got ${value}`,
          };
    case "mobile-gallery":
      return NON_EMPTY.test(value)
        ? { ok: true, target: { kind: "mobile-gallery", component: value } }
        : {
            ok: false,
            problem: `the mobile-gallery value must be a single component name, got ${value}`,
          };
    case "desktop-native": {
      const hash = value.indexOf("#");
      if (hash !== -1) {
        const spec = value.slice(0, hash).trim();
        const title = value.slice(hash + 1).trim();
        if (spec === "" || title === "") {
          return {
            ok: false,
            problem:
              "desktop-native must be written as desktop-native:<repo-relative *.fixture.tsx> or desktop-native:<repo-relative spec path>#<case title>",
          };
        }
        return { ok: true, target: { kind: "desktop-native", mode: "automation", spec, title } };
      }
      if (NON_EMPTY.test(value) && value.endsWith(".fixture.tsx")) {
        return { ok: true, target: { kind: "desktop-native", mode: "fixture", path: value } };
      }
      return {
        ok: false,
        problem:
          "desktop-native must be written as desktop-native:<repo-relative *.fixture.tsx> or desktop-native:<repo-relative spec path>#<case title>",
      };
    }
    case "e2e": {
      const hash = value.indexOf("#");
      const spec = (hash === -1 ? value : value.slice(0, hash)).trim();
      const title = (hash === -1 ? "" : value.slice(hash + 1)).trim();
      if (spec === "" || title === "") {
        return {
          ok: false,
          problem: "e2e must be written as e2e:<repo-relative spec path>#<case title>",
        };
      }
      return { ok: true, target: { kind: "e2e", spec, title } };
    }
    case "manual":
      return NON_EMPTY.test(value)
        ? { ok: true, target: { kind: "manual", skill: value } }
        : { ok: false, problem: `the manual value must be a single skill name, got ${value}` };
    default:
      return {
        ok: false,
        problem: `unknown fixture prefix ${prefix} (available: ${FIXTURE_PREFIXES.join(", ")})`,
      };
  }
}

function webGalleryIds(root: string): Set<string> {
  const path = join(root, WEB_GALLERY_CATALOG);
  if (!existsSync(path)) return new Set();
  const source = readFileSync(path, "utf8");
  return new Set([...source.matchAll(/\bid:\s*"([^"]+)"/g)].map((match) => match[1]!));
}

function mobileGalleryComponents(root: string): Set<string> {
  const dir = join(root, MOBILE_GALLERY_ENTRIES);
  if (!existsSync(dir)) return new Set();
  return new Set(
    readdirSync(dir)
      .filter((file) => file.endsWith(".tsx"))
      .flatMap((file) =>
        [...readFileSync(join(dir, file), "utf8").matchAll(/\bcomponent:\s*"(\w+)"/g)].map(
          (match) => match[1]!,
        ),
      ),
  );
}

function skillNames(root: string): Set<string> {
  const dir = join(root, SKILLS_DIR);
  if (!existsSync(dir)) return new Set();
  return new Set(
    readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "SKILL.md")))
      .map((entry) => entry.name),
  );
}

/** Reads the three directories needed to validate fixtures; a missing one yields an empty set, and the specific problem is reported by the matching check. */
export function readFixtureSources(root: string): FixtureSources {
  return {
    galleryIds: webGalleryIds(root),
    mobileComponents: mobileGalleryComponents(root),
    skills: skillNames(root),
  };
}

const TITLE_QUOTES = ['"', "'", "`"];

/** The case title must appear as a string literal in the spec, so that a fixture cannot have a correct path with an invented title. */
function titleInSpec(root: string, spec: string, title: string): string | undefined {
  const path = join(root, spec);
  if (!existsSync(path)) return `Playwright case file ${spec} does not exist`;
  const source = readFileSync(path, "utf8");
  if (!TITLE_QUOTES.some((quote) => source.includes(`${quote}${title}${quote}`))) {
    return `${spec} has no case titled "${title}"`;
  }
  return undefined;
}

/** Validates that the fixture points at a real source; an empty array means it passed. */
export function validateFixture(
  root: string,
  target: FixtureTarget,
  sources: FixtureSources,
): string[] {
  switch (target.kind) {
    case "gallery":
      return sources.galleryIds.has(target.id)
        ? []
        : [
            `Web Gallery has no page with id ${target.id} (${WEB_GALLERY_CATALOG}; available: ${[...sources.galleryIds].join(", ") || "none"})`,
          ];
    case "mobile-gallery":
      return sources.mobileComponents.has(target.component)
        ? []
        : [
            `mobile Gallery has no component ${target.component} (${MOBILE_GALLERY_ENTRIES}; available: ${[...sources.mobileComponents].join(", ") || "none"})`,
          ];
    case "desktop-native": {
      if (target.mode === "fixture") {
        return existsSync(join(root, target.path))
          ? []
          : [`desktop-native fixture file ${target.path} does not exist`];
      }
      const problem = titleInSpec(root, target.spec, target.title);
      return problem === undefined ? [] : [problem];
    }
    case "e2e": {
      const problem = titleInSpec(root, target.spec, target.title);
      return problem === undefined ? [] : [problem];
    }
    case "manual":
      return sources.skills.has(target.skill)
        ? []
        : [
            `skill ${target.skill} does not exist (${SKILLS_DIR}/<skill>/SKILL.md; available: ${[...sources.skills].join(", ") || "none"})`,
          ];
  }
}
