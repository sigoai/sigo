---
id: 0175
title: "The official site home page: dark tiles, a night sky of stars, the product as the picture, and it tells the main line"
group: Official site (draft 2026-12-23)
date: 2026-12-23
---

# 0175 The official site home page: dark tiles, a night sky of stars, the product as the picture, and it tells the main line

> Superseded by [0274](./0274-the-official-site-is-one-quiet-screen.md) (2027-01-02): one quiet screen on the ground of the theme, with a star field that plays.

> 2026-12-23, drafted with the boards. The first draft was a restrained page: one column, a faint dot grid, the nebula mark as the only color. The owner asked the same day for a bolder page with more of a technology feel and named the Rex page of Superlogical as the kind of thing meant. The second draft answered with a field of halftone dots in the nebula colors; the owner found the dots too colorful and too regular, and asked for a starry sky and the Milky Way. The third draft drew that sky. On 2026-12-29 the owner looked at its rendered boards, asked whether the page was too complex, and agreed to cut it from seven parts to five. This is the fourth draft; the owner accepted its rendered boards the same day. Open points are listed at the end.

## Background

Sigo had no home page. `/` on the Web app is My computers and sends a visitor to sign in. The positioning is settled ([ADR-0055](../../adr/0055-ai-workbench-positioning.md)): an AI workbench, where agents run in real terminals on your own computers and you answer them from the Desktop app or a phone. A visitor has to see that within a few seconds, and has to see it is not one more chat window.

## Decision

Boards: [`WebHome`](../WebHome.dc.html) (1440 wide) and [`WebHomePhone`](../WebHomePhone.dc.html) (390 wide). `WebHomePhone` imports `WebHome`, so the copy has one source.

### The look

- **The page is made of tiles.** Every section is a tile with `radius-bubble`, 8px from the next and from the edge of the window, on `surface-ground`.
- **Three tiles are dark in both themes**: the hero, "Your computers" and the closing call. They carry the color and the product pictures. The tiles between them follow the theme (`surface-card`), so a light page is light tiles between dark ones.
- **The sky is the decoration.** The new board [`BrandField`](../BrandField.dc.html) draws a night sky: white stars of a few sizes, each a crisp point, scattered and never on a grid. It stays clean: no dim gray stars, no fog, no rings of light, no clumps, and the band thins out evenly to both sides. In the hero the Milky Way rises from behind the product window, through the gap between the headline and the lead text. In the closing call the stars gather into the S of the mark, far larger than its tile, like a spiral galaxy. It is black and white, the mark's first version ([0042](./0042-brand-mark-halftone-s.md)); the nebula colors are not used on the page. A night sky needs a dark ground, which is why these tiles stay dark. No color gradient, no glow behind buttons, no sparkle icons, no chat bubbles.
- **The picture is the product.** The hero shows the Desktop workbench and a phone lock screen. These are the product boards themselves (`MainCards`, `IOSLockScreen`), imported, not redrawn. The three step pictures use the product's own parts and words (`RequestCard` is imported).
- **Type is large.** Inter for text, JetBrains Mono for labels, step numbers and commands. The display scale, for the official site only: 96/92 for the headline and the closing call (46/46 and 52/50 on a phone), 56/58 for the section titles (36/38), 32/36 for step titles (26/30), 18/28 for lead text. A headline is two sentences; the second one is in `fg-subtle`.
- **One filled button on a screen**, in the neutral primary color ([0170](./0170-one-primary-button-color.md)). The accent is not used for buttons. Status colors appear with their words, in the product pictures only.
- **The mark** in the navigation is the small version, from the new component board [`BrandMark`](../BrandMark.dc.html).
- **Radii** come from the existing tiers. The phone in the hero is drawn with `radius-bubble`, squarer than a real phone, so the page needs no new tier.

### What the page says, top to bottom

Five parts, and each thing is said once.

1. **Hero** (dark tile): navigation, the label `AI workbench for coding agents`, the headline `Run agents on your computers. Answer them from anywhere.`, one sentence that names real terminals and your own computers, the buttons, then the workbench and the phone side by side, cut by the bottom of the tile. The phone never covers a terminal.
2. **Agents**, one line in mono: Claude Code, Codex, Antigravity, anything that runs in a terminal. Names as text, no logos.
3. **How it works**: `One thing waits for you. Everything else keeps running.`, then three tiles: `Hand it off`, `Answer when called`, `Look at the result`. They are the main line ([0169](./0169-one-main-line-and-home.md)) without `It runs on your computers`, which the hero and the next part already say. The last one carries "next".
4. **Your computers** (dark tile): `Your computers. Your code.` On the left the two `sigo` commands that add a computer: `sigo login`, which offers to link it, and `sigo daemon install`, which keeps it reachable. On the right three facts: end-to-end encrypted, devices you can revoke, open source and self-host.
5. **Closing call** (dark tile): `Hand off the first one.`, the same button as the hero, and the other platforms as links. The footer has the wordmark and four links.

### The first button depends on who reads

| Reader                                    | Filled button          | Beside it              | Line under it                                            |
| ----------------------------------------- | ---------------------- | ---------------------- | -------------------------------------------------------- |
| Mac (`visitor=mac`)                       | `Download for Mac`     | `Get the phone app`    | For Mac with Apple Silicon. Also on iPhone and Android   |
| Other desktop (`visitor=other`)           | `Get the phone app`    | `Add a Linux computer` | Says that Sigo Desktop is for Mac, and what Linux can do |
| iPhone (`WebHomePhone`, `store=ios`)      | `Get Sigo for iPhone`  | `See how it works`     | Sigo Desktop is for Mac; open sigo.sh there              |
| Android (`WebHomePhone`, `store=android`) | `Get Sigo for Android` | `See how it works`     | The same                                                 |

`Get the phone app` jumps to the closing call, where iPhone and Android are links. `Add a Linux computer` jumps to "Your computers". Nobody is offered a download that does not run on the device they hold.

### What moves

- **The sky** turns: the stars drift a few pixels a minute along the band, and a few of the large ones twinkle, slowly. Nothing flashes, and text stays readable over it.
- **The hero picture** plays once when it comes into view, and again only on hover or focus:
  1. The focused pane on the Mac shows the agent's question; the phone lights up with the same question (the frame the boards draw).
  2. A tap on the first answer on the phone.
  3. The pane on the Mac goes from `Needs you` to `In progress`, and its red dot in the sidebar leaves.
  4. The pane ends on `Done`.

With reduced motion nothing moves and the hero stays on frame 1. Frames 2 to 4 are not drawn yet.

## Why

- A visitor trusts a tool they can see. Showing the workbench itself answers "what is it" faster than a sentence, and it cannot promise something the product does not do.
- The first draft was correct and quiet, and a quiet page does not get a second look. The night sky gives the page depth and a face of its own: the mark is a circle of dots with arms like a galaxy, and here it is one.
- Many agents on many computers, and you look up only when one calls: a sky of small lights with a few bright ones says that without a diagram.
- Stars, not a color gradient: a gradient with a glow is how every AI product looks now. Black and white is the mark's first version and sits with every status color in the product pictures.
- An editor in the hero would read as an IDE replacement, which ADR-0055 rules out. The hero shows terminals and summary cards.
- The page tells the main line in the words the app uses, so what a visitor learns here still holds in the app. It leaves one step out: a visitor has to understand the product first (P1, P3), and the app teaches the rest.
- The third draft said "an agent asks, you answer", "on your own computers" and "real terminals" four times each. A shorter page that says each once is read to the end.
- Real commands in "Your computers" say "your own machines" more plainly than a diagram could.

## Rejected

- The third draft's large "How it works" tile with a tilted, cropped Chat and three counts: enlarged chat text does not show the product, and it reads as one more chat window.
- Six equal security tiles: nothing stood out, and three of them repeated the hero.
- Only the hero and a button: the product touches code and terminals, so the security facts have to be answered before the download.
- The restrained first draft, for the reason above.
- The second draft's halftone dots in the nebula colors, on a grid: the owner found them too colorful and too regular.
- A photographic or smooth-gradient wallpaper behind the product: bold, but it belongs to nobody.
- A light, editorial page with illustrations: it stands apart from the dark terminal product, and screenshots look pasted in.
- A retro terminal or ASCII look: it reads as one more terminal tool and hides the workbench and the phone.
- Agent logos in a row: the names say the same, without borrowing other brands.
- A pricing section: plans are not settled for the site.

## Open

- Where the page lives (its own app, or a signed-out `/` of `apps/web`) and the real download and store addresses. The boards use placeholders.
- Whether the iPhone and Android apps are public when the page goes live. If one is not, its link and the `Also on` line change.
- Privacy and terms links in the footer, once those pages exist.
- Frames 2 to 4 of the hero motion.
- An Android visitor sees the iPhone lock screen in the hero; there is no Android lock screen board to import yet.
