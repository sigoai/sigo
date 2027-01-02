import { z } from "zod";

const projectIdSchema = z.uuid();
const shortIdSchema = z.string().regex(/^[0-9a-f]{12}$/);

type ProjectLinkLookup = { by: "id" | "shortId"; value: string };

function parseProjectLinkReference(reference: string): ProjectLinkLookup | undefined {
  const normalized = reference.toLowerCase();
  if (projectIdSchema.safeParse(normalized).success) return { by: "id", value: normalized };
  const shortId = normalized.split("-").at(-1);
  if (shortId !== undefined && shortIdSchema.safeParse(shortId).success) {
    return { by: "shortId", value: shortId };
  }
}

export function projectLinkReference(project: {
  readonly name: string;
  readonly shortId: string;
}): string {
  const slug = project.name
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const reference = `${slug || "project"}-${project.shortId}`;
  return projectIdSchema.safeParse(reference).success ? `project-${reference}` : reference;
}

export function findLinkedProject<T extends { readonly id: string; readonly shortId: string }>(
  projects: readonly T[],
  reference: string,
): T | undefined {
  const lookup = parseProjectLinkReference(reference);
  return lookup && projects.find((project) => project[lookup.by] === lookup.value);
}
