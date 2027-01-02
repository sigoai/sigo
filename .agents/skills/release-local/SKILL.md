---
name: release-local
description: Build, check and deploy production Web (`sigo.sh`) and the Service (API and Relay) from this Mac without waiting for CI, roll them back, or see what is live. Use when the user asks to release, ship or deploy Web or the server quickly, locally, or without CI.
---

# Release Web and the Service from this Mac

Deploys a commit of `origin/main` to staging and then to production. It neither reads nor waits for CI: the checks that it runs itself decide ([ADR-0138](../../../docs/adr/0138-a-mac-can-release-the-service.md)). The deployment is the one of the Release workflow, with its migrations, backup check, health checks and automatic rollback.

| Request                             | Command                                    |
| ----------------------------------- | ------------------------------------------ |
| Release Web and the Service         | `pnpm release:local`                       |
| Release one of them                 | `pnpm release:local --scope web\|service`  |
| Release an earlier commit of `main` | `pnpm release:local --sha <full SHA>`      |
| Deploy to staging and stop          | `pnpm release:local --staging-only`        |
| Build and check, deploy nothing     | `pnpm release:local --check-only`          |
| What is live, and who deploys       | `pnpm release:local --status`              |
| Back to the release before          | `pnpm release:local --rollback production` |

For Desktop use [release-desktop](../release-desktop/SKILL.md), which still requires `ci-ok`. For secrets, a first release, or an exception such as `ahead-of-desktop`, use the Release workflow ([deploy](../deploy/SKILL.md)).

## Rules

- **Release or roll back only when the user asks for it in this session.** `--status` and `--check-only` are safe at any time.
- It releases what is on `origin/main`, never the checkout. When the user's change is not pushed, say so and ask. Pushing is a request of its own ([push](../push/SKILL.md)).
- Run it in the background. Its output is only the steps; the logs are in `.scratch/release-local/`.
- **A failed check means no release.** There is no flag to skip one. Report the failure and its log.
- The plan lists the commits and the database migrations. Report the migrations: no rollback undoes them.
- Do not stop a deployment. The command finishes the environment it is in before it ends.
- Never read, print or ask for a credential. macOS asks the user for permission when the command uses one.

## What it checks

Types, the Workspace sync contract, the Web, Service and Relay tests, the terminal engine of the Web, and the built artifacts. It does not check Rust, mobile bundles, the CLI, the self-host bundle, lint, formatting, or the other unit tests. CI still does after the push, so a problem there can show up after the release.

## Credentials, once

The user adds four items to the login keychain. Each command asks for its value, which stays out of the shell history:

```sh
security add-generic-password -U -s sigo-release -a account-id -T '' -w
security add-generic-password -U -s sigo-release -a read -T '' -w
security add-generic-password -U -s sigo-release -a staging -T '' -w
security add-generic-password -U -s sigo-release -a production -T '' -w
```

`-T ''` trusts no program, so macOS asks at every use. Choose **Allow**, not **Always Allow**. The permissions of the three tokens are those of the release workflow ([runbook](../../../tooling/release/README.md#cloudflare-credentials-and-baseline-recovery)).

## Report

Give what is live now for each of the three origins, the commits and migrations that went out, and what was not checked. Health checks are not verification of a feature.

## Troubleshooting

| Symptom                                       | Next step                                                                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Nothing to release                            | Production has this commit or a later one                                                                                    |
| Waiting for a run to leave an environment     | GitHub or another Mac deploys. It continues by itself, and stops after ten minutes                                           |
| The production baseline changed               | Another release finished in between. Run it again                                                                            |
| Web held                                      | Web needs a Desktop that is not published yet. The Service goes out alone                                                    |
| Workspace backup unverifiable                 | The backups are older than 15 minutes. See the [runbook](../../../tooling/release/README.md#workspace-recovery-prerequisite) |
| Active Worker versions differ from the record | A deployment was cut off. `--rollback <environment>` restores the last verified release                                      |
| Release lock failed with HTTP 403             | The token lacks access to R2 objects                                                                                         |
