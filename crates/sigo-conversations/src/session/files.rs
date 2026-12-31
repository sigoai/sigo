//! The transcript cursor and the files that contribute to one Chat snapshot.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_types::id::CliSessionId;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use super::LOOK_AGAIN;
use super::pairing::{Pairing, Pairs};
use crate::adapter::{Adapter, AdapterPaths, Setting, Settings, TerminalFacts};
use crate::fold::{Folded, Seed};
use crate::limits::Reading;
use crate::look::{Look, look};
use crate::model::PermissionEntry;
use crate::paint::Screen;
use crate::phase::{self, Phase};
use crate::reader::{Before, Reader};

/// Work that takes too long to wait for. It runs beside the reader and comes back as [`Late`].
pub(crate) enum Work {
    Seed(CliSessionId, Before),
    Limits(&'static Adapter, Box<TerminalFacts>, PathBuf),
}

pub(crate) enum Late {
    Seed(CliSessionId, Seed),
    Limits(Option<Reading>),
}

impl Work {
    pub(crate) fn run(self, paths: &AdapterPaths, stops: &CancellationToken) -> Late {
        match self {
            Self::Seed(conversation, before) => Late::Seed(conversation, before.read()),
            Self::Limits(adapter, terminal, transcript) => {
                Late::Limits((adapter.limits)(&terminal, paths, &transcript, stops))
            }
        }
    }
}

/// What reads the files of one agent process.
pub(super) struct Files {
    pub(super) adapter: &'static Adapter,
    paths: AdapterPaths,
    pub(super) pid: Option<u32>,
    pub(super) reader: Reader,
    pub(super) settings: Box<dyn Settings>,
    pub(super) folded: Arc<Folded>,
    folded_for: Option<(u64, bool)>,
    limits_for: Option<u64>,
    limits_at: Option<Instant>,
    /// The conversation whose earlier part was given out to be read.
    seeded: Option<CliSessionId>,
    pairs: Pairs,
}

/// What one look found.
pub(super) struct Seen {
    pub(super) look: Look,
    pub(super) phase: Phase,
    pub(super) report: Option<PermissionEntry>,
    /// A dialog is on the screen whose report has yet to come.
    pub(super) waits_for_report: bool,
    pub(super) folded: Arc<Folded>,
    pub(super) conversation: Option<CliSessionId>,
    pub(super) epoch: u64,
    pub(super) older: bool,
    pub(super) settings: Vec<Setting>,
    pub(super) unreadable: Option<&'static str>,
    pub(super) limits: Option<Reading>,
    pub(super) limits_due: bool,
    pub(super) watch: Vec<PathBuf>,
    pub(super) before: Option<Before>,
    pub(super) transcript: PathBuf,
}

impl Files {
    pub(super) fn new(
        adapter: &'static Adapter,
        paths: &AdapterPaths,
        terminal: &TerminalFacts,
    ) -> Self {
        Self {
            adapter,
            paths: paths.clone(),
            pid: terminal.pid,
            reader: Reader::new(adapter, paths.clone()),
            settings: (adapter.settings)(terminal, paths),
            folded: Arc::default(),
            folded_for: None,
            limits_for: None,
            limits_at: None,
            seeded: None,
            pairs: Pairs::default(),
        }
    }

    fn fold(&mut self, live: bool) -> Arc<Folded> {
        let wanted = Some((self.reader.version(), live));
        if self.folded_for != wanted {
            self.folded = Arc::new(self.reader.fold(live));
            self.folded_for = wanted;
        }
        Arc::clone(&self.folded)
    }

    /// Reads what is new and puts it together. `done_with` is a request that was answered, which the record may still
    /// have open.
    pub(super) fn look(
        &mut self,
        terminal: &TerminalFacts,
        screen: &Screen,
        done_with: Option<&str>,
        stops: &CancellationToken,
    ) -> Seen {
        let unreadable = self.reader.read(terminal, stops).err();
        let look = look(screen, &self.adapter.screen);
        let live = terminal.working() || terminal.blocked() || terminal.state.is_none();
        let mut folded = self.fold(live);
        let asked = folded
            .asked
            .as_ref()
            .filter(|asked| Some(asked.id.as_str()) != done_with);
        let pairing = self.pairs.pair(terminal, &look, self.reader.report(&look));
        let report = match &pairing {
            Pairing::Reported(entry) => Some(entry.clone()),
            Pairing::NoDialog | Pairing::Waiting | Pairing::ScreenOnly => None,
        };
        let mut phase = phase::phase(terminal, &look, asked, folded.open_turn, report.as_ref());
        // A question from the transcript needs no report.
        if pairing == Pairing::Waiting && !matches!(phase, Phase::Questions(_)) {
            phase = Phase::Working;
        }
        if live && matches!(phase, Phase::Idle { .. }) {
            folded = self.fold(false);
        }
        let transcript = self
            .reader
            .transcript()
            .map(PathBuf::from)
            .unwrap_or_default();
        let version = Some(self.reader.version());
        let mut limits = None;
        let mut limits_due = false;
        if self.adapter.limits_every.is_none() {
            // Codex keeps them in its transcripts, so a second passes between two reads.
            let rested = self.limits_at.is_none_or(|at| at.elapsed() >= LOOK_AGAIN);
            if rested {
                limits = (self.adapter.limits)(terminal, &self.paths, &transcript, stops);
                self.limits_at = Some(Instant::now());
                self.limits_for = version;
            }
            limits_due = self.limits_for != version;
        }
        let conversation = self.reader.conversation();
        let before = (self.seeded != conversation)
            .then(|| self.reader.before())
            .flatten();
        self.seeded.clone_from(&conversation);
        Seen {
            look,
            phase,
            report,
            waits_for_report: pairing == Pairing::Waiting,
            folded,
            conversation,
            epoch: self.reader.epoch(),
            older: self.reader.older(),
            settings: self.settings.now(screen),
            unreadable,
            limits,
            limits_due,
            watch: self.reader.watch().to_vec(),
            before,
            transcript,
        }
    }
}
