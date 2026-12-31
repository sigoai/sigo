//! Links under the pointer of one pane: the underline while Command is held, and `Cmd+click`
//! (NT-05, DP-083, DP-084).
//!
//! Command belongs to Sigo, so a link opens also in a program that takes the mouse, as Claude Code
//! does. Every word with a dot looks like a file, so a file is underlined only once its computer
//! says that it exists.

use crate::{DetectedLink, GridPoint, KeyMods, LinkTarget, TerminalPane};

/// Whether a click with `mods` opens what is under the pointer. `Ctrl+click` is a right click.
#[must_use]
pub const fn opens_links(mods: KeyMods) -> bool {
    mods.contains(KeyMods::SUPER) && !mods.contains(KeyMods::CTRL)
}

/// What is known about the file under the pointer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FileCheck {
    Asked,
    Found,
    Missing,
    /// Its computer could not be asked. A click still opens File Peek, which says why.
    Unanswered,
}

/// The left press that is down.
#[derive(Debug, Default, PartialEq, Eq)]
enum LinkPress {
    /// No press, or one that is not on a link.
    #[default]
    None,
    /// Only the target counts: output can move the link to another row before the release.
    Held(LinkTarget),
    /// The pointer left the link, so the release opens nothing.
    Left,
}

/// What the pointer shows after [`LinkPointer::hover`].
#[derive(Debug, Default, PartialEq, Eq)]
pub struct LinkHover {
    pub link: Option<DetectedLink>,
    /// The file to ask for before its link is shown.
    pub ask: Option<LinkTarget>,
}

#[derive(Debug, Default)]
pub struct LinkPointer {
    press: LinkPress,
    checked: Option<(LinkTarget, FileCheck)>,
}

impl LinkPointer {
    /// The link to show at `at`. Without Command only a web link shows, and only where the program
    /// leaves the mouse to Sigo.
    #[must_use]
    pub fn hover(&mut self, pane: &TerminalPane, at: GridPoint, mods: KeyMods) -> LinkHover {
        let opens = opens_links(mods);
        if !opens && !mods.contains(KeyMods::SHIFT) && pane.program_tracks_mouse() {
            return LinkHover::default();
        }
        self.show(pane.link_at(at.col, at.row), opens)
    }

    fn show(&mut self, link: Option<DetectedLink>, opens: bool) -> LinkHover {
        let Some(link) = link else {
            self.checked = None;
            return LinkHover::default();
        };
        if matches!(link.target, LinkTarget::ExternalUrl(_)) {
            return LinkHover {
                link: Some(link),
                ask: None,
            };
        }
        if !opens {
            return LinkHover::default();
        }
        match self.check(&link.target) {
            Some(FileCheck::Found) => LinkHover {
                link: Some(link),
                ask: None,
            },
            Some(_) => LinkHover::default(),
            None => {
                self.checked = Some((link.target.clone(), FileCheck::Asked));
                LinkHover {
                    link: None,
                    ask: Some(link.target),
                }
            }
        }
    }

    fn check(&self, target: &LinkTarget) -> Option<FileCheck> {
        self.checked
            .as_ref()
            .filter(|(checked, _)| checked == target)
            .map(|(_, check)| *check)
    }

    /// Notes what the computer said about `target`. Returns whether the pointer still waits for it.
    pub fn answered(&mut self, target: &LinkTarget, found: Option<bool>) -> bool {
        match &mut self.checked {
            Some((checked, check)) if checked == target => {
                *check = match found {
                    Some(true) => FileCheck::Found,
                    Some(false) => FileCheck::Missing,
                    None => FileCheck::Unanswered,
                };
                true
            }
            _ => false,
        }
    }

    /// Takes a left press on `link`. Returns `false` when the press is not for a link.
    pub fn press(&mut self, link: Option<DetectedLink>) -> bool {
        self.press = match link {
            Some(link) if self.check(&link.target) != Some(FileCheck::Missing) => {
                LinkPress::Held(link.target)
            }
            _ => LinkPress::None,
        };
        self.press != LinkPress::None
    }

    /// Whether the press that is down began on a link, so that nothing else may see it.
    #[must_use]
    pub fn pressed(&self) -> bool {
        self.press != LinkPress::None
    }

    pub fn drag(&mut self, over: Option<&DetectedLink>) {
        if matches!(&self.press, LinkPress::Held(target) if over.map(|link| &link.target) != Some(target))
        {
            self.press = LinkPress::Left;
        }
    }

    /// Ends the press. Returns what to open.
    pub fn release(&mut self, over: Option<&DetectedLink>) -> Option<LinkTarget> {
        match std::mem::take(&mut self.press) {
            LinkPress::Held(target) if over.map(|link| &link.target) == Some(&target) => {
                Some(target)
            }
            _ => None,
        }
    }

    /// The pointer left the pane. A press that is down stays, as its release still comes.
    pub fn leave(&mut self) {
        self.checked = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(target: LinkTarget) -> DetectedLink {
        DetectedLink {
            row: 0,
            start_col: 0,
            end_col: 3,
            target,
        }
    }

    fn file(path: &str) -> DetectedLink {
        link(LinkTarget::FilePath {
            raw: path.to_owned(),
            resolved_path: path.to_owned(),
            line: None,
            column: None,
        })
    }

    #[test]
    fn a_file_shows_only_with_command_and_once_it_was_found() {
        let mut pointer = LinkPointer::default();
        let found = file("/tmp/a");
        assert_eq!(
            pointer.show(Some(found.clone()), false),
            LinkHover::default()
        );

        let asked = pointer.show(Some(found.clone()), true);
        assert_eq!((asked.link, asked.ask), (None, Some(found.target.clone())));
        // The same file is asked for once.
        assert_eq!(
            pointer.show(Some(found.clone()), true),
            LinkHover::default()
        );
        assert!(pointer.answered(&found.target, Some(true)));
        assert_eq!(
            pointer.show(Some(found.clone()), true).link,
            Some(found.clone())
        );

        // An answer for a file that the pointer left is dropped.
        let _ = pointer.show(Some(file("/tmp/b")), true);
        assert!(!pointer.answered(&found.target, Some(true)));
    }

    #[test]
    fn a_web_link_shows_without_command() {
        let web = link(LinkTarget::ExternalUrl(String::from("https://sigo.ai")));
        let mut pointer = LinkPointer::default();
        assert_eq!(pointer.show(Some(web.clone()), false).link, Some(web));
    }

    #[test]
    fn only_a_click_that_stays_on_the_link_opens_it() {
        let (link, other) = (file("/tmp/a"), file("/tmp/b"));
        let mut pointer = LinkPointer::default();
        assert!(pointer.press(Some(link.clone())));
        pointer.drag(Some(&link));
        assert_eq!(pointer.release(Some(&link)), Some(link.target.clone()));
        assert!(!pointer.pressed());

        // New output moved the link down between the press and the release.
        assert!(pointer.press(Some(link.clone())));
        let moved = DetectedLink {
            row: 1,
            ..link.clone()
        };
        assert_eq!(pointer.release(Some(&moved)), Some(link.target.clone()));

        assert!(pointer.press(Some(link.clone())));
        pointer.drag(Some(&other));
        pointer.drag(Some(&link));
        assert!(pointer.pressed());
        assert_eq!(pointer.release(Some(&link)), None);

        // A press on a file that does not exist goes to the program.
        let _ = pointer.show(Some(link.clone()), true);
        pointer.answered(&link.target, Some(false));
        assert!(!pointer.press(Some(link)));
        assert!(!pointer.press(None));
    }

    #[test]
    fn command_opens_links_and_control_does_not() {
        assert!(opens_links(KeyMods::SUPER));
        assert!(!opens_links(KeyMods::NONE));
        assert!(!opens_links(KeyMods::SUPER.union(KeyMods::CTRL)));
    }
}
