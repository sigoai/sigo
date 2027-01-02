---
id: 0274
title: "The official site is one quiet screen, and the star field plays"
group: Official site (decided 2027-01-02)
date: 2027-01-02
---

# 0274 The official site is one quiet screen, and the star field plays

> 2027-01-02, decided by the owner over four drafts. They asked for a minimal page with a lot of empty space; found the first draft, a quiet long page, not inventive enough; liked a draft that asked its visitor three questions while the stars gathered into the mark; and then asked for the words to stand still in their last state and the stars to play by themselves, in finer grains.

Supersedes [0175](./0175-official-site-home-page.md): the dark tiles, the sky on dark ground only, the phone in the hero, the strip of agents, the three step tiles, the security tile and the closing call are gone.

## Decision

Boards: [`WebHome`](../WebHome.dc.html), and [`WebHomePhone`](../WebHomePhone.dc.html), which imports it at 390. The star field is the component board [`BrandField`](../BrandField.dc.html).

### The page

- **The first screen is the page.** The words stand at the bottom left, the stars have the other half, and the rest is empty. Below it there is one picture of the workbench and one row of links, and nothing else.
- **The largest words say what Sigo does**: `Run agents on your computers. Answer them from anywhere.` Three short lines follow: real terminals, answering from the phone, encryption.
- **It follows the theme of the system**, on `surface-canvas`. There are no tiles, no cards and no second ground.
- **The menu has two links**, `GitHub` and `Sign in`. The download is the one filled button, so the menu does not repeat it.
- **Only a link inside a sentence is underlined**, with a thin line in `fg-subtle` that takes the color of the text on hover: color alone would not tell it from the words around it. Links that stand alone, in the menu and the footer, are `fg-muted` and turn to `fg` on hover.

### The button depends on who reads

| Reader                          | Filled button          | Beside it         | Line under it                                                          |
| ------------------------------- | ---------------------- | ----------------- | ---------------------------------------------------------------------- |
| Mac (`visitor=mac`)             | `Download for Mac`     |                   | For Mac with Apple Silicon. Also on iPhone and Android, as links       |
| Other desktop (`visitor=other`) | `Add a Linux computer` | `Open in browser` | Sigo Desktop is for Mac with Apple Silicon. Also on iPhone and Android |
| iPhone and iPad (`visitor=ios`) | `Get Sigo for iPhone`  |                   | For the Mac app, open sigo.sh on your Mac                              |
| Android (`visitor=android`)     | `Get Sigo for Android` |                   | The same                                                               |

Nobody is offered a download that does not run on the device they hold.

### The star field

It is one loop of 21 seconds that tells the main line ([0169](./0169-one-main-line-and-home.md)) without a word of explanation:

1. Fine grains drift in one loose band, with knots, like the Milky Way.
2. One star turns `status-attention` and sends out thin rings: `Needs you`.
3. It is answered. It takes the color of the text, says `Working`, and a ring spreads from it. Grains leave as the ring reaches them and fly in a shallow arc to their place in the mark ([0042](./0042-brand-mark-halftone-s.md)).
4. Three calls make the top of the S, its bottom, and the ring around it, which closes clockwise.
5. The finished mark rests, one light passes over it, and the words under it are `Nothing needs you`. Then it drifts apart.

Rules for it:

- The red of a call is the only color. Every dot of the mark is made of grains, never one solid disc.
- It is drawn in its own box. No grain crosses the menu or the words.
- A button pauses and plays it, 44 by 44, because it moves for longer than five seconds. It also stops while it is scrolled out of view.
- With reduced motion it rests on the finished mark, and the button can still play it. Without JavaScript the finished mark stands there as a picture.
- It is decoration for a screen reader. The words of the page say everything it says.

### Widths

- From 700px the words are on the left, at most 48% of the page, and the stars on the right. This holds for a tablet and a phone on its side.
- Below 700px the stars stand between the menu and the words, and give up their height first: at 390 by 664 the whole button is on the first screen.
- From 1920px the content keeps to 1760px in the middle, and the headline grows up to 104px.

## Why

- What Sigo gives is that you need not watch. An almost empty page that calls once, is answered and comes to rest shows that; a list of features cannot.
- The mark is a circle of dots, and agents are many small lights of which one calls. The field makes both the same picture, so the page has a face that no other product can use.
- The empty space makes the download easy to find: there is one filled button and little to read before it.
- The picture of the workbench stays, under the first screen, because a visitor trusts a tool they can see.

## Rejected

- Asking the visitor three questions before the page is complete: it hides the download and the facts behind clicks. The stars tell the same story without asking for anything.
- `Nothing needs you.` as the headline: it says nothing about the product to someone new, and contradicts the star that calls.
- Large solid dots that fly into the mark: coarse, and the flight is hard to follow.
- Commands to add a computer on the page: they are in the README, where `Add a Linux computer` leads.

## Open

- At 320 by 568 the button is cut by about 20px on the first screen, and on a phone on its side it is below it.
- Whether the iPhone and Android apps are public when the page goes live. If one is not, its link and its line change.
- Privacy and terms links in the footer, once those pages exist.
