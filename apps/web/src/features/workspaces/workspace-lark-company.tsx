import { useState } from "react";

import { Button, Input, SettingsGroup, SettingsRow, Switch } from "../../ui/index.ts";

/** Last step of a first connection: name the company and decide who gets in. */
export function Company({
  name,
  company,
  confirm,
  pending,
}: {
  name: string;
  company: string | null;
  confirm: (value: string, autoJoin: boolean) => void;
  pending: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [autoJoin, setAutoJoin] = useState(true);
  const value = company ?? draft.trim();
  return (
    <>
      {!company && (
        <Input
          label="Company name"
          value={draft}
          maxLength={256}
          onChange={(event) => setDraft(event.target.value)}
          hint="Enter the company name shown on Lark's consent page."
        />
      )}
      <div className="text-body">
        <strong>
          Connect {value || "your company"} to {name}?
        </strong>
        <p className="text-fg-muted">
          People at {value || "your company"} will be able to sign in with Lark. Publish the app in
          Lark so your colleagues can use it.
        </p>
      </div>
      <SettingsGroup>
        <SettingsRow
          label="Company members join automatically"
          description={
            autoJoin
              ? `Anyone at ${value || "your company"} can join as a Member without approval. Members already here have 7 days to verify in Lark. On a paid plan, each Member is billed.`
              : `Without an invitation, ${value || "company"} members send an Access request.`
          }
        >
          <Switch
            size="md"
            aria-label="Company members join automatically"
            checked={autoJoin}
            disabled={pending}
            onCheckedChange={setAutoJoin}
          />
        </SettingsRow>
      </SettingsGroup>
      <p className="text-label text-fg-subtle">
        Leaving {value || "your company"} does not end access. Remove people from Members when they
        leave.
      </p>
      <Button
        variant="primary"
        className="self-end"
        disabled={!value || pending}
        onClick={() => confirm(value, autoJoin)}
      >
        Connect {value || "company"}
      </Button>
    </>
  );
}
