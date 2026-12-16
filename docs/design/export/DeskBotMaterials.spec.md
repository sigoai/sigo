<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot home Materials (DeskBotMaterials)

- Source: [DeskBotMaterials.dc.html](../DeskBotMaterials.dc.html)
- Source hash: `sha256:b80b4e9da54ace4b`
- Page title: Desktop · Bot home Materials
- Group: Desktop / Web
- Preview size: 340 × 1160
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | list / rules / memory / skill / skillOfficial / skillUntrusted / import / importError | "list" |
| `focus` | boolean | true / false | false |
| `status` | data | — | — |
| `usage` | data | — | — |
| `height` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=list, focus=true / false | desktop | implemented | 2 |
| view=rules / memory, focus=true / false | desktop | implemented | 1 |
| view=skill / skillOfficial / skillUntrusted, focus=true / false | desktop | implemented | 3 |
| view=import / importError, focus=true / false | desktop | implemented | 2 |

State screenshots (run `pnpm design:render DeskBotMaterials` into `docs/design/export/DeskBotMaterials/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=list, focus=true | dark | `DeskBotMaterials/view-list__focus-true.dark.png` |
| view=list, focus=true | light | `DeskBotMaterials/view-list__focus-true.light.png` |
| view=list, focus=false | dark | `DeskBotMaterials/view-list__focus-false.dark.png` |
| view=list, focus=false | light | `DeskBotMaterials/view-list__focus-false.light.png` |
| view=rules, focus=true | dark | `DeskBotMaterials/view-rules__focus-true.dark.png` |
| view=rules, focus=true | light | `DeskBotMaterials/view-rules__focus-true.light.png` |
| view=rules, focus=false | dark | `DeskBotMaterials/view-rules__focus-false.dark.png` |
| view=rules, focus=false | light | `DeskBotMaterials/view-rules__focus-false.light.png` |
| view=memory, focus=true | dark | `DeskBotMaterials/view-memory__focus-true.dark.png` |
| view=memory, focus=true | light | `DeskBotMaterials/view-memory__focus-true.light.png` |
| view=memory, focus=false | dark | `DeskBotMaterials/view-memory__focus-false.dark.png` |
| view=memory, focus=false | light | `DeskBotMaterials/view-memory__focus-false.light.png` |
| view=skill, focus=true | dark | `DeskBotMaterials/view-skill__focus-true.dark.png` |
| view=skill, focus=true | light | `DeskBotMaterials/view-skill__focus-true.light.png` |
| view=skill, focus=false | dark | `DeskBotMaterials/view-skill__focus-false.dark.png` |
| view=skill, focus=false | light | `DeskBotMaterials/view-skill__focus-false.light.png` |
| view=skillOfficial, focus=true | dark | `DeskBotMaterials/view-skillOfficial__focus-true.dark.png` |
| view=skillOfficial, focus=true | light | `DeskBotMaterials/view-skillOfficial__focus-true.light.png` |
| view=skillOfficial, focus=false | dark | `DeskBotMaterials/view-skillOfficial__focus-false.dark.png` |
| view=skillOfficial, focus=false | light | `DeskBotMaterials/view-skillOfficial__focus-false.light.png` |
| view=skillUntrusted, focus=true | dark | `DeskBotMaterials/view-skillUntrusted__focus-true.dark.png` |
| view=skillUntrusted, focus=true | light | `DeskBotMaterials/view-skillUntrusted__focus-true.light.png` |
| view=skillUntrusted, focus=false | dark | `DeskBotMaterials/view-skillUntrusted__focus-false.dark.png` |
| view=skillUntrusted, focus=false | light | `DeskBotMaterials/view-skillUntrusted__focus-false.light.png` |
| view=import, focus=true | dark | `DeskBotMaterials/view-import__focus-true.dark.png` |
| view=import, focus=true | light | `DeskBotMaterials/view-import__focus-true.light.png` |
| view=import, focus=false | dark | `DeskBotMaterials/view-import__focus-false.dark.png` |
| view=import, focus=false | light | `DeskBotMaterials/view-import__focus-false.light.png` |
| view=importError, focus=true | dark | `DeskBotMaterials/view-importError__focus-true.dark.png` |
| view=importError, focus=true | light | `DeskBotMaterials/view-importError__focus-true.light.png` |
| view=importError, focus=false | dark | `DeskBotMaterials/view-importError__focus-false.dark.png` |
| view=importError, focus=false | light | `DeskBotMaterials/view-importError__focus-false.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--danger`, `--elevation-rest`, `--fg`, `--fg-bot-1`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-segment`, `--fill-segment-on`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--status-attention`, `--status-attention-dim`, `--status-done`, `--surface-card`, `--surface-ground`, `--surface-group`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- aside aria-label=“Iris home”
  - if `{{isList}}`
    - button aria-label=“Bot settings” type=“button”
      - svg
    - svg
    - p “Iris”
    - “{{status}}”
    - if `{{hasUsage}}` “{{usage}}”
    - div role=“tablist” aria-label=“Home”
      - button role=“tab” aria-selected=“false” type=“button” “Tasks”
      - button role=“tab” aria-selected=“true” type=“button” “Materials”
  - if `{{hasBar}}`
    - button aria-label=“Back to Materials” type=“button”
      - svg
    - h2
      - “{{bar.title}}”
      - if `{{bar.hasFile}}` “{{bar.file}}”
      - if `{{bar.edited}}` “Unsaved”
    - button type=“button” “{{bar.primary}}”
    - if `{{bar.hasMore}}`
      - button aria-label=“More actions for {{bar.title}}” type=“button”
        - svg
  - if `{{isList}}`
    - section aria-label=“Delivery evidence”
      - h3 “Delivery evidence”
      - each `{{deliverables}}` as `d`
        - a
          - if `{{d.divider}}`
          - if `{{d.isPr}}`
            - svg
          - if `{{d.isShot}}`
            - svg
          - if `{{d.isPreview}}`
            - svg
          - “{{d.title}}”
          - “{{d.meta}}”
    - section aria-label=“Rules and memory”
      - h3 “Rules and memory”
      - button aria-label=“Import SOUL.md or MEMORY.md” type=“button” “Import”
      - p “Iris reads both before every task.”
      - each `{{docRows}}` as `r`
        - a
          - if `{{r.divider}}`
          - if `{{r.isRules}}`
            - svg
          - if `{{r.isMemory}}`
            - svg
          - “{{r.title}}”
          - “{{r.file}}”
          - “{{r.meta}}”
          - svg
    - section aria-label=“Skills”
      - h3
        - “Skills”
        - “{{skillCount}}”
      - button aria-label=“Import a skill” type=“button” “Import”
      - p “Commands Iris can run. Type / to use one.”
      - each `{{skillGroups}}` as `g`
        - h4 “{{g.label}}”
        - each `{{g.items}}` as `s`
          - if `{{s.divider}}`
          - a aria-label=“Open /{{s.slug}}”
            - if `{{s.official}}`
              - svg
            - if `{{s.custom}}`
              - svg
            - if `{{s.review}}`
              - svg
            - “/{{s.slug}}”
            - “{{s.desc}}”
          - if `{{s.on}}`
            - button role=“switch” aria-label=“/{{s.slug}} available to Iris” aria-checked=“true” type=“button”
          - if `{{s.off}}`
            - button role=“switch” aria-label=“/{{s.slug}} available to Iris” aria-checked=“false” type=“button”
          - if `{{s.review}}` “Needs review”
  - if `{{isDoc}}`
    - section aria-label=“Edit {{doc.title}}”
      - label
        - “{{doc.file}} contents”
        - div role=“textbox”
          - “{{doc.text}}”
          - if `{{focus}}`
      - p “{{doc.note}}”
  - if `{{isSkill}}`
    - “{{skill.meta}}”
    - if `{{skill.official}}` “Updates with Sigo. Fork to edit your own copy.”
    - if `{{skill.untrusted}}`
      - div role=“note”
        - svg
        - “Imported from”
        - “github.com/zio-labs/skills”
        - “. Iris won't list it until you write its description.”
    - if `{{skill.editable}}`
      - label “Name”
      - div role=“textbox” “{{skill.name}}”
      - label “Description”
      - div role=“textbox”
        - if `{{skill.hasDesc}}` “{{skill.desc}}”
        - if `{{focus}}`
        - if `{{skill.descEmpty}}` “What it does and when to use it”
      - p “{{skill.descHelp}}”
      - label “Instructions”
      - div role=“textbox” “{{skill.body}}”
      - p “SKILL.md body, loaded only when the skill runs.”
    - if `{{skill.official}}`
      - “Name”
      - “{{skill.name}}”
      - “Description”
      - “{{skill.desc}}”
      - “Instructions”
      - pre “{{skill.body}}”
    - if `{{skill.hasRefs}}`
      - section aria-label=“Reference files”
        - h3 “Reference files”
        - each `{{skill.refs}}` as `f`
          - if `{{f.divider}}`
          - svg
          - “{{f.name}}”
          - “{{f.size}}”
    - if `{{skill.hasVersions}}`
      - section aria-label=“Versions”
        - h3 “Versions”
        - each `{{skill.versions}}` as `v`
          - if `{{v.divider}}`
          - “{{v.title}}”
          - “{{v.meta}}”
          - if `{{v.current}}`
            - svg
            - “Current”
          - if `{{v.older}}`
            - button aria-label=“Restore {{v.title}}” type=“button” “Restore”
  - if `{{isImport}}`
    - p role=“note”
      - svg
      - “Imported skills start untrusted. Iris won't list one until you review it and write its description.”
    - label “SKILL.md”
    - button type=“button” “Choose file…”
    - div role=“textbox” “{{imp.markdown}}”
    - p “Its front matter fills in the name below.”
    - label “Name”
    - div role=“textbox”
      - “/”
      - if `{{imp.hasName}}` “team-lint”
      - if `{{focus}}`
      - if `{{imp.noName}}` “skill-name”
    - p role=“{{imp.helpRole}}” “{{imp.nameHelp}}”
    - label
      - “Source”
      - “(optional)”
    - div role=“textbox” “github.com/zio-labs/skills”
    - p “Where it came from, shown on the skill.”

## Copy

### Template

- “Iris home”
- “Bot settings”
- “Iris”
- “Home”
- “Tasks”
- “Materials”
- “Back to Materials”
- “Unsaved”
- “More actions for {{bar.title}}”
- “Delivery evidence”
- “Rules and memory”
- “Import SOUL.md or MEMORY.md”
- “Import”
- “Iris reads both before every task.”
- “Skills”
- “Import a skill”
- “Commands Iris can run. Type / to use one.”
- “Open /{{s.slug}}”
- “/{{s.slug}}”
- “/{{s.slug}} available to Iris”
- “Needs review”
- “Edit {{doc.title}}”
- “{{doc.file}} contents”
- “Updates with Sigo. Fork to edit your own copy.”
- “Imported from”
- “github.com/zio-labs/skills”
- “. Iris won't list it until you write its description.”
- “Name”
- “Description”
- “What it does and when to use it”
- “Instructions”
- “SKILL.md body, loaded only when the skill runs.”
- “Reference files”
- “Versions”
- “Current”
- “Restore {{v.title}}”
- “Restore”
- “Imported skills start untrusted. Iris won't list one until you review it and write its description.”
- “SKILL.md”
- “Choose file…”
- “Its front matter fills in the name below.”
- “/”
- “team-lint”
- “skill-name”
- “Source”
- “(optional)”
- “Where it came from, shown on the skill.”

### Script (default data and state-switched copy)

- “M”
- “PR #10812 fixes Safari pay click”
- “ZIO-41 · 18 min ago”
- “Live preview zio-41”
- “ZIO-41 · cloud computer”
- “QA screenshots (3), recording (1)”
- “PR #10806 coupon stacking”
- “ZIO-40 · yesterday”
- “Rules”
- “SOUL.md”
- “You edited 2 h ago”
- “Memory”
- “MEMORY.md”
- “Official”
- “Turn a Linear issue into a PR”
- “Fix a Sentry error and open a PR”
- “Check a PR against its issue”
- “Custom”
- “Draft notes from merged PRs”
- “Profile checkout first paint”
- “Untrusted”
- “Imported 2 min ago”
- “# Iris Checkout engineer for zio-labs. ## Role - Own checkout and payments in zio-web. - Turn Linear issues into small PRs. - Fix new checkout errors within a day. ## Rules - Never push to main; open a PR. - Ask before changing the DB schema. - Run `pnpm test checkout` first. - Keep PRs under 400 changed lines. ## How to talk to me - Lead with what you need from me. - Say when you are unsure. - Keep PR descriptions short.”
- “# Memory ## zio-web - Use pnpm, never npm. - Checkout lives in apps/checkout. - Staging deploys from `staging`. - e2e:payments is flaky; rerun once. - Safari: use pointerup on Pay. - Coupons stack in coupon-rules.ts. ## Working with you - Ask for reviews after 09:00. - One PR per issue, even small ones. - Add screenshots to UI fixes. - Squash-merge with imperative titles. ## Services - Sentry project: zio-web-prod. - Linear team: ZIO. - Preview links expire after 24 h. - Sandbox keys live in 1Password.”
- “Iris adds notes as it learns. Your edits are kept.”
- “Iris reads these rules before every task.”
- “Custom · version 3 · you edited yesterday”
- “Release notes”
- “Draft release notes from the PRs merged since the last tag, grouped by area.”
- “Shown in the / menu. Iris reads it to decide when to run this skill.”
- “# Release notes 1. Find the last tag: git describe --tags --abbrev=0 2. List the PRs merged since then. 3. Group them by area label: checkout, payments, infra. 4. One line per PR, past tense, with its #number. 5. Lay it out like template.md.”
- “Version 3”
- “You · yesterday”
- “Version 2”
- “You · Dec 9”
- “Version 1”
- “Created · Dec 2”
- “Official · version 1.4.0”
- “Issue -> PR”
- “Turn a Linear issue into a small, reviewed pull request.”
- “# Issue -> PR 1. Read the issue and its comments. 2. Branch off main, named after it. 3. Change only what the issue asks. 4. Run the tests the change touches. 5. Open a PR that links the issue. 6. Ask for review in the conversation.”
- “Untrusted · version 1 · imported 2 min ago”
- “Team lint”
- “Write it in your own words. Iris reads it to decide when to run this skill.”
- “# Team lint 1. Run pnpm lint:team --fix in each package you changed. 2. Commit the fixes on their own: "chore: team lint". 3. List rules you could not fix in the PR description.”
- “Imported · 2 min ago”
- “This SKILL.md has no name. Enter one to import it.”
- “Type /team-lint in the conversation to use it.”
- “Save”
- “Fork to edit”
- “Import skill”
- “Import”
