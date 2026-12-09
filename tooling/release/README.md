# Official Service release artifacts

Automatic releases on main and manual forward releases use one credential-free build
for the candidate commit. The archive contains the Web assets, the compiled API and
Relay Workers, the deployment configurations, and the API's D1 SQL migrations.
Staging and production download the same immutable artifact from the same GitHub
Actions run. Each verifies the archive digest, candidate SHA, release mode, and build
origin before deployment. Compare the artifact ID and SHA-256 digest in the two job
summaries. The Cloudflare Worker version IDs are specific to each environment.

A manual forward release requires a candidate that supports the shared Official Service
Web build. Older commits emitted separate, environment-specific Web assets and lack the
dual-origin mode marker. The archive check rejects them. To ship old code through the
current release path, revert the relevant changes in a new commit on main. The
`rollback` action can still reactivate previous Cloudflare Worker versions, including
versions deployed before artifact promotion. D1 migrations stay forward-only.
