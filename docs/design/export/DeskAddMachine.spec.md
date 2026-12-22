<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Add remote machine (DeskAddMachine)

- Source: [DeskAddMachine.dc.html](../DeskAddMachine.dc.html)
- Source hash: `sha256:356ad956dc45191b`
- Page title: Sigo add remote machine
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `step` | enum | pick / manual / install / connecting / failed / done | "pick" |
| `failure` | enum | auth / timeout / version | "auth" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| step=pick / manual / install / connecting / done | desktop | not-started | 0 |
| step=failed, failure=auth / timeout / version | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskAddMachine` into `docs/design/export/DeskAddMachine/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| step=pick | dark | `DeskAddMachine/step-pick.dark.png` |
| step=pick | light | `DeskAddMachine/step-pick.light.png` |
| step=manual | dark | `DeskAddMachine/step-manual.dark.png` |
| step=manual | light | `DeskAddMachine/step-manual.light.png` |
| step=install | dark | `DeskAddMachine/step-install.dark.png` |
| step=install | light | `DeskAddMachine/step-install.light.png` |
| step=connecting | dark | `DeskAddMachine/step-connecting.dark.png` |
| step=connecting | light | `DeskAddMachine/step-connecting.light.png` |
| step=done | dark | `DeskAddMachine/step-done.dark.png` |
| step=done | light | `DeskAddMachine/step-done.light.png` |
| step=failed, failure=auth | dark | `DeskAddMachine/step-failed__failure-auth.dark.png` |
| step=failed, failure=auth | light | `DeskAddMachine/step-failed__failure-auth.light.png` |
| step=failed, failure=timeout | dark | `DeskAddMachine/step-failed__failure-timeout.dark.png` |
| step=failed, failure=timeout | light | `DeskAddMachine/step-failed__failure-timeout.light.png` |
| step=failed, failure=version | dark | `DeskAddMachine/step-failed__failure-version.dark.png` |
| step=failed, failure=version | light | `DeskAddMachine/step-failed__failure-version.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})

## Token

`--accent`, `--danger`, `--elevation-lift`, `--elevation-modal`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--font-mono`, `--font-sans`, `--line-focus`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--status-active`, `--status-done`, `--status-idle`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{showDialog}}`
  - section role=“dialog” aria-modal=“true”
    - header
      - h2 “Add remote machine”
      - button aria-label=“Close” type=“button”
        - svg
    - if `{{isForm}}`
      - div role=“tablist” aria-label=“Add method”
        - button role=“tab” aria-selected=“{{tabPick.selected}}” type=“button” “Choose from SSH config”
        - button role=“tab” aria-selected=“{{tabManual.selected}}” type=“button” “Manual entry”
      - if `{{isPick}}`
        - div role=“tabpanel”
          - svg
          - label “Search hosts”
          - input type=“search” placeholder=“Search hosts or addresses”
          - div role=“listbox” aria-label=“Hosts in ~/.ssh/config”
            - each `{{hosts}}` as `h`
              - div role=“option” aria-selected=“{{h.selected}}”
                - svg
                - “{{h.name}}”
                - “{{h.detail}}”
                - if `{{h.isSelected}}`
                  - svg
          - “Read from”
          - code “~/.ssh/config”
          - “; wildcard hosts are not listed”
      - if `{{isManual}}`
        - div role=“tabpanel”
          - label “SSH address”
          - input type=“text” placeholder=“user@host[:port]”
          - “Format”
          - code “user@host[:port]”
          - “, port defaults to 22”
      - label
        - “Name”
        - “Optional, defaults to hostname”
      - input type=“text” placeholder=“{{namePlaceholder}}”
      - footer
        - “Connects with your SSH keys and config”
        - button type=“button” “Cancel”
        - button type=“button” “Add”
    - if `{{isProgressLike}}`
      - svg
      - “vps-tokyo”
      - “deploy@203.0.113.24 · from ~/.ssh/config”
      - if `{{isInstall}}`
        - svg
        - p “herdr-core is not on vps-tokyo; adding it installs 0.1.x to ~/.local/bin”
        - p
          - “Installs only one”
          - code “hc”
          - “executable; no sudo needed, shell config unchanged.”
      - if `{{hasSteps}}`
        - ol aria-label=“Add progress”
          - each `{{steps}}` as `s`
            - li aria-current=“{{s.current}}”
              - if `{{s.isDone}}`
                - svg
              - if `{{s.isRunning}}`
              - if `{{s.isFailed}}`
                - svg
              - if `{{s.isPending}}`
                - svg
              - “{{s.label}}”
              - “, {{s.srState}}”
              - “{{s.detail}}”
      - if `{{isFailed}}`
        - div role=“alert”
          - svg
          - “{{failTitle}}”
          - “{{failDetail}}”
          - “Run the same operation in a terminal to see full output”
          - code “{{failCommand}}”
      - footer
        - if `{{isInstall}}`
          - button type=“button” “Cancel”
          - button type=“button” “Install and add”
        - if `{{isConnecting}}`
          - button type=“button” “Cancel”
          - button type=“button” “Adding…”
        - if `{{isFailed}}`
          - button type=“button”
            - svg
            - “Copy command”
          - button type=“button” “Retry”
- if `{{isDone}}`
  - div role=“status”
    - svg
    - “Added vps-tokyo”
    - “In the Spaces sidebar, now online”
    - button aria-label=“Close notice” type=“button”
      - svg

## Copy

### Template

- “Add remote machine”
- “Close”
- “Add method”
- “Choose from SSH config”
- “Manual entry”
- “Search hosts”
- “Search hosts or addresses”
- “Hosts in ~/.ssh/config”
- “Read from”
- “~/.ssh/config”
- “; wildcard hosts are not listed”
- “SSH address”
- “user@host[:port]”
- “Format”
- “, port defaults to 22”
- “Name”
- “Optional, defaults to hostname”
- “Connects with your SSH keys and config”
- “Cancel”
- “Add”
- “vps-tokyo”
- “deploy@203.0.113.24 · from ~/.ssh/config”
- “herdr-core is not on vps-tokyo; adding it installs 0.1.x to ~/.local/bin”
- “Installs only one”
- “hc”
- “executable; no sudo needed, shell config unchanged.”
- “Add progress”
- “, {{s.srState}}”
- “Run the same operation in a terminal to see full output”
- “Install and add”
- “Adding…”
- “Copy command”
- “Retry”
- “Added vps-tokyo”
- “In the Spaces sidebar, now online”
- “Close notice”

### Script (default data and state-switched copy)

- “ci.example.com:2222 · runner”
- “Connect SSH”
- “Check hc”
- “Install”
- “Link core”
- “hc not found”
- “herdr-core 0.1.x → ~/.local/bin”
- “Auth failed”
- “No response for 15 s”
- “Remote 0.2.0, local 0.1.4”
- “Done”
- “In progress”
- “Failed”
- “Not started”
- “SSH authentication failed”
- “deploy@203.0.113.24 rejected the login. Check the key, or run ssh once in a terminal first.”
- “hc machine add vps-tokyo”
- “Connection timed out”
- “Could not connect to 203.0.113.24:22 within 15 s. Check the address, port and network, or confirm the remote machine is powered on.”
- “Version mismatch”
- “herdr-core on vps-tokyo is 0.2.0, newer than local 0.1.4, so the protocols do not match. Upgrade local to 0.2.x, then retry.”
