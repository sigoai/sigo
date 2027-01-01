---
status: accepted
---

# English-only product, open-source documentation, and layered environment terminology

> Amended 2026-12-31 by [ADR-0132](./0132-sigo-is-built-with-sigo-tasks.md): the maintainer-only Multica workflow leaves the repository, with its parsers for Chinese ticket headers.
>
> Done 2027-01-01: `tooling/ticket/` and its documents are gone. The item on the Multica ticket workflow under "Open-source repository hygiene" below is history. Maintainers use Sigo Tasks, and the boundary stays: external contributors use GitHub Issues and pull requests and need no Workspace.

Sigo was developed initially in Simplified Chinese across its web, desktop, mobile, companion CLI, relay, tests, and internal workflows. As the project prepares to go open source for an international developer audience, keeping Chinese as the default product and repository language creates friction for external users and contributors, while maintaining multi-language i18n across five surfaces (Web, Desktop, Mobile, Companion CLI, and encrypted Push/Live Activities) would add ongoing complexity before the product settles. Meanwhile, the existing English design boards (`docs/design/*.dc.html`), `GLOSSARY.md`, and implemented UI had drifted into conflicting terms—most visibly using `Environment`, `Computer`, and `Machine` interchangeably, and using five different phrases for the `Needs you` agent state.

## Decision

- **English-only product first (no i18n runtime yet).** All user-facing surfaces—Web, Desktop shell (menus, tray, quit guard), Mobile (UI, `app.json` permissions, iOS Notification Service & Live Activity Swift extensions, Android notification channel), Companion CLI, and Relay errors/alerts—standardize on English as a single source of truth. Community localization/i18n can be layered later if demand justifies the cross-surface maintenance cost.
- **Layered terminology for hosts and targets (`GLOSSARY.md` is authoritative).**
  - Use **`Environment`** in architecture, domain model, APIs, and cloud hosting (`Local environment` / `Cloud environment`).
  - Use **`Computer`** in user-facing UI for a host environment (`My computers`, `This computer`, `Add computer`, `Computer offline`), matching the `/computers/<id>` route.
  - Use **`Machine target`** in code/docs and **`Remote machine`** in user-facing UI for a core linked via `hc machine`, eliminating the naming collision between host computers and linked targets.
  - Standardize the five canonical agent states to **`Needs you`**, **`In progress`**, **`Done`**, **`Idle`**, and **`Error`** (with request card sub-label `Waiting for reply` and stale requests called `Stale request`), ban `read-only` copy in UI, and keep `Run` out of user-facing copy.
  - Align `docs/design/*.dc.html` boards and re-export specs (`pnpm design:generate`) so glossary, design boards, and implementation share one vocabulary.
- **Backward-compatible push transition and locale normalization.**
  - `sealedPushMessageSchema` in `contexts/notifications` temporarily accepts both the new English placeholder and the legacy Chinese placeholder so existing deployed Relay Workers and Companions remain interoperable during rollout.
  - Runtime date/time formatting normalizes to `en-US` (preserving `hour12: false` where 24-hour timestamps are expected) so English UI never mixes localized tokens; Gallery and design-render baselines standardize on `en-US` and `UTC` with regenerated snapshots.
  - Control-flow checks on formatted relative-time strings (such as matching `"刚刚"`) are replaced with structured numeric checks; persisted user/device names in `access.sqlite` are left unmigrated while new fallback labels switch to English.
- **Guardrails against regressions while protecting CJK capability.**
  - Invert the `sigo/ui-copy` oxlint rule so it prevents CJK copy from creeping back into non-test UI code (with explicit exemptions for font warmup and CJK utilities), add `sigo/english-comments` to reject CJK characters and CJK/full-width punctuation in code comments across the repository (using `// oxlint-disable-next-line sigo/english-comments -- <reason>` only for rare intentional CJK examples), and move CI test filters from Chinese `--grep` strings to stable English tags.
  - Explicitly preserve the ~21 technical CJK wide-character, IME composition, selection, and UTF-8 tests as Chinese test data—only their descriptions/comments move to English.
- **Open-source repository hygiene and maintainer workflow boundary.**
  - Public docs (`README.md`, `GLOSSARY.md`, `docs/domain-model.md`, `docs/self-host.md`, `docs/adr/`, `docs/design/`, `docs/prototypes/`, `CONTRIBUTING.md`, `SECURITY.md`) and `AGENTS.md` become English and neutral for all contributors; personal agent preferences move to local user config, and internal migration artifacts (`.codex/config.toml`, `Berth` migration inventory/audit, personal filesystem paths, private canvas URLs, obsolete `docs/specs/` slices) are removed or sanitized.
  - The Multica ticket workflow (`tooling/ticket/`, ticket skills, and ticket docs) remains in the repository as an explicitly labeled **maintainer-only workflow** (external contributors use GitHub Issues/PRs). Its docs and CLI output move to English while its parsers stay compatible with legacy Chinese ticket headers; generic check orchestration (`pnpm check`) is decoupled from `tooling/ticket/`.
  - Git history is preserved intact (no rebase/rewrite). Bulk mechanical translation commits are recorded in `.git-blame-ignore-revs`. Existing source comments across JS/TS and non-JS code/config files have been translated to English and are guarded by `sigo/english-comments`; unaffected legacy unit-test titles continue migrating incrementally under the "new/touched code in English" rule.

## Considered Options

- **Introduce full multi-language i18n (English default + Simplified Chinese) before open-sourcing.** Rejected for now: Sigo spans Web, Electron, React Native, iOS Swift extensions, Companion CLI, and Cloudflare Worker push payloads. Wiring locale propagation and shared dictionaries across all six runtimes while the UI is still moving fast would significantly slow iteration and double visual-regression overhead.
- **Use `Machine` everywhere in UI instead of `Computer`.** Rejected because `hc machine` targets are already shown inside the same workbench; calling both the host environment and linked targets "Machine" creates ambiguity, whereas `Computer` matches `/computers/<id>` and separates cleanly from `Remote machine`.
- **Translate every existing code comment and test title in one big-bang commit.** Rejected because it creates a massive, high-risk diff (~1,600 files) that obscures real behavioral changes (such as push schema compatibility and relative-time logic fixes) and adds little immediate value for external users compared to clean product UI and public documentation.

## Consequences

- Contributors have one unambiguous vocabulary across `GLOSSARY.md`, design boards, UI, and docs; `sigo/ui-copy` catches non-English UI regressions and `sigo/english-comments` catches non-English comments or CJK/full-width punctuation automatically in `pnpm lint` / `pnpm check`.
- Changing Gallery baselines to `en-US` / `UTC` requires regenerating all 332 tracked Gallery snapshots (macOS and Linux).
- The legacy Chinese placeholder in `sealedPushMessageSchema` must be retained until older Companions and Relay Workers are upgraded, after which it can be removed in a small cleanup PR.
- Legacy Chinese code comments have been translated to English and are prevented from regressing by `sigo/english-comments`; unaffected legacy unit-test titles remain until touched or cleaned up in a separate pass.
