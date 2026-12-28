import { renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Sigo starts Pi with this extension. It writes which conversation is open, what Pi uses and what its menu has into
// a file next to this one, for Chat. It changes nothing in Pi.
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { VERSION } from "@earendil-works/pi-coding-agent";

const report = fileURLToPath(import.meta.url).replace(/js$/, "json");
const nameOf = (model) => `${model.provider}/${model.id}`;

export default function (pi) {
  const write = (_event, ctx) => {
    const scoped = ctx.scopedModels.map((entry) => entry.model);
    const models = scoped.length > 0 ? scoped : ctx.modelRegistry.getAvailable();
    const state = {
      version: VERSION,
      pid: process.pid,
      id: ctx.sessionManager.getSessionId(),
      file: ctx.sessionManager.getSessionFile(),
      model: ctx.model && { id: nameOf(ctx.model), name: ctx.model.name },
      level: ctx.thinkingLevel,
      levels: ctx.model && getSupportedThinkingLevels(ctx.model),
      models: models.map((model) => ({ id: nameOf(model), name: model.name })),
      commands: pi
        .getCommands()
        .map(({ name, description, source }) => ({ name, description, source })),
    };
    writeFileSync(`${report}.tmp`, JSON.stringify(state), { mode: 0o600 });
    renameSync(`${report}.tmp`, report);
  };
  for (const event of ["session_start", "model_select", "thinking_level_select"]) {
    pi.on(event, write);
  }
}
