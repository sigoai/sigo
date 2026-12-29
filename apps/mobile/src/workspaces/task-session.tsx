import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { TaskDetail } from "./task-detail.tsx";
import { TaskOutbox } from "./task-outbox.ts";
import type { TaskTarget } from "./task-waiting.ts";

export function TaskSession({
  service,
  target,
  active,
  signedIn,
  onClose,
}: {
  service: URL;
  target: TaskTarget | undefined;
  active: boolean;
  signedIn?: boolean | undefined;
  onClose: () => void;
}) {
  const cache = useQueryClient();
  const [outbox] = useState(() => new TaskOutbox(cache));
  const origin = service.origin;
  useEffect(() => outbox.start(new URL(origin)), [outbox, origin, signedIn]);
  useEffect(() => {
    if (active) return outbox.resume();
  }, [outbox, active]);
  if (!target) return null;
  return (
    <TaskDetail
      key={JSON.stringify([target.workspaceId, target.taskId, target.commentId])}
      service={service}
      target={target}
      outbox={outbox}
      active={active}
      onClose={onClose}
    />
  );
}
