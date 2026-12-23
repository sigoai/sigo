<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Add remote machine (DeskAddMachine)

- Source: [DeskAddMachine.dc.html](../DeskAddMachine.dc.html)
- Source hash: `sha256:67e95e8150d70cb1`
- Page title: Desktop · Add a server
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | pick / address / badAddress / connecting / trust / installing / slow / refused / unreachable / outdated / full / done | "pick" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=pick / address / badAddress / connecting / trust / installing / slow / refused / unreachable / outdated / full / done | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskAddMachine` into `docs/design/export/DeskAddMachine/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=pick | dark | `DeskAddMachine/state-pick.dark.png` |
| state=pick | light | `DeskAddMachine/state-pick.light.png` |
| state=address | dark | `DeskAddMachine/state-address.dark.png` |
| state=address | light | `DeskAddMachine/state-address.light.png` |
| state=badAddress | dark | `DeskAddMachine/state-badAddress.dark.png` |
| state=badAddress | light | `DeskAddMachine/state-badAddress.light.png` |
| state=connecting | dark | `DeskAddMachine/state-connecting.dark.png` |
| state=connecting | light | `DeskAddMachine/state-connecting.light.png` |
| state=trust | dark | `DeskAddMachine/state-trust.dark.png` |
| state=trust | light | `DeskAddMachine/state-trust.light.png` |
| state=installing | dark | `DeskAddMachine/state-installing.dark.png` |
| state=installing | light | `DeskAddMachine/state-installing.light.png` |
| state=slow | dark | `DeskAddMachine/state-slow.dark.png` |
| state=slow | light | `DeskAddMachine/state-slow.light.png` |
| state=refused | dark | `DeskAddMachine/state-refused.dark.png` |
| state=refused | light | `DeskAddMachine/state-refused.light.png` |
| state=unreachable | dark | `DeskAddMachine/state-unreachable.dark.png` |
| state=unreachable | light | `DeskAddMachine/state-unreachable.light.png` |
| state=outdated | dark | `DeskAddMachine/state-outdated.dark.png` |
| state=outdated | light | `DeskAddMachine/state-outdated.light.png` |
| state=full | dark | `DeskAddMachine/state-full.dark.png` |
| state=full | light | `DeskAddMachine/state-full.light.png` |
| state=done | dark | `DeskAddMachine/state-done.dark.png` |
| state=done | light | `DeskAddMachine/state-done.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, inbox={{inbox}}, toast={{toast}})

## Token

`--danger`, `--elevation-modal`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-well`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{open}}`
  - section role=“dialog” aria-label=“{{title}}” aria-modal=“true”
    - h2 “{{title}}”
    - p “{{lead}}”
    - if `{{hosts}}`
      - div role=“radiogroup” aria-label=“Servers”
        - each `{{hosts}}` as `h`
          - button role=“radio” aria-checked=“{{h.on}}” type=“button”
            - svg
            - “{{h.name}}”
            - “{{h.address}}”
            - “{{h.note}}”
        - button type=“button”
          - svg
          - “Another address…”
    - if `{{typing}}`
      - label “Address”
      - input placeholder=“name@address”
      - p “{{note}}”
    - if `{{steps}}`
      - ol aria-label=“Progress”
        - each `{{steps}}` as `s`
          - li
            - if `{{s.done}}`
              - svg
            - if `{{s.runs}}`
              - svg
            - if `{{s.failed}}`
              - svg
            - “{{s.text}}”
            - if `{{s.note}}` “{{s.note}}”
            - if `{{s.code}}` “{{s.code}}”
    - footer
      - button type=“button” “Cancel”
      - if `{{second}}`
        - button type=“button” “{{second}}”
      - if `{{go}}`
        - button type=“button”
          - “{{go}}”
          - if `{{key}}` “{{key}}”

## Copy

### Template

- “Servers”
- “Another address…”
- “Address”
- “name@address”
- “Progress”
- “Cancel”

### Script (default data and state-switched copy)

- “Connect to the server”
- “Check that you know it”
- “Install Sigo there”
- “Add its Spaces”
- “This is the first time. Compare this code with the one your provider shows.”
- “SHA256:4mQ1 vT8k Zx0p Lr7c Hn3s Yb6d”
- “In your home folder only. No administrator password is needed.”
- “This takes longer than usual: 9 of 38 MB. You can keep waiting.”
- “vps-tokyo did not accept your key for the name deploy.”
- “vps-tokyo does not answer at 203.0.113.24. It may be off, or the address is wrong.”
- “vps-tokyo has Sigo 0.3.0 and this computer has 0.2.0. Update this computer, and adding goes on by itself.”
- “vps-tokyo has 12 MB left, and Sigo needs 38 MB. Make room there, then try again.”
- “Add server”
- “Trust server”
- “Choose key…”
- “Change address”
- “Try again”
- “Update Sigo”
- “Adding vps-tokyo”
- “Add a server”
- “deploy@203.0.113.24”
- “Sigo uses your SSH keys and installs itself there.”
- “zio@10.0.0.12”
- “runner@ci.example.com”
- “deploy@203.0.113”
- “This address is not complete. It needs four numbers, or a name such as example.com.”
- “Add a colon and a number, such as :2222, if it does not use port 22.”
- “btn primary”
- “vps-tokyo is added”
- “service-api and relay are in the sidebar”
- “New agent”
- “⌘N”
