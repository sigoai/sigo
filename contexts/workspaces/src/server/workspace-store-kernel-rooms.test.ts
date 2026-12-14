import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { expect, it } from "vitest";

import { WorkspaceStoreKernel } from "./workspace-store-kernel.ts";

// Room registry specs: open vs closed rooms in `ws_rooms`.

it("tracks open vs closed rooms in ws_rooms so openOnly queries skip idle rooms while full lists include all rooms", () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({ store });
    kernel.registerRoom({
      roomId: "task-description:t-open",
      entityType: "task",
      entityId: "t-open",
    });
    kernel.registerRoom({
      roomId: "task-description:t-closed",
      entityType: "task",
      entityId: "t-closed",
    });

    // Rooms start closed until marked open.
    expect(kernel.listRooms({ openOnly: true })).toEqual([]);
    expect(kernel.listRooms().map((r) => ({ id: r.roomId, open: r.isOpen }))).toEqual([
      { id: "task-description:t-open", open: false },
      { id: "task-description:t-closed", open: false },
    ]);

    kernel.setRoomOpen("task-description:t-open", true);
    expect(kernel.listRooms({ openOnly: true }).map((r) => r.roomId)).toEqual([
      "task-description:t-open",
    ]);
    expect(kernel.listRooms({ entityType: "task", entityId: "t-closed", openOnly: true })).toEqual(
      [],
    );
    expect(kernel.listRooms({ entityType: "task", entityId: "t-closed" })).toHaveLength(1);

    kernel.setRoomOpen("task-description:t-open", false);
    expect(kernel.listRooms({ openOnly: true })).toEqual([]);
    expect(kernel.listRooms()).toHaveLength(2);
  } finally {
    store.close();
  }
});

it("tracks room generations in ws_rooms with default 1, updates via setRoomGeneration, and preserves generation on re-register", () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({ store });
    kernel.registerRoom({
      roomId: "task-description:t-gen",
      entityType: "task",
      entityId: "t-gen",
    });

    expect(kernel.listRooms()).toMatchObject([{ roomId: "task-description:t-gen", generation: 1 }]);

    kernel.setRoomGeneration("task-description:t-gen", 2);
    expect(kernel.listRooms()).toMatchObject([{ roomId: "task-description:t-gen", generation: 2 }]);

    // Re-registering without an explicit generation keeps the current generation intact.
    kernel.registerRoom({
      roomId: "task-description:t-gen",
      entityType: "task",
      entityId: "t-gen",
      isOpen: true,
    });
    expect(kernel.listRooms()).toMatchObject([
      { roomId: "task-description:t-gen", isOpen: true, generation: 2 },
    ]);

    // Registering with an explicit generation updates it.
    kernel.registerRoom({
      roomId: "task-description:t-gen",
      entityType: "task",
      entityId: "t-gen",
      generation: 3,
    });
    expect(kernel.listRooms()).toMatchObject([{ roomId: "task-description:t-gen", generation: 3 }]);
  } finally {
    store.close();
  }
});
