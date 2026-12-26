---
status: superseded by ADR-0103
---

# Model Providers: One Connect Flow, Verified API Keys, Models Chosen per Bot

> Superseded by [ADR-0103](./0103-a-bot-is-a-real-agent-session.md): Sigo stores no model key. The Models page and Add provider go together with the old Bot code. The old Bot code runs until step 1 of ADR-0103 is merged.

Date: 2026-12-14. Decided by the agent on delegation from the owner under the brief "best user experience, no legacy constraints, large changes are fine, best practice", and accepted by the owner with the design boards. Visual decisions are in [Design Decision 0132](../design/decisions/0132-add-provider-flow-and-models-page.md). Revises [ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md) (provider list) and refines [ADR-0057](./0057-bots-answer-only-with-a-real-model.md) (how a Bot model is chosen); keys stay inside the environment as [ADR-0030](./0030-container-unified-bot-runtime-and-zero-knowledge-cloud-environments.md) requires.

The Bot model section split model access into three tabs (`Coding plan`, `API key`, `Custom endpoint`), asked for a free-text Model ID and a label on every key, and saved API keys for Anthropic, OpenAI, Google, and OpenRouter without contacting the provider, so a wrong key showed `Ready` until the first Bot turn failed. Mobile could add keys only from Settings, Web had no Models page, and no design board specified the add flow. We replace all of it with one connect flow modeled on a provider list, verify every key before saving it, and separate the key from the model.

## Decision

- **One connect flow.** `Add provider` opens a single list on every surface (Web and Desktop dialog, Mobile sheet) grouped as **Coding plans** (Claude Code, Codex, Antigravity: install or sign in on the computer), **API keys** (Anthropic, OpenAI, Google Gemini, OpenRouter, DeepSeek, Kimi), and **Custom endpoint** (OpenAI- or Anthropic-compatible). The `Coding plan | API key | Custom endpoint` segmented control is removed. One headless step machine (`list | connect | connect-custom | replace | done | manage | disconnect`) drives all surfaces.
- **Connecting an API key asks for one thing: the key.** The form shows the provider's logo, a `Paste` button, a `Get an API key on {host}` link, a spend-limit tip, and where the key is stored. No label (the provider name is the label) and no model field (the provider's recommended model is used until the person picks another). If a pasted key's prefix clearly belongs to another listed provider, the form offers to switch; prefixes never block saving.
- **Every key is verified before it is saved.** The Bot's environment makes one real call to the provider's recommended model with one tool and a one-token budget (30 s timeout, no retries). Failures map to `invalid_key`, `out_of_credit`, `rate_limited`, `model_unavailable`, `tool_unsupported`, or `network_error`, each with plain copy and a next action. A key that fails is not saved. Kimi tries its international then China endpoint and keeps the one that accepts the key. `Replace key` keeps the current key working until the new one passes.
- **A model credential is a provider plus a key, without a model.** At most one credential per listed provider per environment; custom endpoints may have several. The Bot model is a model choice (`credential + model id`, or a coding plan) made per Bot from a curated catalog: one to five tool-capable models per provider with a recommended badge, context window, and price. Only custom endpoints list models live from `/models`, with manual entry as the fallback. The catalog, base URLs, key page URLs, and default models live in one shared registry used by the host daemon, Web, and Mobile.
- **Keys stay on the computer that runs the Bot.** Credentials remain envelope-encrypted in the environment's `bots.sqlite`; Sigo's service never sees a key. Mobile adds a key by sending it through the device's secure channel to the environment ([ADR-0066](./0066-one-secure-channel-per-device-and-environment.md)). The UI states where the key lives (`Saved on {computer} · only sent to {host}`) and never shows more than the last four characters. A Bot on a computer without the key shows `No model` with a one-step `Add provider`.
- **Status stays honest after saving.** Every Bot turn updates the credential's status: an auth failure sets `Key rejected`, a quota failure sets `Out of credit`, and the next success clears it. `Check again` re-runs verification. Where the provider exposes it (OpenRouter, DeepSeek, Kimi) the manage view shows the live balance; otherwise it links to the provider's billing page.
- **Managing providers has one home.** `Settings > Models` (Desktop, Web, Mobile) lists connected providers per computer with status, masked key, balance, `Replace key`, `Check again`, and `Disconnect`. The Bot model section only picks a model from what is connected and opens the same flow when nothing fits. Disconnecting a key that Bots use asks for a replacement model first.

## Considered Options

- **Store keys on Sigo's service** (as some hosted products do) so they follow the person across computers. Rejected: it breaks the zero-knowledge environment promise, and Bots already run on the person's computers where the key is needed.
- **Fetch every provider's `/models` list.** Rejected for listed providers: those lists mix embeddings, audio, and models without reliable tool calls, and a Bot needs tool calls. The curated catalog is updated with releases.
- **Save first, verify on the first turn.** Rejected: it is how wrong keys showed `Ready`.
- **Validate keys by prefix pattern.** Rejected as a blocker: providers change formats; prefixes only power the switch suggestion.

## Consequences

- Existing credentials migrate: their `modelId` moves into the slots of Bots that use them, duplicate credentials for the same provider collapse into the most recently verified one, and every migrated key is re-verified on first use.
- `Model readiness` gains no new state: `Key rejected` keeps its presentation from [Design Decision 0122](../design/decisions/0122-bot-model-readiness-and-fixes.md), and `Out of credit` is a credential status shown through the same model fix card (`ModelNeededCard` already has an `outOfCredit` kind).
