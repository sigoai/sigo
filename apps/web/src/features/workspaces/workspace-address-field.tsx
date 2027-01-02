import { buildPageAddress } from "@sigo/commands";
import {
  workspaceAddressSchema,
  workspaceAddressSuggestionSchema,
  type Workspace,
} from "@sigo/workspaces/contract";
import type { WorkspacesApi } from "@sigo/workspaces/headless";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button, cn, Input } from "../../ui/index.ts";
import { pageHrefOr } from "../account/page-location.ts";
import { officialService } from "../account/service-choice.ts";
import { useDebouncedSearch } from "../tasks/task-search-source.ts";

type Conflict = { address: string; suggestion: string };

export function useWorkspaceAddress(api: WorkspacesApi, initial: string, workspace?: Workspace) {
  const [draft, setDraft] = useState<string>();
  const [version, setVersion] = useState(workspace?.version);
  const [conflict, setConflict] = useState<Conflict>();
  if (workspace?.version !== version) {
    setVersion(workspace?.version);
    setDraft(undefined);
    setConflict(undefined);
  }
  const candidate = draft ?? initial;
  const valid = workspaceAddressSchema.safeParse(candidate).data;
  const settled = useDebouncedSearch(valid ?? "", 220);
  const unchanged = workspace?.address === candidate;
  const enabled = !!valid && valid === settled && !unchanged;
  const query = useQuery({
    ...api.utils.address.queryOptions({
      input: { address: settled, ...(workspace && { id: workspace.id }) },
    }),
    enabled,
    retry: false,
    gcTime: 0,
  });
  const result = enabled && !query.isFetching && !query.isError ? query.data : undefined;
  const suggestion = conflict?.address === candidate ? conflict.suggestion : result?.suggestion;
  const automatic = draft === undefined && !workspace;
  const taken = !!suggestion && suggestion !== candidate;
  const value = automatic && suggestion ? suggestion : candidate;

  function change(next: string) {
    setDraft(next.toLowerCase());
    setConflict(undefined);
  }

  function reportConflict(error: unknown) {
    if (!(error instanceof Error) || !("data" in error)) return;
    const parsed = workspaceAddressSuggestionSchema.safeParse(error.data);
    if (!parsed.success) return;
    if (automatic) change(parsed.data.suggestion);
    else setConflict({ address: candidate, suggestion: parsed.data.suggestion });
  }

  const invalid = !unchanged && (!!candidate || draft !== undefined) && !valid;
  const problem = invalid || (taken && !automatic);
  const failed = enabled && query.isError;
  const ready = !unchanged && !problem && !!result;
  const message = unchanged
    ? "Earlier links keep working."
    : invalid
      ? "Use 2 to 63 letters or digits. Separate words with hyphens. Some names are reserved."
      : !valid
        ? "Use 2 to 63 letters, digits or hyphens."
        : failed
          ? "Could not check this URL."
          : problem
            ? "Already taken."
            : ready
              ? "Available"
              : "Checking availability...";
  return {
    value,
    ready,
    change,
    reportConflict,
    problem,
    message,
    suggestion: taken && !automatic ? suggestion : undefined,
    retry: failed ? () => void query.refetch() : undefined,
  };
}

export function workspaceUrlParts(origin: string) {
  const site = new URL(pageHrefOr("https://sigo.sh/"));
  const url = new URL(
    buildPageAddress(
      { kind: "workspace", address: "preview", service: new URL(origin).origin },
      officialService?.origin,
    ),
    site,
  );
  const prefix =
    site.protocol === "http:" || site.protocol === "https:" ? site.origin : "https://sigo.sh";
  return {
    prefix: prefix + "/",
    suffix: url.search,
  };
}

export function WorkspaceAddressField({
  api,
  address,
  disabled,
  onCommit,
}: {
  api: WorkspacesApi;
  address: ReturnType<typeof useWorkspaceAddress>;
  disabled: boolean;
  onCommit?: () => void;
}) {
  const { prefix, suffix } = workspaceUrlParts(api.origin);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor="workspace-url" className="text-body font-medium text-fg">
        Workspace URL
      </label>
      <div className="flex min-w-0 flex-wrap items-center gap-1 rounded-row bg-surface-card pl-2.5 text-body">
        <span className="max-w-full break-all text-fg-subtle">{prefix}</span>
        <Input
          id="workspace-url"
          aria-describedby="workspace-url-help"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={address.problem || undefined}
          destructive={address.problem}
          value={address.value}
          disabled={disabled}
          onChange={(event) => address.change(event.target.value)}
          onKeyDown={(event) => {
            if (!onCommit || event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (address.ready) onCommit();
          }}
          className="h-8 min-w-0 flex-1 bg-surface-card px-1.5 text-body"
        />
        {onCommit && address.ready && (
          <Button size="small" type="button" onClick={onCommit} disabled={disabled}>
            Save
          </Button>
        )}
      </div>
      {suffix && <span className="text-label break-all text-fg-subtle">{suffix}</span>}
      <span
        id="workspace-url-help"
        role="status"
        className={cn("text-label", address.problem ? "text-danger" : "text-fg-subtle")}
      >
        {address.message}
        {address.suggestion && (
          <Button
            type="button"
            variant="ghost"
            size="small"
            onClick={() => address.change(address.suggestion ?? "")}
          >
            Use {address.suggestion}
          </Button>
        )}
        {address.retry && (
          <Button type="button" variant="ghost" size="small" onClick={address.retry}>
            Try again
          </Button>
        )}
      </span>
    </div>
  );
}
