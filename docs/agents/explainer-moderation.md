# Public Explainer moderation

Use the Service operator endpoints to review anonymous reports and turn off a public link. Reports identify the sanitized projection displayed when the reader submitted the form. An owner who updates, turns off, or resets the link after a report cannot change its evidence.

## Set up temporary access

1. Use a dedicated operator Account on the intended Service and obtain its Account ID and a signed-in Account session through the usual sign-in flow.
2. Generate a random temporary secret of at least 32 characters in your approved secret manager. Set the Service-only secret binding `SIGO_EXPLAINER_MODERATION_CREDENTIAL` to a JSON object with `operatorId` (the Account ID), `secret` (the temporary value), and `expiresAt` (the expiration as Unix milliseconds). Share the temporary value with the operator through the secret manager. The public Worker does not use this binding.
3. Use an HTTP client with protected local secret inputs. Set `Authorization: Bearer <Account session>` and `X-Sigo-Moderation-Credential: <temporary secret>`. Use the Service origin. Keep credentials out of URLs, command arguments, shell history, screenshots, and tracker evidence. Personal access tokens are not accepted.
4. Remove the binding when review ends, or replace it with a fresh value and expiration to rotate access. To check setup locally, use disposable Miniflare Accounts and generated fixture values from `apps/server/test/explainer-moderation.test.ts`.

## Review a report

- `GET /v1/operator/explainer-reports` lists the oldest open reports, up to 100 per call. Each record includes its report ID, version, reason, details, and any in-flight decision.
- `GET /v1/operator/explainer-reports/{id}` reads the report and its recorded operator, decision, and timestamps, including after resolution.
- `GET /v1/operator/explainer-reports/{id}/evidence` downloads the exact reported public HTML. With `Accept: application/json`, it includes the rendered title, byline, and publication date. Inspect it as source in a text viewer. Treat the HTML and reporter details as untrusted and keep them within the moderation workflow.
- `POST /v1/operator/explainer-reports/{id}` with JSON `{"action":"dismiss"}` resolves a report without changing the owner's public link. Use `{"action":"take_down"}` for removal. A confirmed decision has a `completedAt` timestamp. Takedown removes the current public link for that Explainer even if the link was rotated or republished after the report. The owner's original and Workspace sharing remain available.

A storage error after submitting a decision can leave it pending. Look up the report and retry the same action if needed. The Service sweep resumes pending takedowns, and the Account's Explainer store keeps the publication fence across retries. Confirmation follows public removal and the durable owner Inbox notice. A decision cannot be changed by repeating a request with a different action.

Confirm a takedown with anonymous GET and HEAD requests to the public address and its versioned content URL. The public shell should say `This page was removed` without the title or content. The affected private Explainer's Share panel shows the takedown and a contact link.

For a self-hosted installation, bind `EXPLAINER_REPORT_INTAKE` on the isolated public Worker to the self-hosted Service's named `ExplainerReportIntake` entrypoint. Both Workers must use the same public R2 bucket. Keep the two Workers and their host names separate. Apply Service D1 migrations before enabling the feature. Public copies from a pre-rollout installation that lack a report identity need a new review and approval before the isolated reader will serve them. See [self-hosted Service setup](../self-host.md).

Reported snapshots are stored under the Service private bucket's `moderation-evidence/` prefix. Keep snapshots while their reports are open or needed for follow-up. For a closed case past the Service's retention period, remove its snapshot by report ID through the Service operator's storage access. The D1 record still shows the operator decision after the snapshot is removed.

## Feature and public-link kill switches

Explainers are enabled by default on the Service (`SIGO_EXPLAINERS_ENABLED` unset). Two independent kill switches protect operations:

- **Turn off public links only (`SIGO_PUBLIC_EXPLAINERS_ENABLED="false"`):** set this on both `sigo-server` and `sigo-explainer-public` (or remove `"true"`). All `/e/*` requests on `sigo-explainer-public` immediately return HTTP 404 (`This link is turned off`), public review/approval and `sigo explainer share --public` return HTTP 404, and `ExplainerReportIntake` returns `"unavailable"`. Private Explainers and Workspace sharing continue working normally.
- **Emergency full Explainer kill switch (`SIGO_EXPLAINERS_ENABLED="false"`):** set this on `sigo-server` to return HTTP 404 on every `/v1/explainers/*` REST and sync route and make `ExplainerReportIntake` return `"unavailable"`.

## Independent public-page domain re-evaluation

Per [ADR-0075](../adr/0075-explainers.md), public Explainer pages currently serve from `pages.sigo.sh` (staging: `pages.staging.sigo.sh`) on the same registrable domain as sign-in, the API, Relay, and Desktop updates. Because a domain-level blocklist or phishing report against one abusive public page can impact all of `sigo.sh`, operators must re-evaluate moving public Explainer pages to a separate registrable domain:

- **Before promoting public links widely** (marketing, default sharing flows, or broad public distribution), or
- **Immediately upon the first domain blocklisting or phishing report** targeting `pages.sigo.sh` (or `pages.staging.sigo.sh`).

Until a separate registrable domain is adopted, treat phishing and malware reports as high-priority takedowns and use `SIGO_PUBLIC_EXPLAINERS_ENABLED="false"` if abusive traffic outpaces individual takedowns.
