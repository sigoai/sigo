---
status: accepted (Bot model, readiness and turn rules superseded by ADR-0103)
---

# Bots Answer Only with a Real Model, and Agents Are Found Through the Login Shell

> Superseded by [ADR-0103](./0103-a-bot-is-a-real-agent-session.md), but for one rule that stays in force: **agents are found and started through the login shell.** A Bot has no model of its own any more; it works with an agent. The old Bot code runs until step 1 of ADR-0103 is merged.

Date: 2026-12-11. Decided by the owner.

A Bot whose owner picked Codex kept replying `received: "..." Ready for the next step.` Three things combined: production Companion registered a scripted stand-in model that answered whenever no model was configured; Companion looked for coding agents on its own process `PATH`, which on a macOS app started from Finder or the Dock does not include Homebrew or `~/.local/bin`; and a failed or abandoned Bot turn could stay `running` forever. People could not tell a working Bot from a fake one. We make every Bot answer with the model its owner chose or say exactly why it cannot.

## Decision

- **No stand-in model in production.** The scripted responder and every test-only switch (`botBrainProvider`, `explicitTestProvider`, `hasLiveCliSubprocess`) leave the production composition. Tests inject fakes through the same ports production uses. Resolving a Bot model is one pure function from the Bot's choice, the environment's detected agents, and saved credentials to either a model or a typed `ModelAccessError`.
- **Model readiness is domain state.** Companion computes it (`Ready`, `No model`, `Not found`, `Sign in required`, `Limit reached`) and streams it with the Bot. Choosing a model that is not ready is allowed; readiness then shows the fix. Sending to a Bot that is not ready is refused before a turn starts.
- **The Bot model is chosen per Bot.** There is no environment-wide default slot. A new Bot starts with the best ready coding plan on its environment. Routines follow the Bot model unless the owner picks another.
- **Agents are found and started through the login shell.** One host runtime discovery, run on the environment through `$SHELL -l -c`, finds each coding agent's absolute path, version, and sign-in state. Bot brain subprocesses, new agent terminals, and Chat bridges (ACP) all use its result and start agents through the login shell, never by bare name from Companion's environment. Discovery refreshes on its own (settings opened, app focused, sign-in finished, before a turn whose model is not `Ready`); there is no manual scan.
- **Sign-in happens in Sigo.** `Sign in required` opens a terminal running the agent's own login command; when it exits, readiness refreshes.
- **Every Bot turn ends.** A failed turn, a first-event or idle timeout, or a turn left `running` when Companion restarts ends in an `Error` decision card with the cause and next actions. Interrupted turns are never retried automatically, because they may have run tools with side effects.
- **The hosted option is hidden until the Free model exists.** The UI offers coding plans, API keys, and custom endpoints only. The Free model ([ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md)) is specified separately and will plug in as another Bot model behind the same readiness.

## Considered Options

- **Keep the stand-in for Bots without a model.** Rejected: a confident fake reply is worse than an honest setup prompt.
- **Copy the login shell's environment into Companion at startup** (`fix-path` style) or **scan a list of well-known directories.** Rejected: terminals already start agents through the login shell on the target core, which also works for remote machines and cloud environments; a second mechanism would drift from it.
- **Ship the Free model in the same change.** Rejected: it needs hosted inference, metering, and abuse control, and is not needed to make an owner's own model work.
