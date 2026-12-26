---
id: 0132
title: "Add provider: one grouped list, a one-field key form verified before saving, a Models page per computer, and a Bot model list without mode tabs"
group: Bots (decided 2026-12-14)
date: 2026-12-14
---

# 0132 Add provider: one grouped list, a one-field key form verified before saving, a Models page per computer, and a Bot model list without mode tabs

> Superseded by [0205](./0205-a-bot-is-one-calm-conversation.md) (2026-12-26): Models and Add provider go together with their code. Their boards stay until then.

> 2026-12-14. Visual and copy decisions for [ADR-0070](../../adr/0070-model-providers-and-verified-api-keys.md); terms follow GLOSSARY **Bot model**, **Coding plan**, **Model provider**, **Model credential**, and **Model readiness**. Revises the Bot model segment from [Decision 0122](./0122-bot-model-readiness-and-fixes.md) and replaces the free-model draft of `DeskModels`.

## Background

The Bot model section asked people to pick a mode tab, then fill Provider, Label, Model ID, and API key, and saved keys without checking them. No board drew the add form, its verifying state, or its errors, and Mobile could not add a key from a Bot.

## Decisions

- **Boards**: `DeskAddProvider` / `IOSAddProvider` (the connect flow, one state per step and per error), `DeskModels` / `IOSModels` (Settings > Models), and the `panel=settings` / `sheet=settings` Bot model section of `DeskBotChat` / `IOSBotChat`.
- **One grouped list.** `Add provider` lists `Coding plans` (Claude Code, Codex, Antigravity), `API keys` (Anthropic, OpenAI, Google Gemini, OpenRouter, DeepSeek, Kimi), and `Self-hosted` (Custom endpoint). Each row has a 32 px monochrome mark on a neutral tile, the name, one line saying what you get, and its status (`Connected`, `Ready`, `Sign in required`) before the chevron. Marks identify; they never carry status or brand colour.
- **One field.** Connecting a provider asks only for the key: a password field with `Paste`, a `Get an API key on {host}` link, and one plain muted footnote: `Keys stay encrypted on {computer} and are only sent to {host}; Sigo's servers never see them.` plus the provider's spend-limit tip. No tip cards, icon bullets, or bold lead-ins. No label and no model field. `Verify and connect` stays disabled until something is pasted.
- **Wrong provider.** When a pasted key's prefix belongs to another listed provider, an inline row offers `Connect {provider}`; the primary button stays disabled so the key is never sent to the wrong host.
- **Verifying.** The field dims, the button reads `Verifying…` with a spinner, and a status line says `{computer} is sending a one-token test to {host}…`.
- **Errors.** One line of helper text under the field, never a card or a coloured side bar: an alert icon, the title in the error tone, one plain sentence, and at most one text link: `invalidKey` (danger tone, field outlined, `Open console`), `outOfCredit` (`Add credit`), `rateLimited` (`Try again`), `modelUnavailable` (`Pick a model`), `toolUnsupported` (no link), `network` (`Try again`). Nothing is saved on any error.
- **Connected.** A check, `The key works on {computer}. {Bot} now thinks with {model}.`, and the model for that Bot with its picker; `Done` closes. From Settings the line names no Bot.
- **Manage** is a fact list (Status, API key `••••last4`, Saved on, Sent only to, Used by, Spending or Balance) with `Disconnect` (danger text), `Check again`, and `Replace key`. **Replace** reuses the key form with `Your current key keeps working until the new one passes.` **Disconnect** names the Bots that use the key and requires a replacement model before `Disconnect {provider}`.
- **Custom endpoint** asks for Base URL, the API it speaks (`OpenAI API` / `Anthropic API`), an optional key, then lists the models the endpoint reports and requires picking one.
- **Models page** groups rows under each computer (online dot, name, `Add provider`; offline computers show a note and no button). A row shows the mark, name, a `Coding plan` or `API key` tag, status with dot and `••••last4`, who uses it, and the one fixing action (`Sign in`, `Replace key` as primary, `Add credit`). Balances show where the provider reports them. With nothing connected, an empty card offers quick picks.
- **Bot model section** drops the `Coding plan | API key | Custom endpoint` segment. One radio list has a `Coding plans` part and an `API keys` part (one row per connected provider) and ends with an `Add provider` row. The chosen API key row shows a `Model` picker underneath. Footnote: `Coding plans checked on {computer} just now. API keys stay on that computer. Routines use the same model.`
