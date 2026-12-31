import { useStore } from "@sigo/state/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useLarkAccess } from "./lark-access.tsx";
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
  const scope = useStore(outbox.store, (state) => state.scope);
  const access = useLarkAccess(service, !!signedIn && active);
  useEffect(() => {
    if (!scope || !access.data) return;
    for (const item of access.data) if (item.status === "paused") outbox.suspend(item.id);
    for (const id of outbox.store.getState().suspended) {
      if (!access.data.some((item) => item.id === id && item.status === "paused"))
        outbox.restoreAccess(id);
    }
  }, [access.data, scope, outbox]);
  useEffect(() => outbox.start(new URL(origin)), [outbox, origin, signedIn]);
  useEffect(() => {
    if (active) return outbox.resume();
  }, [outbox, active]);
  if (!target) return null;
  const subject = target.documentId
    ? { kind: "document" as const, id: target.documentId }
    : target.taskId
      ? { kind: "task" as const, id: target.taskId }
      : null;
  if (!subject) return null;
  return (
    <TaskDetail
      key={JSON.stringify([target.workspaceId, target.taskId, target.documentId, target.commentId])}
      service={service}
      target={target}
      subject={subject}
      outbox={outbox}
      active={active}
      onClose={onClose}
    />
  );
}
