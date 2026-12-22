---
id: 0175
title: "The official site home page: the product is the picture, on the brand's near-black, and it tells the main line"
group: Official site (draft 2026-12-23)
date: 2026-12-23
---

# 0175 The official site home page: the product is the picture, on the brand's near-black, and it tells the main line

> 2026-12-23, drafted with the first boards. The owner chose the direction (a restrained tool look, the real product as the main picture, halftone dots as the only decoration) and has not yet reviewed the rendered boards. Open points are listed at the end.

## Background

Sigo had no home page. `/` on the Web app is My computers and sends a visitor to sign in. The positioning is settled ([ADR-0055](../../adr/0055-ai-workbench-positioning.md)): an AI workbench, where agents run in real terminals on your own computers and you answer them from the Desktop app or a phone. A visitor has to see that within a few seconds, and has to see it is not one more chat window.

## Decision

Boards: [`WebHome`](../WebHome.dc.html) (1440 wide) and [`WebHomePhone`](../WebHomePhone.dc.html) (390 wide). `WebHomePhone` imports `WebHome`, so the copy has one source.

### The look

- **The page is the product's own surface.** `surface-canvas` under everything, cards on `surface-card`, what floats on `surface-popover` ([0171](./0171-dark-raised-surfaces-and-brand-black.md)). Dark and light are both drawn; the page follows the visitor's system setting.
- **The picture is the product.** The hero shows the Desktop workbench and a phone lock screen. Both are the product boards themselves (`MainOverview`, `IOSLockScreen`), imported, not redrawn. The four small pictures in "How it works" use the product's own parts and words (`RequestCard` is imported).
- **One decoration: dots.** A grid of dots fades out behind the hero, the terminal cells the mark is made of ([0042](./0042-brand-mark-halftone-s.md)). No gradient glow, no sparkle icons, no chat bubbles, no illustration.
- **One moment of color.** The nebula mark stands above the headline and above the closing call, in dark only. In light the mark is black, as 0042 asks. The mark in the navigation is the small version. All three are the new component board [`BrandMark`](../BrandMark.dc.html).
- **One filled button on a screen**, in the neutral primary color ([0170](./0170-one-primary-button-color.md)). The accent is not used for buttons. Status colors appear only inside the product pictures, each with its words.
- **Type.** Inter for text, JetBrains Mono for labels, step numbers and terminal lines. The page adds a display scale that the app does not have: 64/68 for the headline (38/42 on a phone), 44/48 for section titles (30/34), 22/28 for card titles, 18/28 for lead text. These sizes are for the official site only.
- **Radii** come from the existing tiers. The phone in the hero is drawn with `radius-bubble`, squarer than a real phone, so the page needs no new tier.

### What the page says, top to bottom

1. **Navigation**: mark and wordmark, `How it works`, `Security`, `GitHub`, `Sign in`, and `Download` for a Mac visitor. The first two jump within the page.
2. **Hero**: the label `AI workbench for coding agents`, the headline `Run agents on your computers. Answer them from anywhere.`, one sentence that names real terminals and your own computers, the buttons, then the picture.
3. **Agents**: Claude Code, Codex, Antigravity, and anything that runs in a terminal. Names as text, no logos.
4. **How it works** is the main line ([0169](./0169-one-main-line-and-home.md)), in its own words: `Hand it off`, `It runs on your computers`, `Answer when called`, `Look at the result`. The last card carries "next".
5. **Security**: six plain facts in one ruled grid: real terminals, computers you own, end-to-end encrypted, devices you can revoke, self-host, open source.
6. **Closing call**: the mark, `Hand off the first one.`, the same button as the hero, and the other platforms as links.
7. **Footer**: wordmark and four links.

### The first button depends on who reads

| Reader                                    | Filled button          | Beside it              | Line under it                                            |
| ----------------------------------------- | ---------------------- | ---------------------- | -------------------------------------------------------- |
| Mac (`visitor=mac`)                       | `Download for Mac`     | `Get the phone app`    | For Mac with Apple Silicon. Also on iPhone and Android   |
| Other desktop (`visitor=other`)           | `Get the phone app`    | `Add a Linux computer` | Says that Sigo Desktop is for Mac, and what Linux can do |
| iPhone (`WebHomePhone`, `store=ios`)      | `Get Sigo for iPhone`  | `See how it works`     | Sigo Desktop is for Mac; open sigo.sh there              |
| Android (`WebHomePhone`, `store=android`) | `Get Sigo for Android` | `See how it works`     | The same                                                 |

`Get the phone app` jumps to the closing call, where iPhone and Android are links. Nobody is offered a download that does not run on the device they hold.

### What moves

The hero picture is the only thing that moves, once, when it comes into view, and it loops only on hover or focus:

1. The focused pane on the Mac shows the agent's question; the phone lights up with the same question (the frame the boards draw).
2. A tap on the first answer on the phone.
3. The pane on the Mac goes from `Needs you` to `In progress`, and its red dot in the sidebar leaves.
4. The pane ends on `Done`.

With reduced motion the picture stays on frame 1. Frames 2 to 4 are not drawn yet.

## Why

- A visitor trusts a tool they can see. Showing the workbench itself answers "what is it" faster than a sentence, and it cannot promise something the product does not do.
- Violet glow and sparkles are how every AI product looks now. Sigo's claim is the opposite: real terminals, your own machines. The restrained look says so.
- An editor in the hero would read as an IDE replacement, which ADR-0055 rules out. The hero shows terminals and summary cards.
- Telling the main line on the home page means the page and the app teach the same five words.

## Rejected

- A light, editorial page with illustrations: it stands apart from the dark terminal product, and screenshots look pasted in.
- A retro terminal or ASCII look: it reads as one more terminal tool and hides the workbench and the phone.
- Agent logos in a row: the names say the same, without borrowing other brands.
- A pricing section: plans are not settled for the site.

## Open

- Where the page lives (its own app, or a signed-out `/` of `apps/web`) and the real download and store addresses. The boards use placeholders.
- Whether the iPhone and Android apps are public when the page goes live. If one is not, its link and the `Also on` line change.
- Privacy and terms links in the footer, once those pages exist.
- Frames 2 to 4 of the hero motion.
