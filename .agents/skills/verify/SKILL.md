---
name: verify
description: Verify that changes satisfy acceptance criteria by selecting Web, Mobile, or Desktop targeted verification based on the diff and behavioral impact, then consolidating cross-platform evidence. Invoke `verify-web`, `verify-mobile`, or `verify-desktop` directly when a specific platform is requested.
---

# Unified Targeted Verification

This skill coordinates verification across platforms. Platform execution lives in the three peer skills below, and shared isolation, evidence, and cleanup conventions live in [docs/agents/acceptance.md](../../../docs/agents/acceptance.md).

## 1. Define Checkpoints

Inspect the requested diff scope and acceptance criteria (from the PR, issue, or task prompt). Record the checkout path, `git rev-parse HEAD`, and uncommitted changes so results from another checkout are never mixed in.

For each affected acceptance criterion, identify: triggering action, expected outcome, target platform(s), and required evidence (UI screenshot, PTY probe JSON, or log output).

## 2. Select Platforms

| Behavioral Impact                                                           | Skill to Load & Run                                                       |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Pure docs/config with no runtime behavior impact                            | Run static/command checks only; mark product platforms `N/A`              |
| Browser pages, account access, Web surfaces, settings                       | [verify-web](../verify-web/SKILL.md)                                      |
| Shared mobile flows                                                         | [verify-mobile](../verify-mobile/SKILL.md) (cover both iOS & Android)     |
| iOS-only or Android-only changes                                            | `verify-mobile` with the matching platform reference doc                  |
| NSH Desktop windows, menus, menu bar, shortcuts, terminals, local discovery | [verify-desktop](../verify-desktop/SKILL.md)                              |
| Shared terminal protocol, input, or PTY sizing changes                      | Verify every affected client against a real isolated core                 |
| Visual changes to pages, components, or design tokens                       | Run platform verification plus [design-review](../design-review/SKILL.md) |

Desktop is a native NSH app that embeds the `apps/web` build only for Web surfaces (`sigo-app://web/`); passing in a browser never proves native Desktop behavior, and terminals exist only on Desktop and Mobile. Report iOS and Android results separately.

Use [e2e](../e2e/SKILL.md) for repeatable automated regression tests, [dogfood](../dogfood/SKILL.md) for exploratory testing, and [deploy](../deploy/SKILL.md) for live deployment verification.

## 3. Execute & Summarize

Prepare isolated environments per platform skill, execute each checkpoint, save evidence under the primary checkout's `.scratch/`, and clean up all resources created by this run. Check the per-device/display lock (`tooling/accept/device-lock.sh`) and Metro/build ownership before touching shared simulators or devices; full ownership and cleanup rules live in [docs/agents/acceptance.md#code--device-ownership](../../../docs/agents/acceptance.md#code--device-ownership).

Report results using the format in [docs/agents/acceptance.md](../../../docs/agents/acceptance.md): platform, checkpoint, expected vs. actual, verdict, and absolute evidence paths. Distinguish real core, protocol fixtures, simulators, and physical devices. Mark skipped or missing-prerequisite items `Unverified`—never report an overall "all passed" when any checkpoint is unverified.

Report `pnpm check` / Playwright results separately from interactive platform checks.
