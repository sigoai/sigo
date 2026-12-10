#!/usr/bin/env node
// A stand-in ACP agent (JSON-RPC over stdio, protocolVersion 1) for Chat bridge tests. Each prompt streams two thought
// chunks, then its reply in three message chunks; a prompt containing "edit" first asks permission to write a file,
// as `agy acp` does in mode `default`.
import { createInterface } from "node:readline";

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, body) =>
  send({ method: "session/update", params: { sessionId, update: body } });
const text = (sessionUpdate, value) => ({ sessionUpdate, content: { type: "text", text: value } });

let nextRequest = 1000;
const waiting = new Map();
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextRequest++;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

let sessions = 0;
createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.id !== undefined && message.method === undefined) {
    waiting.get(message.id)?.(message.result);
    return;
  }
  const { id, method, params } = message;
  if (method === "initialize") {
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (method === "session/new") {
    sessions += 1;
    send({ id, result: { sessionId: `fake-${process.pid}-${sessions}` } });
  } else if (method === "session/prompt") {
    const { sessionId } = params;
    const said = params.prompt.map((part) => part.text ?? "").join("");
    if (said.includes("edit")) {
      const toolCall = {
        toolCallId: "tc1",
        title: "Write hello.txt",
        kind: "edit",
        status: "pending",
      };
      update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
      const answer = await ask("session/request_permission", {
        sessionId,
        toolCall,
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      });
      const allowed =
        answer?.outcome?.outcome === "selected" && answer.outcome.optionId === "allow";
      update(sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc1",
        status: allowed ? "completed" : "failed",
      });
      update(sessionId, text("agent_message_chunk", allowed ? "Wrote it." : "Not allowed."));
    } else {
      update(sessionId, text("agent_thought_chunk", "Reading "));
      update(sessionId, text("agent_thought_chunk", "the prompt."));
      for (const part of ["You said: ", said, "."])
        update(sessionId, text("agent_message_chunk", part));
    }
    send({ id, result: { stopReason: "end_turn" } });
  } else {
    send({ id, error: { code: -32601, message: `unknown method ${method}` } });
  }
});
