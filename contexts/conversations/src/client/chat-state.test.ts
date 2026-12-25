import { readFileSync } from "node:fs";

import { ChatServiceWatchResponseSchema, decodeProto } from "@sigo/daemon-protocol";
import { expect, test } from "vitest";
import { z } from "zod";

import { applyChatUpdate, type ChatState } from "./chat-state.ts";

// The same updates test the Rust client (`crates/sigo-chat-client`).
const steps = z
  .array(
    z.object({
      what: z.string(),
      message: z.string(),
      rows: z.array(z.string()),
      older: z.boolean(),
      phase: z.string(),
    }),
  )
  .parse(
    JSON.parse(
      readFileSync(new URL("../../test/fixtures/chat-updates.json", import.meta.url), "utf8"),
    ),
  );

test("recorded updates give the recorded states", () => {
  let state: ChatState | undefined;
  for (const { what, message, rows, older, phase } of steps) {
    const update = decodeProto(ChatServiceWatchResponseSchema, Buffer.from(message, "base64"));
    state = applyChatUpdate(state, update, 0);
    const shown = state?.rows.map(
      ({ id, kind }) => `${id}:${kind.case === "reply" ? kind.value.text : ""}`,
    );
    expect({
      what,
      rows: shown ?? [],
      older: state?.older ?? false,
      phase: state?.status.phase.case ?? "",
    }).toEqual({ what, rows, older, phase });
  }
});
