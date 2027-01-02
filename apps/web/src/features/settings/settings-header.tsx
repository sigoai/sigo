import { useNavigate } from "@tanstack/react-router";
import { ChevronLeft, X } from "lucide-react";
import type { ReactNode } from "react";

import { Button, SettingsPage } from "../../ui/index.ts";
import { closeSettingsLink } from "./settings-links.ts";

export function SettingsHeader({
  title,
  back,
  children,
}: {
  title: string;
  back?: { name: string; onClick: () => void } | undefined;
  children?: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <header
      data-slot="settings-header"
      className="flex h-13 flex-none items-center gap-1.5 pr-8 pl-9 max-sm:px-4"
    >
      {back && (
        <Button
          type="button"
          variant="ghost"
          size="small"
          iconOnly
          aria-label={`Back to ${back.name}`}
          className="-ml-2"
          onClick={back.onClick}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
      )}
      <h2 className="m-0 min-w-0 flex-1 truncate text-title-lg leading-5.5 font-semibold">
        {title}
      </h2>
      {children}
      <Button
        type="button"
        variant="ghost"
        size="small"
        iconOnly
        aria-label="Close Settings"
        className="size-7 text-fg-subtle hover:text-fg"
        onClick={() => void navigate(closeSettingsLink())}
      >
        <X aria-hidden="true" className="size-4" />
      </Button>
    </header>
  );
}

export function SettingsBody({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <SettingsPage className="gap-6.5 pt-2.5 pr-10 pl-9 max-sm:px-4">{children}</SettingsPage>
    </div>
  );
}
