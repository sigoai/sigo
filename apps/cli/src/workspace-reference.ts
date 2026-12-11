import { isValidWorkspaceKey } from "@sigo/workspaces/contract";

export function parseTaskReference(
  selector: string,
): { readonly workspaceKey: string; readonly number: number } | undefined {
  const [, key, digits] = /^([A-Za-z]+)-([1-9][0-9]*)$/u.exec(selector) ?? [];
  if (!key || !digits) return undefined;
  const workspaceKey = key.toUpperCase();
  const number = Number(digits);
  if (!isValidWorkspaceKey(workspaceKey) || !Number.isSafeInteger(number)) return undefined;
  return { workspaceKey, number };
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
