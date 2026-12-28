//! The newest part of an agent's transcript, a JSONL file that the agent appends to (ADR-0102).
//!
//! It opens from the end: a window of the file is read and parsed, and grows towards the start only
//! when older entries are asked for. New lines are read from where the last read stopped.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{self, Read as _, Seek as _, SeekFrom};
use std::path::{Path, PathBuf};

use crate::model::Entry;

/// This many lines in a row that are no JSON make a transcript unreadable.
const UNREADABLE_LINE_RUN: usize = 5;
const FIRST_WINDOW: u64 = 2 * 1024 * 1024;

/// What one line of a transcript holds.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Line {
    Entries {
        entries: Vec<Entry>,
        /// Set on a message of the person: the record it follows. A second message after the same
        /// record means that the conversation was rewound to there.
        branch: Option<String>,
    },
    Ignored,
    Unknown,
    Malformed,
}

pub(crate) type LineParser = Box<dyn FnMut(&str) -> Line + Send>;

/// A transcript and how to read it.
pub(crate) struct Source {
    pub path: PathBuf,
    /// A parser that has seen nothing yet.
    pub parser: Box<dyn Fn() -> LineParser + Send + Sync>,
    /// The first line says how to read the others, so it is read even when the window starts later.
    pub first_line_counts: bool,
    /// Entries of another file that come before this one.
    pub before: Option<fn(&Path) -> Vec<Entry>>,
    /// Reads the path as a database, and not line by line.
    pub table: Option<Box<dyn Table>>,
}

/// The conversation of an agent that keeps it in a database, where a record changes until it is complete.
pub(crate) trait Table: Send {
    /// The newest records, about `window` bytes of them, and all that came since. `None` when nothing is new.
    fn read(&mut self, window: u64) -> io::Result<Option<Page>>;
}

#[derive(Debug, Default)]
pub(crate) struct Page {
    pub entries: Vec<Entry>,
    pub bytes: u64,
    /// There are older records.
    pub more: bool,
}

/// What a read changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Change {
    Nothing,
    Grew,
    /// Entries went away: a rewind, or another file in its place.
    StartedOver,
}

pub(crate) struct Log {
    source: Source,
    parser: LineParser,
    entries: Vec<Entry>,
    seen: HashSet<String>,
    branches: HashMap<String, usize>,
    /// The window's first byte, and the first byte not read yet.
    start: u64,
    end: u64,
    window: u64,
    malformed: usize,
    identity: Option<u64>,
}

impl Log {
    /// Reads the end of the transcript. A file that does not exist yet is an empty one.
    pub(crate) fn open(source: Source) -> io::Result<Self> {
        let parser = (source.parser)();
        let mut log = Self {
            source,
            parser,
            entries: Vec::new(),
            seen: HashSet::new(),
            branches: HashMap::new(),
            start: 0,
            end: 0,
            window: FIRST_WINDOW,
            malformed: 0,
            identity: None,
        };
        log.start_over()?;
        Ok(log)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.source.path
    }

    pub(crate) fn entries(&self) -> &[Entry] {
        &self.entries
    }

    pub(crate) fn new_parser(&self) -> LineParser {
        (self.source.parser)()
    }

    pub(crate) fn is_table(&self) -> bool {
        self.source.table.is_some()
    }

    /// How many bytes of the file are read.
    pub(crate) fn span(&self) -> u64 {
        self.end - self.start
    }

    /// The window's first byte: what comes before it has not been read.
    pub(crate) fn start(&self) -> u64 {
        self.start
    }

    pub(crate) fn is_unreadable(&self) -> bool {
        self.malformed >= UNREADABLE_LINE_RUN
    }

    /// Reads twice as much as before. Returns whether that added anything.
    pub(crate) fn grow(&mut self) -> io::Result<bool> {
        if self.start == 0 {
            return Ok(false);
        }
        self.window = self.window.saturating_mul(2);
        self.start_over()?;
        Ok(true)
    }

    /// Reads what the agent wrote since the last read.
    pub(crate) fn read_new(&mut self) -> io::Result<Change> {
        if self.is_table() {
            return self.read_table();
        }
        let mut file = match File::open(&self.source.path) {
            Ok(file) => file,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(Change::Nothing),
            Err(err) => return Err(err),
        };
        let meta = file.metadata()?;
        if meta.len() < self.end || self.identity.is_some_and(|id| id != identity(&meta)) {
            self.start_over()?;
            return Ok(Change::StartedOver);
        }
        if meta.len() == self.end {
            return Ok(Change::Nothing);
        }
        if self.end == 0 {
            self.start_over()?;
            return Ok(Change::Grew);
        }
        file.seek(SeekFrom::Start(self.end))?;
        let mut bytes = Vec::new();
        file.take(meta.len() - self.end).read_to_end(&mut bytes)?;
        Ok(self.take_lines(&bytes))
    }

    fn read_table(&mut self) -> io::Result<Change> {
        let Some(table) = &mut self.source.table else {
            return Ok(Change::Nothing);
        };
        let Some(page) = table.read(self.window)? else {
            return Ok(Change::Nothing);
        };
        self.start = u64::from(page.more);
        self.end = self.start + page.bytes;
        if page.entries == self.entries {
            return Ok(Change::Nothing);
        }
        let kept: HashSet<&str> = page.entries.iter().map(Entry::id).collect();
        let change = if self.entries.iter().all(|entry| kept.contains(entry.id())) {
            Change::Grew
        } else {
            Change::StartedOver
        };
        self.entries = page.entries;
        Ok(change)
    }

    fn start_over(&mut self) -> io::Result<()> {
        if self.is_table() {
            return self.read_table().map(|_| ());
        }
        self.parser = (self.source.parser)();
        self.entries.clear();
        self.seen.clear();
        self.branches.clear();
        self.malformed = 0;
        self.start = 0;
        self.end = 0;
        self.identity = None;
        let mut file = match File::open(&self.source.path) {
            Ok(file) => file,
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(err),
        };
        let meta = file.metadata()?;
        self.identity = Some(identity(&meta));
        let from = meta.len().saturating_sub(self.window);
        if from > 0 && self.source.first_line_counts {
            let line = first_line(&mut file)?;
            (self.parser)(&line);
        }
        if from == 0
            && let Some(before) = self.source.before
        {
            self.add(before(&self.source.path));
        }
        file.seek(SeekFrom::Start(from))?;
        let mut bytes = Vec::new();
        file.take(meta.len() - from).read_to_end(&mut bytes)?;
        // The window most likely starts in the middle of a line.
        let cut = if from == 0 {
            0
        } else {
            bytes
                .iter()
                .position(|byte| *byte == b'\n')
                .map_or(bytes.len(), |at| at + 1)
        };
        self.start = from + u64::try_from(cut).unwrap_or(0);
        self.end = self.start;
        self.take_lines(bytes.get(cut..).unwrap_or_default());
        Ok(())
    }

    /// Takes whole lines; the rest waits for the next read.
    fn take_lines(&mut self, bytes: &[u8]) -> Change {
        let Some(whole) = bytes.iter().rposition(|byte| *byte == b'\n') else {
            return Change::Nothing;
        };
        self.end += u64::try_from(whole + 1).unwrap_or(0);
        let mut change = Change::Nothing;
        for line in bytes
            .get(..whole)
            .unwrap_or_default()
            .split(|b| *b == b'\n')
        {
            let line = String::from_utf8_lossy(line);
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            match (self.parser)(line) {
                Line::Malformed => self.malformed += 1,
                Line::Ignored | Line::Unknown => self.malformed = 0,
                Line::Entries { entries, branch } => {
                    self.malformed = 0;
                    if let Some(branch) = branch {
                        if self.rewind(&branch) {
                            change = Change::StartedOver;
                        }
                        self.branches.insert(branch, self.entries.len());
                    }
                    if self.add(entries) && change == Change::Nothing {
                        change = Change::Grew;
                    }
                }
            }
        }
        change
    }

    /// Takes back everything since the last message that followed `branch`.
    ///
    /// shortcut: a rewind to before the window leaves the rows it took back, until the window grows;
    /// look the record up in the whole file once people report it.
    fn rewind(&mut self, branch: &str) -> bool {
        let Some(at) = self.branches.get(branch).copied() else {
            return false;
        };
        for entry in self.entries.drain(at..) {
            self.seen.remove(entry.id());
        }
        self.branches.retain(|_, index| *index < at);
        true
    }

    fn add(&mut self, entries: Vec<Entry>) -> bool {
        let before = self.entries.len();
        for entry in entries {
            if self.seen.insert(entry.id().to_owned()) {
                self.entries.push(entry);
            }
        }
        self.entries.len() > before
    }
}

#[cfg(unix)]
fn identity(meta: &std::fs::Metadata) -> u64 {
    std::os::unix::fs::MetadataExt::ino(meta)
}

#[cfg(not(unix))]
fn identity(_meta: &std::fs::Metadata) -> u64 {
    0
}

pub(crate) fn first_line(file: &mut File) -> io::Result<String> {
    use std::io::BufRead as _;
    file.seek(SeekFrom::Start(0))?;
    let mut line = String::new();
    io::BufReader::new(file).read_line(&mut line)?;
    Ok(line.trim_end().to_owned())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::model::{MessageEntry, MessageKind};
    use std::io::Write as _;

    /// A folder of its own, gone when the test ends.
    pub(crate) struct TestDir(PathBuf);

    impl TestDir {
        pub(crate) fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("sigo-chat-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl std::ops::Deref for TestDir {
        type Target = Path;

        fn deref(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// `u <id> <parent>` is a message of the person, `a <id>` one of the agent.
    fn source(path: &Path) -> Source {
        Source {
            path: path.to_path_buf(),
            parser: Box::new(|| {
                Box::new(|line| {
                    let words: Vec<&str> = line.split(' ').collect();
                    let entry = |kind| {
                        Entry::Message(MessageEntry {
                            id: words[1].to_owned(),
                            kind,
                            ..Default::default()
                        })
                    };
                    match words[0] {
                        "u" => Line::Entries {
                            entries: vec![entry(MessageKind::User)],
                            branch: words.get(2).map(|&parent| parent.to_owned()),
                        },
                        "a" => Line::Entries {
                            entries: vec![entry(MessageKind::Assistant)],
                            branch: None,
                        },
                        _ => Line::Malformed,
                    }
                })
            }),
            first_line_counts: false,
            before: None,
            table: None,
        }
    }

    fn ids(log: &Log) -> Vec<&str> {
        log.entries().iter().map(Entry::id).collect()
    }

    fn append(path: &Path, text: &str) {
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .unwrap()
            .write_all(text.as_bytes())
            .unwrap();
    }

    #[test]
    fn reads_what_was_appended_and_waits_for_the_end_of_a_line() {
        let dir = TestDir::new();
        let path = dir.join("log.jsonl");
        let mut log = Log::open(source(&path)).unwrap();
        assert_eq!(log.read_new().unwrap(), Change::Nothing);
        append(&path, "u 1 root\na 2\na");
        assert_eq!(log.read_new().unwrap(), Change::Grew);
        assert_eq!(ids(&log), ["1", "2"]);
        assert_eq!(log.read_new().unwrap(), Change::Nothing);
        append(&path, " 3\n");
        assert_eq!(log.read_new().unwrap(), Change::Grew);
        assert_eq!(ids(&log), ["1", "2", "3"]);
    }

    #[test]
    fn a_rewind_and_a_replaced_file_start_over() {
        let dir = TestDir::new();
        let path = dir.join("log.jsonl");
        append(&path, "u 1 root\na 2\nu 3 2\na 4\n");
        let mut log = Log::open(source(&path)).unwrap();
        append(&path, "u 5 2\n");
        assert_eq!(log.read_new().unwrap(), Change::StartedOver);
        assert_eq!(ids(&log), ["1", "2", "5"]);
        std::fs::write(&path, "u 9 x\n").unwrap();
        assert_eq!(log.read_new().unwrap(), Change::StartedOver);
        assert_eq!(ids(&log), ["9"]);
    }

    #[test]
    fn opens_from_the_end_and_grows_to_the_start() {
        let dir = TestDir::new();
        let path = dir.join("log.jsonl");
        let mut text = String::new();
        for n in 0..300_000 {
            std::fmt::Write::write_fmt(&mut text, format_args!("a {n:010}\n")).unwrap();
        }
        append(&path, &text);
        let mut log = Log::open(source(&path)).unwrap();
        assert!(log.start() > 0);
        assert_eq!(ids(&log).last(), Some(&"0000299999"));
        while log.grow().unwrap() {}
        assert_eq!(log.start(), 0);
        assert_eq!(log.entries().len(), 300_000);
    }

    #[test]
    fn five_broken_lines_in_a_row_make_it_unreadable() {
        let dir = TestDir::new();
        let path = dir.join("log.jsonl");
        append(&path, "x\nx\nx\nx\na 1\nx\n");
        let mut log = Log::open(source(&path)).unwrap();
        assert!(!log.is_unreadable());
        append(&path, "x\nx\nx\nx\n");
        log.read_new().unwrap();
        assert!(log.is_unreadable());
    }
}
