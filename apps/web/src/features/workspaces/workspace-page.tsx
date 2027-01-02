import type { Page, ParsedPage } from "@sigo/commands";
import { useLocation } from "@tanstack/react-router";
import { z } from "zod";

import { EXPLAINER_LIST } from "../explainers/explainer-links.ts";
import { ExplainersView } from "../explainers/explainers-view.tsx";
import { workspaceSettingsSchema } from "./workspaces-links.ts";
import { WorkspacesView } from "./workspaces-view.tsx";

export const pageSearchSchema = z.object({ workspaceSettings: workspaceSettingsSchema });

export type SharedPage = Extract<
  Page,
  { address: string } | { kind: "workspaces" | "explainers" | "explainer" }
>;

export function isSharedPage(page: ParsedPage): page is SharedPage {
  return (
    "address" in page ||
    page.kind === "workspaces" ||
    page.kind === "explainers" ||
    page.kind === "explainer"
  );
}

export function SharedPage({ page }: { page: SharedPage }) {
  const followUpId = useLocation({
    select: ({ state }) => z.uuid().safeParse(state.followUpId).data,
  });
  if (page.kind === "explainers" || page.kind === "explainer") {
    return (
      <div className="workbench-cover text-fg">
        <ExplainersView
          requested={page.kind === "explainer" ? page.explainerId : EXPLAINER_LIST}
          followUpId={followUpId}
          standalone
        />
      </div>
    );
  }
  return <WorkspacePage page={page} />;
}

/** A page of the Workspaces, in the browser and in a tab of Desktop. */
export function WorkspacePage({
  page,
}: {
  page: Exclude<SharedPage, { kind: "explainers" | "explainer" }>;
}) {
  return (
    <WorkspacesView
      requested={page.kind === "workspaces" ? undefined : page.address}
      page={page}
      settings={
        "workspaceSettings" in page
          ? workspaceSettingsSchema.parse(page.workspaceSettings)
          : undefined
      }
      resource={
        page.kind === "task"
          ? { kind: "task", id: page.taskId, commentId: page.comment }
          : page.kind === "document"
            ? { kind: "document", id: page.document, commentId: page.comment }
            : page.kind === "project"
              ? { kind: "project", id: page.project }
              : undefined
      }
      tab={
        page.kind === "projects"
          ? "projects"
          : page.kind === "documents"
            ? "documents"
            : page.kind === "sharedExplainers" || page.kind === "sharedExplainer"
              ? "explainers"
              : undefined
      }
      sharedExplainer={page.kind === "sharedExplainer" ? page.explainerId : undefined}
      taskLabel={page.kind === "tasks" ? page.label : undefined}
      taskStatus={page.kind === "tasks" ? page.status : undefined}
      taskView={page.kind === "tasks" ? page.view : undefined}
      find={page.kind === "tasks" ? page.find : undefined}
    />
  );
}
