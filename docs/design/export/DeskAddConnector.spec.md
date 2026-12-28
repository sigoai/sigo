<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Add a connector (DeskAddConnector)

- Source: [DeskAddConnector.dc.html](../DeskAddConnector.dc.html)
- Source hash: `sha256:f42e9a9afd4cb9af`
- Page title: Desktop · Add a connector
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `step` | enum | catalog / first / kind / search / noMatch / waiting / waitingLong / another / saving / reconnect / cancelled / failed / offline / code / codeOpened / codeExpired / repositories / token / tokenRejected / url / urlToken / urlOpen / urlChecking / urlNotFound / urlNoServer / urlNeedsToken / urlCommand / urlLimit / review / reviewLong / reviewChanged | "catalog" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, step=catalog / first / kind / search / noMatch | desktop | partial | 1 |
| platform=desktop, step=waiting / waitingLong / another / saving / reconnect / cancelled / failed / offline | desktop | partial | 1 |
| platform=desktop, step=code / codeOpened / codeExpired / repositories | desktop | partial | 0 |
| platform=desktop, step=token / tokenRejected | desktop | partial | 0 |
| platform=desktop, step=url / urlToken / urlOpen / urlChecking / urlNotFound / urlNoServer / urlNeedsToken / urlCommand / urlLimit | desktop | partial | 0 |
| platform=desktop, step=review / reviewLong / reviewChanged | desktop | partial | 1 |
| platform=web, step=catalog / first / kind / search / noMatch | web | partial | 1 |
| platform=web, step=waiting / waitingLong / another / saving / reconnect / cancelled / failed / offline | web | partial | 1 |
| platform=web, step=code / codeOpened / codeExpired / repositories | web | partial | 0 |
| platform=web, step=token / tokenRejected | web | partial | 0 |
| platform=web, step=url / urlToken / urlOpen / urlChecking / urlNotFound / urlNoServer / urlNeedsToken / urlCommand / urlLimit | web | partial | 0 |
| platform=web, step=review / reviewLong / reviewChanged | web | partial | 1 |

State screenshots (run `pnpm design:render DeskAddConnector` into `docs/design/export/DeskAddConnector/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, step=catalog | dark | `DeskAddConnector/platform-desktop__step-catalog.dark.png` |
| platform=desktop, step=catalog | light | `DeskAddConnector/platform-desktop__step-catalog.light.png` |
| platform=desktop, step=first | dark | `DeskAddConnector/platform-desktop__step-first.dark.png` |
| platform=desktop, step=first | light | `DeskAddConnector/platform-desktop__step-first.light.png` |
| platform=desktop, step=kind | dark | `DeskAddConnector/platform-desktop__step-kind.dark.png` |
| platform=desktop, step=kind | light | `DeskAddConnector/platform-desktop__step-kind.light.png` |
| platform=desktop, step=search | dark | `DeskAddConnector/platform-desktop__step-search.dark.png` |
| platform=desktop, step=search | light | `DeskAddConnector/platform-desktop__step-search.light.png` |
| platform=desktop, step=noMatch | dark | `DeskAddConnector/platform-desktop__step-noMatch.dark.png` |
| platform=desktop, step=noMatch | light | `DeskAddConnector/platform-desktop__step-noMatch.light.png` |
| platform=desktop, step=waiting | dark | `DeskAddConnector/platform-desktop__step-waiting.dark.png` |
| platform=desktop, step=waiting | light | `DeskAddConnector/platform-desktop__step-waiting.light.png` |
| platform=desktop, step=waitingLong | dark | `DeskAddConnector/platform-desktop__step-waitingLong.dark.png` |
| platform=desktop, step=waitingLong | light | `DeskAddConnector/platform-desktop__step-waitingLong.light.png` |
| platform=desktop, step=another | dark | `DeskAddConnector/platform-desktop__step-another.dark.png` |
| platform=desktop, step=another | light | `DeskAddConnector/platform-desktop__step-another.light.png` |
| platform=desktop, step=saving | dark | `DeskAddConnector/platform-desktop__step-saving.dark.png` |
| platform=desktop, step=saving | light | `DeskAddConnector/platform-desktop__step-saving.light.png` |
| platform=desktop, step=reconnect | dark | `DeskAddConnector/platform-desktop__step-reconnect.dark.png` |
| platform=desktop, step=reconnect | light | `DeskAddConnector/platform-desktop__step-reconnect.light.png` |
| platform=desktop, step=cancelled | dark | `DeskAddConnector/platform-desktop__step-cancelled.dark.png` |
| platform=desktop, step=cancelled | light | `DeskAddConnector/platform-desktop__step-cancelled.light.png` |
| platform=desktop, step=failed | dark | `DeskAddConnector/platform-desktop__step-failed.dark.png` |
| platform=desktop, step=failed | light | `DeskAddConnector/platform-desktop__step-failed.light.png` |
| platform=desktop, step=offline | dark | `DeskAddConnector/platform-desktop__step-offline.dark.png` |
| platform=desktop, step=offline | light | `DeskAddConnector/platform-desktop__step-offline.light.png` |
| platform=desktop, step=code | dark | `DeskAddConnector/platform-desktop__step-code.dark.png` |
| platform=desktop, step=code | light | `DeskAddConnector/platform-desktop__step-code.light.png` |
| platform=desktop, step=codeOpened | dark | `DeskAddConnector/platform-desktop__step-codeOpened.dark.png` |
| platform=desktop, step=codeOpened | light | `DeskAddConnector/platform-desktop__step-codeOpened.light.png` |
| platform=desktop, step=codeExpired | dark | `DeskAddConnector/platform-desktop__step-codeExpired.dark.png` |
| platform=desktop, step=codeExpired | light | `DeskAddConnector/platform-desktop__step-codeExpired.light.png` |
| platform=desktop, step=repositories | dark | `DeskAddConnector/platform-desktop__step-repositories.dark.png` |
| platform=desktop, step=repositories | light | `DeskAddConnector/platform-desktop__step-repositories.light.png` |
| platform=desktop, step=token | dark | `DeskAddConnector/platform-desktop__step-token.dark.png` |
| platform=desktop, step=token | light | `DeskAddConnector/platform-desktop__step-token.light.png` |
| platform=desktop, step=tokenRejected | dark | `DeskAddConnector/platform-desktop__step-tokenRejected.dark.png` |
| platform=desktop, step=tokenRejected | light | `DeskAddConnector/platform-desktop__step-tokenRejected.light.png` |
| platform=desktop, step=url | dark | `DeskAddConnector/platform-desktop__step-url.dark.png` |
| platform=desktop, step=url | light | `DeskAddConnector/platform-desktop__step-url.light.png` |
| platform=desktop, step=urlToken | dark | `DeskAddConnector/platform-desktop__step-urlToken.dark.png` |
| platform=desktop, step=urlToken | light | `DeskAddConnector/platform-desktop__step-urlToken.light.png` |
| platform=desktop, step=urlOpen | dark | `DeskAddConnector/platform-desktop__step-urlOpen.dark.png` |
| platform=desktop, step=urlOpen | light | `DeskAddConnector/platform-desktop__step-urlOpen.light.png` |
| platform=desktop, step=urlChecking | dark | `DeskAddConnector/platform-desktop__step-urlChecking.dark.png` |
| platform=desktop, step=urlChecking | light | `DeskAddConnector/platform-desktop__step-urlChecking.light.png` |
| platform=desktop, step=urlNotFound | dark | `DeskAddConnector/platform-desktop__step-urlNotFound.dark.png` |
| platform=desktop, step=urlNotFound | light | `DeskAddConnector/platform-desktop__step-urlNotFound.light.png` |
| platform=desktop, step=urlNoServer | dark | `DeskAddConnector/platform-desktop__step-urlNoServer.dark.png` |
| platform=desktop, step=urlNoServer | light | `DeskAddConnector/platform-desktop__step-urlNoServer.light.png` |
| platform=desktop, step=urlNeedsToken | dark | `DeskAddConnector/platform-desktop__step-urlNeedsToken.dark.png` |
| platform=desktop, step=urlNeedsToken | light | `DeskAddConnector/platform-desktop__step-urlNeedsToken.light.png` |
| platform=desktop, step=urlCommand | dark | `DeskAddConnector/platform-desktop__step-urlCommand.dark.png` |
| platform=desktop, step=urlCommand | light | `DeskAddConnector/platform-desktop__step-urlCommand.light.png` |
| platform=desktop, step=urlLimit | dark | `DeskAddConnector/platform-desktop__step-urlLimit.dark.png` |
| platform=desktop, step=urlLimit | light | `DeskAddConnector/platform-desktop__step-urlLimit.light.png` |
| platform=desktop, step=review | dark | `DeskAddConnector/platform-desktop__step-review.dark.png` |
| platform=desktop, step=review | light | `DeskAddConnector/platform-desktop__step-review.light.png` |
| platform=desktop, step=reviewLong | dark | `DeskAddConnector/platform-desktop__step-reviewLong.dark.png` |
| platform=desktop, step=reviewLong | light | `DeskAddConnector/platform-desktop__step-reviewLong.light.png` |
| platform=desktop, step=reviewChanged | dark | `DeskAddConnector/platform-desktop__step-reviewChanged.dark.png` |
| platform=desktop, step=reviewChanged | light | `DeskAddConnector/platform-desktop__step-reviewChanged.light.png` |
| platform=web, step=catalog | dark | `DeskAddConnector/platform-web__step-catalog.dark.png` |
| platform=web, step=catalog | light | `DeskAddConnector/platform-web__step-catalog.light.png` |
| platform=web, step=first | dark | `DeskAddConnector/platform-web__step-first.dark.png` |
| platform=web, step=first | light | `DeskAddConnector/platform-web__step-first.light.png` |
| platform=web, step=kind | dark | `DeskAddConnector/platform-web__step-kind.dark.png` |
| platform=web, step=kind | light | `DeskAddConnector/platform-web__step-kind.light.png` |
| platform=web, step=search | dark | `DeskAddConnector/platform-web__step-search.dark.png` |
| platform=web, step=search | light | `DeskAddConnector/platform-web__step-search.light.png` |
| platform=web, step=noMatch | dark | `DeskAddConnector/platform-web__step-noMatch.dark.png` |
| platform=web, step=noMatch | light | `DeskAddConnector/platform-web__step-noMatch.light.png` |
| platform=web, step=waiting | dark | `DeskAddConnector/platform-web__step-waiting.dark.png` |
| platform=web, step=waiting | light | `DeskAddConnector/platform-web__step-waiting.light.png` |
| platform=web, step=waitingLong | dark | `DeskAddConnector/platform-web__step-waitingLong.dark.png` |
| platform=web, step=waitingLong | light | `DeskAddConnector/platform-web__step-waitingLong.light.png` |
| platform=web, step=another | dark | `DeskAddConnector/platform-web__step-another.dark.png` |
| platform=web, step=another | light | `DeskAddConnector/platform-web__step-another.light.png` |
| platform=web, step=saving | dark | `DeskAddConnector/platform-web__step-saving.dark.png` |
| platform=web, step=saving | light | `DeskAddConnector/platform-web__step-saving.light.png` |
| platform=web, step=reconnect | dark | `DeskAddConnector/platform-web__step-reconnect.dark.png` |
| platform=web, step=reconnect | light | `DeskAddConnector/platform-web__step-reconnect.light.png` |
| platform=web, step=cancelled | dark | `DeskAddConnector/platform-web__step-cancelled.dark.png` |
| platform=web, step=cancelled | light | `DeskAddConnector/platform-web__step-cancelled.light.png` |
| platform=web, step=failed | dark | `DeskAddConnector/platform-web__step-failed.dark.png` |
| platform=web, step=failed | light | `DeskAddConnector/platform-web__step-failed.light.png` |
| platform=web, step=offline | dark | `DeskAddConnector/platform-web__step-offline.dark.png` |
| platform=web, step=offline | light | `DeskAddConnector/platform-web__step-offline.light.png` |
| platform=web, step=code | dark | `DeskAddConnector/platform-web__step-code.dark.png` |
| platform=web, step=code | light | `DeskAddConnector/platform-web__step-code.light.png` |
| platform=web, step=codeOpened | dark | `DeskAddConnector/platform-web__step-codeOpened.dark.png` |
| platform=web, step=codeOpened | light | `DeskAddConnector/platform-web__step-codeOpened.light.png` |
| platform=web, step=codeExpired | dark | `DeskAddConnector/platform-web__step-codeExpired.dark.png` |
| platform=web, step=codeExpired | light | `DeskAddConnector/platform-web__step-codeExpired.light.png` |
| platform=web, step=repositories | dark | `DeskAddConnector/platform-web__step-repositories.dark.png` |
| platform=web, step=repositories | light | `DeskAddConnector/platform-web__step-repositories.light.png` |
| platform=web, step=token | dark | `DeskAddConnector/platform-web__step-token.dark.png` |
| platform=web, step=token | light | `DeskAddConnector/platform-web__step-token.light.png` |
| platform=web, step=tokenRejected | dark | `DeskAddConnector/platform-web__step-tokenRejected.dark.png` |
| platform=web, step=tokenRejected | light | `DeskAddConnector/platform-web__step-tokenRejected.light.png` |
| platform=web, step=url | dark | `DeskAddConnector/platform-web__step-url.dark.png` |
| platform=web, step=url | light | `DeskAddConnector/platform-web__step-url.light.png` |
| platform=web, step=urlToken | dark | `DeskAddConnector/platform-web__step-urlToken.dark.png` |
| platform=web, step=urlToken | light | `DeskAddConnector/platform-web__step-urlToken.light.png` |
| platform=web, step=urlOpen | dark | `DeskAddConnector/platform-web__step-urlOpen.dark.png` |
| platform=web, step=urlOpen | light | `DeskAddConnector/platform-web__step-urlOpen.light.png` |
| platform=web, step=urlChecking | dark | `DeskAddConnector/platform-web__step-urlChecking.dark.png` |
| platform=web, step=urlChecking | light | `DeskAddConnector/platform-web__step-urlChecking.light.png` |
| platform=web, step=urlNotFound | dark | `DeskAddConnector/platform-web__step-urlNotFound.dark.png` |
| platform=web, step=urlNotFound | light | `DeskAddConnector/platform-web__step-urlNotFound.light.png` |
| platform=web, step=urlNoServer | dark | `DeskAddConnector/platform-web__step-urlNoServer.dark.png` |
| platform=web, step=urlNoServer | light | `DeskAddConnector/platform-web__step-urlNoServer.light.png` |
| platform=web, step=urlNeedsToken | dark | `DeskAddConnector/platform-web__step-urlNeedsToken.dark.png` |
| platform=web, step=urlNeedsToken | light | `DeskAddConnector/platform-web__step-urlNeedsToken.light.png` |
| platform=web, step=urlCommand | dark | `DeskAddConnector/platform-web__step-urlCommand.dark.png` |
| platform=web, step=urlCommand | light | `DeskAddConnector/platform-web__step-urlCommand.light.png` |
| platform=web, step=urlLimit | dark | `DeskAddConnector/platform-web__step-urlLimit.dark.png` |
| platform=web, step=urlLimit | light | `DeskAddConnector/platform-web__step-urlLimit.light.png` |
| platform=web, step=review | dark | `DeskAddConnector/platform-web__step-review.dark.png` |
| platform=web, step=review | light | `DeskAddConnector/platform-web__step-review.light.png` |
| platform=web, step=reviewLong | dark | `DeskAddConnector/platform-web__step-reviewLong.dark.png` |
| platform=web, step=reviewLong | light | `DeskAddConnector/platform-web__step-reviewLong.light.png` |
| platform=web, step=reviewChanged | dark | `DeskAddConnector/platform-web__step-reviewChanged.dark.png` |
| platform=web, step=reviewChanged | light | `DeskAddConnector/platform-web__step-reviewChanged.light.png` |

## Shared components

- **DeskBotChat** (theme={{theme}}, platform={{platform}}, state=working, panel=settings, home={{home}})
- **ConnectorMark** (theme={{theme}}, of={{r.of}}, size=20)
- **ConnectorMark** (theme={{theme}}, of=url, size=20)
- **ConnectorMark** (theme={{theme}}, of={{step.of}}, size=28)

## Token

`--danger`, `--elevation-modal`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskBotChat**
- section role=“dialog” aria-modal=“true”
  - if `{{catalog}}`
    - button aria-label=“Close” type=“button”
      - svg
    - h2 “Add a connector”
    - p “Choose what Iris may use. Sign-ins stay on MacBook Pro.”
    - svg
    - input aria-label=“Search services” type=“search” placeholder=“Search services”
    - div role=“radiogroup” aria-label=“Kind of service”
      - each `{{catalog.kinds}}` as `k`
        - button role=“radio” aria-checked=“{{k.on}}” type=“button” “{{k.name}}”
    - each `{{catalog.groups}}` as `g`
      - section aria-label=“{{g.name}}”
        - h3 “{{g.name}}”
        - ul
          - each `{{g.rows}}` as `r`
            - li
              - component **ConnectorMark**
              - “{{r.name}}”
              - “{{r.sub}}”
              - if `{{r.another}}`
                - button aria-label=“Connect another account of {{r.name}}” type=“button” “Connect another account”
              - if `{{r.button}}`
                - button aria-label=“{{r.button}} {{r.name}}” type=“button” “{{r.button}}”
    - if `{{catalog.none}}`
      - p role=“status”
        - “No service called “{{catalog.typed}}””
        - “If it has an MCP server, you can add it by its address.”
    - button type=“button”
      - component **ConnectorMark**
      - “Add by URL”
      - “A service that is not listed, or one of your own”
      - svg
  - if `{{step}}`
    - if `{{step.way}}`
      - component **ConnectorMark**
      - each `{{dots}}` as `d`
      - svg
    - h2 “{{step.title}}”
    - p “{{step.lead}}”
    - if `{{step.code}}`
      - output aria-label=“Code for GitHub” “WDJB-MJHT”
      - if `{{step.code.copy}}`
        - button type=“button” “{{step.code.copy}}”
      - if `{{step.code.copy}}`
        - p
          - “Enter it at”
          - “github.com/login/device”
          - “, on any device.”
    - if `{{step.said}}`
      - “What Linear said”
      - pre “{{step.said}}”
    - if `{{step.address}}`
      - label “Server address”
      - input type=“url” placeholder=“https://”
      - if `{{step.address.trouble}}`
        - p role=“alert” “{{step.address.trouble}}”
      - “Signing in”
      - div role=“radiogroup”
        - each `{{step.ways}}` as `w`
          - button role=“radio” aria-checked=“{{w.on}}” type=“button” “{{w.name}}”
      - p “{{step.hint}}”
    - if `{{step.token}}`
      - label “Token”
      - input type=“password” placeholder=“Paste the token”
      - if `{{step.token.make}}`
        - a “Make one on GitHub”
      - p “{{step.token.help}}”
    - if `{{step.tools}}`
      - each `{{step.tools}}` as `g`
        - section aria-label=“{{g.label}}”
          - if `{{g.name}}`
            - h3 “{{g.name}}”
          - each `{{g.tools}}` as `t`
            - code “{{t.name}}”
            - if `{{t.about}}`
              - p “{{t.about}}”
            - if `{{t.was}}`
              - “Before”
              - “{{t.was}}”
              - “Now”
              - “{{t.now}}”
            - if `{{t.takes}}`
              - p “Takes {{t.takes}}”
            - if `{{t.cut}}`
              - p “{{t.cut}}”
              - button type=“button” “Show full text”
    - if `{{step.now}}`
      - p role=“status” “{{step.now}}”
    - if `{{step.help}}`
      - p “{{step.help}}”
    - footer
      - if `{{step.quiet}}`
        - button type=“button” “{{step.quiet}}”
      - button type=“button” “{{step.cancel}}”
      - if `{{step.button}}`
        - button type=“button”
          - if `{{step.button.spins}}`
            - svg
          - “{{step.button.text}}”
          - if `{{step.button.key}}` “⌘⏎”

## Copy

### Template

- “Close”
- “Add a connector”
- “Choose what Iris may use. Sign-ins stay on MacBook Pro.”
- “Search services”
- “Kind of service”
- “Connect another account of {{r.name}}”
- “Connect another account”
- “No service called “{{catalog.typed}}””
- “If it has an MCP server, you can add it by its address.”
- “Add by URL”
- “A service that is not listed, or one of your own”
- “Code for GitHub”
- “WDJB-MJHT”
- “Enter it at”
- “github.com/login/device”
- “, on any device.”
- “What Linear said”
- “Server address”
- “https://”
- “Signing in”
- “Token”
- “Paste the token”
- “Make one on GitHub”
- “Before”
- “Now”
- “Takes {{t.takes}}”
- “Show full text”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Connect”
- “GitHub”
- “Read code and issues, open pull requests”
- “Code”
- “Linear”
- “Find, write and update issues”
- “Planning”
- “Notion”
- “Read and write pages and databases”
- “Sentry”
- “Look into errors and settle them”
- “Operations”
- “Vercel”
- “Follow deployments and read their logs”
- “Cloudflare”
- “Look after Workers, domains and storage”
- “zio-314, only acme-app · used by Nova”
- “Turn on”
- “Payments wiki · used by Nova”
- “Payments”
- “Iris uses”
- “Services”
- “Already on MacBook Pro”
- “Figma”
- “All”
- “Linear is open in a new tab.”
- “Linear is open in your browser.”
- “The sign-in stays on MacBook Pro. Sigo’s servers never see it.”
- “Connect Linear”
- “Sign in there and choose what Iris may see. Sigo goes on by itself.”
- “Waiting for Linear…”
- “Open Linear again”
- “Linear is not connected”
- “Try again”
- “Connect GitHub”
- “Enter this code on GitHub to sign in.”
- “Copy”
- “Use a token instead”
- “Connect GitHub with a token”
- “For an organization that does not allow the Sigo app on GitHub.”
- “It stays on MacBook Pro. What the token may see, Iris may see.”
- “Use a code instead”
- “Find out for me”
- “Paste a token”
- “No sign-in”
- “https://wiki.acme.example/mcp”
- “Add by URL”
- “For a service with an MCP server, such as one your company runs.”
- “Sigo asks the server. If it wants you to sign in, its page opens in your browser.”
- “For a server that gave you a token.”
- “It stays on MacBook Pro and is sent only to this server.”
- “Search the pages of the wiki by words.”
- “query, limit”
- “Return the text of one page.”
- “Replace the text of a page.”
- “page, text”
- “Delete a page and everything below it.”
- “Let Iris use Acme wiki?”
- “These are its 4 tools, in the server’s own words. Iris asks you each time before it uses one.”
- “Tools”
- “If the server changes a tool, Iris stops using all of them until you have read the change.”
- “Allow 4 tools”
- “Nothing has come back yet”
- “If you closed the page, open it again. If you are done there, wait a moment.”
- “Connect another Linear account”
- “Iris uses one Linear account at a time. The new one takes the place of Payments, which stays on MacBook Pro.”
- “You are signed in.”
- “You can close the other tab.”
- “You can close the page in your browser.”
- “Saving it on MacBook Pro…”
- “Reconnect Linear”
- “Sign in as Payments again. Every Bot that uses it goes on by itself.”
- “The sign-in was cancelled. Nothing was changed.”
- “Linear did not finish the sign-in. Nothing was changed. If it happens again, try later.”
- “temporarily_unavailable: Sign-in is under maintenance.”
- “MacBook Pro could not be reached to save the sign-in. Nothing was changed. Wake it, then try again.”
- “Sigo on this computer did not answer, so the sign-in was not saved. Nothing was changed.”
- “Copy and open GitHub”
- “Copied”
- “Waiting for GitHub…”
- “The code works for 15 minutes.”
- “Open GitHub again”
- “The code was not entered in time. Nothing was changed.”
- “Get a new code”
- “Choose repositories on GitHub”
- “You are signed in as zio-314, but Iris can see only public repositories. Install Sigo’s app on GitHub and choose more. Sigo goes on by itself.”
- “You can also do this later: Choose repositories… is in the menu of the connection.”
- “Not now”
- “Choose repositories”
- “GitHub did not accept this token. Check that it has not expired, or make a new one.”
- “Only for a server that everyone in your network may use.”
- “Connecting…”
- “https://wiki.acme.exmple/mcp”
- “Nothing answers at this address. Check the spelling, and that MacBook Pro can reach it.”
- “https://wiki.acme.example”
- “This is a web page, not an MCP server. Its address often ends in /mcp.”
- “The server does not say how to sign in. Paste a token from the people who run it.”
- “npx -y @acme/wiki-mcp”
- “This is a command. Sigo connects only to a server with an address that starts with https://.”
- “All 10 places are taken”
- “Your Pro plan has room for 10 servers added by URL. Disconnect one you no longer use, or compare plans. Services from the list do not count.”
- “Compare plans”
- “Open Connectors”
- “Replace the text of a page. The text is Markdown. Headings become entries of the table of contents, links to other pages are checked, and pictures are copied to the store of the wiki.”
- “Cut here. 1,240 more characters”
- “Show the full text to allow these tools.”
- “Acme wiki changed its tools”
- “Iris can’t use it until you allow the change. The words are the server’s own.”
- “Turn off for Iris”
- “Changed”
- “page, text, notify”
- “Replace the text of a page and email everyone who follows it.”
- “New”
- “Send a link to a page to someone by email.”
- “page, address”
- “Removed”
- “The other 2 are as you allowed them. Iris asks you each time before it uses one.”
- “Allow the change”
- “wide catalog”
- “Cancel”
