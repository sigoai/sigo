import { parseTaskIdentifier } from "@sigo/tasks/contract";

export function parseTaskReference(
  selector: string,
): { readonly workspaceKey: string; readonly number: number } | undefined {
  const reference = parseTaskIdentifier(selector);
  return reference ? { workspaceKey: reference.key, number: reference.number } : undefined;
}

export function preferredWorkspace({
  flag,
  environment,
  stored,
}: {
  readonly flag?: string | undefined;
  readonly environment?: string | undefined;
  readonly stored?: string | undefined;
}): string | undefined {
  return flag ?? environment ?? stored;
}
