<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ModelNeededCard model needed card (ModelNeededCard)

- Source: [ModelNeededCard.dc.html](../ModelNeededCard.dc.html)
- Source hash: `sha256:3c963b099a7ad5c3`
- Page title: Component · ModelNeededCard
- Group: Shared components
- Preview size: 640 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | all / dailyUsedUp / routineNeedsKey / keyRejected / outOfCredit | "all" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| kind=all / dailyUsedUp / routineNeedsKey / keyRejected / outOfCredit | desktop | not-started | 0 |
| kind=all / dailyUsedUp / routineNeedsKey / keyRejected / outOfCredit | web | not-started | 0 |

State screenshots (run `pnpm design:render ModelNeededCard` into `docs/design/export/ModelNeededCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=all | dark | `ModelNeededCard/kind-all.dark.png` |
| kind=all | light | `ModelNeededCard/kind-all.light.png` |
| kind=dailyUsedUp | dark | `ModelNeededCard/kind-dailyUsedUp.dark.png` |
| kind=dailyUsedUp | light | `ModelNeededCard/kind-dailyUsedUp.light.png` |
| kind=routineNeedsKey | dark | `ModelNeededCard/kind-routineNeedsKey.dark.png` |
| kind=routineNeedsKey | light | `ModelNeededCard/kind-routineNeedsKey.light.png` |
| kind=keyRejected | dark | `ModelNeededCard/kind-keyRejected.dark.png` |
| kind=keyRejected | light | `ModelNeededCard/kind-keyRejected.light.png` |
| kind=outOfCredit | dark | `ModelNeededCard/kind-outOfCredit.dark.png` |
| kind=outOfCredit | light | `ModelNeededCard/kind-outOfCredit.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fill-regular`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- each `{{items}}` as `n`
  - “{{n.caption}}”
  - p “{{n.before}}”
  - div role=“status”
    - svg
    - “{{n.title}}”
    - “{{n.body}}”
    - button type=“button” “{{n.cta}}”
    - if `{{n.hasAlt}}` “{{n.alt}}”

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Free model used up for today”
- “Connect your model”
- “or wait until 8:00”
- “I’ve read the three failing tests. The first one fails because the fixture still uses the old currency field, so”
- “Iris paused: today’s free model is used up”
- “Connect your own model to keep going now with no daily limit, or pick this up after 8:00. What Iris wrote so far is kept.”
- “First Routine without your own model”
- “Sure, I can check the Sentry inbox every morning at 9:00 and post a summary to Ops.”
- “Routines run on your own model”
- “Sigo’s free model is for chat. Connect your model and I’ll turn this Routine on right away.”
- “Your own key stops working”
- “Replace key”
- “or use Sigo’s free model for now”
- “Pulling the last 24 hours of Sentry events for the payments service”
- “Iris paused: Anthropic rejected your key”
- “The key may have been revoked or expired. Replace it to keep going; what Iris wrote so far is kept.”
- “Your provider account is out of credit”
- “Switch model”
- “or add credit with Anthropic”
- “Drafting the release notes for 2.14 from the merged PRs”
- “Iris paused: your Anthropic account is out of credit”
- “Anthropic bills you directly, so Sigo can’t top it up. Add credit there, or switch to another model.”
