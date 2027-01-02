import type { ProjectStatus, WorkspaceColor } from "@sigo/workspaces/contract";
import {
  Box,
  Circle,
  CircleCheck,
  CirclePause,
  CircleX,
  CreditCard,
  Flag,
  Gauge,
  Globe,
  Shield,
  Zap,
} from "lucide-react";

import { cn, statusTone } from "../../../ui/index.ts";

export const projectIcons = [
  { id: "box", label: "Box", Icon: Box },
  { id: "card", label: "Card", Icon: CreditCard },
  { id: "bolt", label: "Bolt", Icon: Zap },
  { id: "shield", label: "Shield", Icon: Shield },
  { id: "globe", label: "Globe", Icon: Globe },
  { id: "flag", label: "Flag", Icon: Flag },
] as const;

const appearanceTone: Readonly<Record<WorkspaceColor, string>> = {
  "tile-1": "bg-tile-1 text-fg-on-tile-1",
  "tile-2": "bg-tile-2 text-fg-on-tile-2",
  "tile-3": "bg-tile-3 text-fg-on-tile-3",
  "tile-4": "bg-tile-4 text-fg-on-tile-4",
};

export function ProjectIcon({
  icon,
  color,
  className,
}: {
  icon: string | null;
  color: WorkspaceColor;
  className?: string;
}) {
  const Icon = projectIcons.find(({ id }) => id === icon)?.Icon ?? Box;
  return (
    <span
      className={cn(
        "grid size-5.5 shrink-0 place-items-center rounded-tile",
        appearanceTone[color],
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-3/5" />
    </span>
  );
}

const statusIcons = {
  in_progress: Gauge,
  planned: Circle,
  paused: CirclePause,
  completed: CircleCheck,
  canceled: CircleX,
};
const statusColors: Readonly<Record<ProjectStatus, string>> = {
  in_progress: statusTone("active"),
  planned: "text-fg-subtle",
  paused: "text-fg-subtle",
  completed: "text-status-done",
  canceled: "text-fg-subtle",
};

export function ProjectStatusIcon({ status }: { status: ProjectStatus }) {
  const Icon = statusIcons[status];
  return <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", statusColors[status])} />;
}
