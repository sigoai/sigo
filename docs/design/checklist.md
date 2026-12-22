# Experience checklist

One page, for every board. Answer it **before** you draw, and again before you hand the board over. An answer is a yes with the board state that shows it, or a reason why it does not apply. "No" means the board is not done.

[Principles](./principles.md) say what we aim for, [rules](./rules/README.md) say what holds for a topic, and this page catches what both miss: a screen can follow every rule and still leave someone stuck.

## 1. The next step

- [ ] Which step of the main line does this screen serve: hand it off, it runs, answer, look at the result, next?
- [ ] Can someone who has never seen it say within three seconds what to do first? There is one filled button at most.
- [ ] After they do it, does the screen lead on by itself, or do they have to look for the next thing?
- [ ] Is there a step, a click or a choice that Sigo could take over?

## 2. Mistakes

- [ ] What is the worst thing one wrong press can do here? Is it shown in full before the press?
- [ ] Can it be taken back? If not, does it need a deliberate press: no single key, no swipe, not the default?
- [ ] When something moves into the place of what was just pressed, is a second press harmless?
- [ ] Is anything a person decides on cut off, shortened or only in a tooltip?

## 3. Every state is drawn

- [ ] Empty, and the very first time: nothing installed, nothing connected, not signed in
- [ ] Loading, and loading for too long
- [ ] Failed: it says what happened in the person's words, and the button fixes it. No internal names (`core`, `socket`), no command to run
- [ ] Offline, asleep, and back again. What they typed is still there
- [ ] Answered or changed on another device while they look at it
- [ ] A lot and long: 30 rows, a 60-character name, Chinese text, a narrow window, the largest text size on the phone

## 4. Keys and access

- [ ] Can it be done with the keyboard alone, and is it always visible what the next key will act on?
- [ ] Does each shortcut mean one thing on this screen and the same thing everywhere else?
- [ ] Does anything rest on color alone? Is an icon without a word understood without its tooltip?
- [ ] Phone: every target is at least 44pt (iOS) or 48dp (Android), and what is used most is in reach of the thumb

## 5. It is one product

- [ ] The same thing has the same name, color and place as on the screens before and after it. Open them side by side
- [ ] Numbers, names, times and codes agree across those screens: a badge matches its list, both ends of a pairing show one code
- [ ] Words come from the [glossary](../../GLOSSARY.md) and the rules page of the topic
- [ ] Light and dark were both looked at, not only rendered
- [ ] What moves, and from where to where, is written down if it carries meaning

## How to hand it over

Put this in the pull request or the reply, with only the lines that were not a plain yes:

```text
Checklist: docs/design/checklist.md, boards <names>
- 2.2 cannot be undone: approval needs a click or Command-Return, state `guardrail`
- 3.5 not drawn: <reason>
```
