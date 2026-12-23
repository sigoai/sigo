---
id: 0175
title: "The official site home page: dark tiles, a night sky of stars, the product as the picture, and it tells the main line"
group: Official site (draft 2026-12-23)
date: 2026-12-23
---

# 0175 The official site home page: dark tiles, a night sky of stars, the product as the picture, and it tells the main line

> 2026-12-23, drafted with the boards. The first draft was a restrained page: one column, a faint dot grid, the nebula mark as the only color. The owner asked the same day for a bolder page with more of a technology feel and named the Rex page of Superlogical as the kind of thing meant. The second draft answered with a field of halftone dots in the nebula colors; the owner found the dots too colorful and too regular, and asked for a starry sky and the Milky Way. This is the third draft. The owner has not yet reviewed its rendered boards. Open points are listed at the end.

## Background

Sigo had no home page. `/` on the Web app is My computers and sends a visitor to sign in. The positioning is settled ([ADR-0055](../../adr/0055-ai-workbench-positioning.md)): an AI workbench, where agents run in real terminals on your own computers and you answer them from the Desktop app or a phone. A visitor has to see that within a few seconds, and has to see it is not one more chat window.

## Decision

Boards: [`WebHome`](../WebHome.dc.html) (1440 wide) and [`WebHomePhone`](../WebHomePhone.dc.html) (390 wide). `WebHomePhone` imports `WebHome`, so the copy has one source.

### The look

- **The page is made of tiles.** Every section is a tile with `radius-bubble`, 8px from the next and from the edge of the window, on `surface-ground`.
- **Four tiles are dark in both themes**: the hero, "How it works", "Add a computer" and the closing call. They carry the color and the product pictures. The tiles between them follow the theme (`surface-card`), so a light page is light tiles between dark ones.
- **The sky is the decoration.** The new board [`BrandField`](../BrandField.dc.html) draws a night sky: white stars of a few sizes, each a crisp point, scattered and never on a grid. It stays clean: no dim gray stars, no fog, no rings of light, no clumps, and the band thins out evenly to both sides. In the hero the Milky Way rises from behind the product window, through the gap between the headline and the lead text. In the closing call the stars gather into the S of the mark, far larger than its tile, like a spiral galaxy. It is black and white, the mark's first version ([0042](./0042-brand-mark-halftone-s.md)); the nebula colors are not used on the page. A night sky needs a dark ground, which is why these tiles stay dark. No color gradient, no glow behind buttons, no sparkle icons, no chat bubbles.
- **The picture is the product.** The hero shows the Desktop workbench and a phone lock screen; "How it works" shows Home, tilted and cut by the tile. These are the product boards themselves (`MainOverview`, `IOSLockScreen`, `DeskHome`), imported, not redrawn. The four step pictures use the product's own parts and words (`RequestCard` is imported).
- **Type is large.** Inter for text, JetBrains Mono for labels, step numbers, counts and commands. The display scale, for the official site only: 96/92 for the headline and the closing call (46/46 and 52/50 on a phone), 72/72 for "How it works" (44/44), 56/58 for the other section titles (36/38), 32/36 for step titles (26/30), 18/28 for lead text. A headline is two sentences; the second one is in `fg-subtle`.
- **One filled button on a screen**, in the neutral primary color ([0170](./0170-one-primary-button-color.md)). The accent is not used for buttons. Status colors appear with their words: in the product pictures and in the three counts.
- **The mark** in the navigation is the small version, from the new component board [`BrandMark`](../BrandMark.dc.html).
- **Radii** come from the existing tiers. The phone in the hero is drawn with `radius-bubble`, squarer than a real phone, so the page needs no new tier.

### What the page says, top to bottom

1. **Hero** (dark tile): navigation, the label `AI workbench for coding agents`, the headline `Run agents on your computers. Answer them from anywhere.`, one sentence that names real terminals and your own computers, the buttons, then the workbench and the phone, cut by the bottom of the tile.
2. **Agents**, one line in mono: Claude Code, Codex, Antigravity, anything that runs in a terminal. Names as text, no logos.
3. **How it works** (dark tile): `Hand it off. Answer when called.`, the sentence about the one thing that waits, and three counts (`Needs you`, `In progress`, `Done today`) that match the phone in the hero. Then four tiles, the main line ([0169](./0169-one-main-line-and-home.md)) in its own words: `Hand it off`, `It runs on your computers`, `Answer when called`, `Look at the result`. The last one carries "next".
4. **Add a computer** (dark tile): `Any machine becomes one of yours.` and the four `sigo` commands that do it.
5. **Security**: six plain facts, one tile each: real terminals, computers you own, end-to-end encrypted, devices you can revoke, self-host, open source.
6. **Closing call** (dark tile): `Hand off the first one.`, the same button as the hero, and the other platforms as links.
7. **Footer**: wordmark and four links.

### The first button depends on who reads

| Reader                                    | Filled button          | Beside it              | Line under it                                            |
| ----------------------------------------- | ---------------------- | ---------------------- | -------------------------------------------------------- |
| Mac (`visitor=mac`)                       | `Download for Mac`     | `Get the phone app`    | For Mac with Apple Silicon. Also on iPhone and Android   |
| Other desktop (`visitor=other`)           | `Get the phone app`    | `Add a Linux computer` | Says that Sigo Desktop is for Mac, and what Linux can do |
| iPhone (`WebHomePhone`, `store=ios`)      | `Get Sigo for iPhone`  | `See how it works`     | Sigo Desktop is for Mac; open sigo.sh there              |
| Android (`WebHomePhone`, `store=android`) | `Get Sigo for Android` | `See how it works`     | The same                                                 |

`Get the phone app` jumps to the closing call, where iPhone and Android are links. `Add a Linux computer` jumps to "Add a computer". Nobody is offered a download that does not run on the device they hold.

### What moves

- **The sky** turns: the stars drift a few pixels a minute along the band, and a few of the large ones twinkle, slowly. Nothing flashes, and text stays readable over it.
- **The hero picture** plays once when it comes into view, and again only on hover or focus:
  1. The focused pane on the Mac shows the agent's question; the phone lights up with the same question (the frame the boards draw).
  2. A tap on the first answer on the phone.
  3. The pane on the Mac goes from `Needs you` to `In progress`, and its red dot in the sidebar leaves.
  4. The pane ends on `Done`.
- **Home in "How it works"** drifts a few pixels with the scroll.

With reduced motion nothing moves and the hero stays on frame 1. Frames 2 to 4 are not drawn yet.

## Why

- A visitor trusts a tool they can see. Showing the workbench itself answers "what is it" faster than a sentence, and it cannot promise something the product does not do.
- The first draft was correct and quiet, and a quiet page does not get a second look. The night sky gives the page depth and a face of its own: the mark is a circle of dots with arms like a galaxy, and here it is one.
- Many agents on many computers, and you look up only when one calls: a sky of small lights with a few bright ones says that without a diagram.
- Stars, not a color gradient: a gradient with a glow is how every AI product looks now. Black and white is the mark's first version and sits with every status color in the product pictures.
- An editor in the hero would read as an IDE replacement, which ADR-0055 rules out. The hero shows terminals and summary cards.
- Telling the main line on the home page means the page and the app teach the same five words.
- Real commands in "Add a computer" say "your own machines" more plainly than a diagram could.

## Rejected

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
