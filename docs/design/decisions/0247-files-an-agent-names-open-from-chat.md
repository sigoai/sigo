---
id: 0247
title: "A file an agent names opens from the text of a chat"
group: Chat (decided 2026-12-30)
date: 2026-12-30
---

# 0247 A file an agent names opens from the text of a chat

A reply often ends with a path, and the owner had to copy it to see the file.
The owner picked the quiet underline over one that shows only under the pointer,
so what can be opened is seen without trying.

- A path in the text of a reply keeps the look of code and has the underline of a
  link. Other code has none. A press opens the file in the peek of Files; a folder
  of this computer opens in Finder.
- A right click has `Peek`, `Open in default app`, `Reveal in Finder` and
  `Copy path`. On another computer only `Peek` and `Copy path` are left, because
  the apps here cannot reach the file.
- A relative path starts at the folder the agent works in. A name that stands
  alone belongs to the folder of the last whole path before it in the same reply.
  Nobody checks first whether the file exists; the peek says when it does not.
- A web page or an email address opens outside Sigo, also when the agent writes the
  address as code: a server it started is often named that way.
- `Open in editor` in Files and in the peek is called `Open in default app` now:
  that is what it always did, for pictures too.

Desktop only. See [ChatBlocks](../ChatBlocks.dc.html), states `files` and
`files-remote`.
