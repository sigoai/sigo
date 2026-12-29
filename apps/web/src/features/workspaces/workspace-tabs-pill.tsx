import { Tabs, TabsList, TabsTrigger } from "../../ui/index.ts";

const WORKSPACE_TABS = ["Tasks", "Projects", "Documents", "Explainers"] as const;
export type WorkspaceTab = (typeof WORKSPACE_TABS)[number];

export function WorkspaceTabsPill({
  workspaceName,
  tab,
  onTabChange,
  explainersEnabled,
}: {
  readonly workspaceName: string;
  readonly tab: WorkspaceTab;
  readonly explainersEnabled?: boolean;
  readonly onTabChange: (tab: WorkspaceTab) => void;
}) {
  const visibleTabs = explainersEnabled ? WORKSPACE_TABS : WORKSPACE_TABS.slice(0, 3);
  return (
    <Tabs
      className="min-w-0"
      value={tab}
      activationMode="manual"
      onValueChange={(next) => {
        const matched = visibleTabs.find((item) => item === next);
        if (matched) onTabChange(matched);
      }}
    >
      <TabsList
        aria-label={`${workspaceName} tabs`}
        className="h-8.5 max-w-full min-w-0 [scrollbar-width:none] justify-start gap-0.5 overflow-x-auto p-0.75"
      >
        {visibleTabs.map((label) => (
          <TabsTrigger
            key={label}
            value={label}
            aria-controls="workspace-content-panel"
            className="h-7 px-3 data-[state=active]:bg-fill-segment-on data-[state=active]:font-semibold"
          >
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
