//! Reads the `/` list of a terminal for every client, and keeps it between two reads (ADR-0099).

use std::collections::HashMap;
use std::fs;
use std::hash::{DefaultHasher, Hash as _, Hasher as _};
use std::os::unix::fs::MetadataExt as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use sigo_protocol::chat::v1::{
    ChatCommand, ChatCommandsProblem, ChatCommandsProblemReason, ChatServiceReadCommandsResponse,
};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_types::sync::MutexExt as _;
use tokio::sync::watch;
use tokio::task::spawn_blocking;
use tokio_util::task::TaskTracker;

use crate::adapter::{Adapter, AdapterPaths, TerminalFacts, adapter};
use crate::commands::Listed;
use crate::query::QueryFailed;
use crate::session::Host;

fn no_list(
    reason: ChatCommandsProblemReason,
    text: impl Into<String>,
) -> ChatServiceReadCommandsResponse {
    ChatServiceReadCommandsResponse {
        commands: Vec::new(),
        problem: Some(ChatCommandsProblem {
            reason: reason as i32,
            text: text.into(),
        }),
    }
}

impl Host {
    pub(crate) async fn read_commands(
        self: &Arc<Self>,
        terminal: &TerminalRef,
    ) -> ChatServiceReadCommandsResponse {
        let Some(facts) = self.port.facts(terminal).await else {
            return no_list(ChatCommandsProblemReason::Failed, "This terminal is gone.");
        };
        self.commands_of(facts).await
    }

    /// The same for a terminal that was just looked at.
    pub(crate) async fn commands_of(
        self: &Arc<Self>,
        facts: TerminalFacts,
    ) -> ChatServiceReadCommandsResponse {
        use ChatCommandsProblemReason::{Failed, Unsupported};
        if facts.remote_machine {
            return no_list(
                Unsupported,
                "Commands and skills are not listed on a remote machine yet.",
            );
        }
        let Some(adapter) = facts.app.as_deref().and_then(adapter) else {
            return no_list(Unsupported, "Sigo knows no agent in this terminal.");
        };
        match self.list(adapter, facts).await {
            Ok(commands) => ChatServiceReadCommandsResponse {
                commands,
                problem: None,
            },
            Err(why) => no_list(Failed, why.words(adapter.name)),
        }
    }

    /// Every list of every agent is read here.
    async fn list(self: &Arc<Self>, adapter: &'static Adapter, facts: TerminalFacts) -> Listed {
        let key = Key {
            agent: adapter.app,
            folder: facts.cwd.clone(),
            homes: self.paths.clone(),
        };
        let host = Arc::clone(self);
        let query = move || (adapter.commands)(&facts, &host.paths, &host.queries);
        self.lists.read(key, Arc::new(query)).await
    }
}

/// How long a list whose files are unchanged is answered without a new one behind it. That finds what the files do not
/// say, such as another version of the agent.
const FRESH_FOR: Duration = Duration::from_mins(10);
/// The lists that are kept; the one not read for the longest time goes.
const MOST_KEPT: usize = 32;

#[derive(Clone, PartialEq, Eq, Hash)]
struct Key {
    agent: &'static str,
    folder: PathBuf,
    /// Where the agents keep their configuration.
    homes: AdapterPaths,
}

type Commands = Arc<Vec<ChatCommand>>;
type Query = Arc<dyn Fn() -> Listed + Send + Sync>;

/// The newest list of every agent and folder. It is kept in memory and belongs to the Host daemon, so all devices share
/// it. Nothing watches the files behind a list: they are compared when somebody reads it, which costs an idle Chat
/// nothing (ADR-0102).
pub(crate) struct Lists {
    slots: Arc<Mutex<HashMap<Key, Slot>>>,
    tasks: TaskTracker,
    fresh_for: Duration,
}

struct Slot {
    kept: Option<Kept>,
    /// At most one query runs for a key, and everybody waits for that one.
    running: Option<Run>,
    used: Instant,
}

struct Kept {
    commands: Commands,
    /// [`mark`] from before it was read.
    mark: u64,
    read_at: Instant,
}

#[derive(Clone)]
struct Run {
    mark: u64,
    started: Instant,
    result: watch::Receiver<Option<Result<Commands, QueryFailed>>>,
}

enum Next {
    Here(Commands),
    Wait(Run),
}

impl Lists {
    pub(crate) fn new(tasks: TaskTracker) -> Self {
        Self {
            slots: Arc::default(),
            tasks,
            fresh_for: FRESH_FOR,
        }
    }

    /// The kept list while the files it came from are unchanged, else a new one. When that cannot be read, the kept one
    /// is better than none.
    async fn read(&self, key: Key, query: Query) -> Listed {
        let came = Instant::now();
        let places = key.clone();
        let mark = spawn_blocking(move || mark(&places.folder, &places.homes))
            .await
            .unwrap_or_default();
        loop {
            let mut run = match self.next(&key, mark, &query) {
                Next::Here(commands) => return Ok(commands.to_vec()),
                Next::Wait(run) => run,
            };
            let result = match run.result.wait_for(Option::is_some).await {
                Ok(result) => result.clone(),
                Err(_) => None,
            };
            // One that began before the files changed does not have the change.
            if run.mark == mark || run.started >= came {
                return result
                    .unwrap_or(Err(QueryFailed::NoAnswer))
                    .map(|commands| commands.to_vec());
            }
        }
    }

    fn next(&self, key: &Key, mark: u64, query: &Query) -> Next {
        let mut slots = self.slots.lock_unpoisoned();
        if !slots.contains_key(key) {
            make_room(&mut slots);
        }
        let slot = slots.entry(key.clone()).or_insert_with(|| Slot {
            kept: None,
            running: None,
            used: Instant::now(),
        });
        slot.used = Instant::now();
        let same = slot.kept.as_ref().filter(|kept| kept.mark == mark);
        let here = same.map(|kept| Arc::clone(&kept.commands));
        let rests = same.is_some_and(|kept| kept.read_at.elapsed() < self.fresh_for);
        if let Some(commands) = here {
            if !rests && slot.running.is_none() {
                slot.running = Some(self.start(key.clone(), mark, query));
            }
            return Next::Here(commands);
        }
        let run = slot
            .running
            .get_or_insert_with(|| self.start(key.clone(), mark, query));
        Next::Wait(run.clone())
    }

    /// It goes on when the device that asked goes away.
    fn start(&self, key: Key, mark: u64, query: &Query) -> Run {
        let started = Instant::now();
        let (done, result) = watch::channel(None);
        let (query, slots) = (Arc::clone(query), Arc::clone(&self.slots));
        self.tasks.spawn(async move {
            let listed = spawn_blocking(move || query())
                .await
                .unwrap_or(Err(QueryFailed::NoAnswer));
            let mut listed = listed.map(Arc::new);
            if let Some(slot) = slots.lock_unpoisoned().get_mut(&key) {
                slot.running = None;
                match (&listed, &slot.kept) {
                    (Ok(commands), _) => {
                        slot.kept = Some(Kept {
                            commands: Arc::clone(commands),
                            mark,
                            read_at: Instant::now(),
                        });
                    }
                    (Err(_), Some(kept)) => listed = Ok(Arc::clone(&kept.commands)),
                    (Err(_), None) => {}
                }
            }
            done.send_replace(Some(listed));
        });
        Run {
            mark,
            started,
            result,
        }
    }
}

fn make_room(slots: &mut HashMap<Key, Slot>) {
    while slots.len() >= MOST_KEPT {
        let oldest = slots
            .iter()
            .filter(|(_, slot)| slot.running.is_none())
            .min_by_key(|(_, slot)| slot.used)
            .map(|(key, _)| key.clone());
        let Some(oldest) = oldest else {
            return;
        };
        slots.remove(&oldest);
    }
}

/// Where an agent looks at every level from the working folder up to the repository, for all agents alike: a change that
/// only another agent reads costs one query.
const OF_A_PROJECT: &[&str] = &[
    ".claude/skills",
    ".claude/commands",
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".codex/skills",
    ".codex/commands",
    ".codex/config.toml",
];
/// Codex reads the second one, Antigravity all.
const SHARED: &[&str] = &[".agent", ".agents", "_agent", "_agents"];
/// Antigravity's lists of more folders.
const DECLARED: &[&str] = &["skills.json", "plugins.json"];

fn places(folder: &Path, homes: &AdapterPaths) -> Vec<PathBuf> {
    let mut places = Vec::new();
    for level in folder.ancestors() {
        places.extend(OF_A_PROJECT.iter().map(|place| level.join(place)));
        for shared in SHARED {
            places.extend(of_antigravity(&level.join(shared), level));
        }
        if level.join(".git").exists() {
            break;
        }
    }
    for (home, inside) in [
        (
            Some(homes.claude_home.as_path()),
            [
                "skills",
                "commands",
                "settings.json",
                "plugins/installed_plugins.json",
            ]
            .as_slice(),
        ),
        (
            Some(&homes.codex_home),
            &["skills", "commands", "config.toml"],
        ),
        (Some(&homes.agy_home), &["skills", "plugins"]),
        // `~/.gemini` and the person's home.
        (
            homes.agy_home.parent(),
            &["skills", "plugins", "config/config.json"],
        ),
        (
            homes.agy_home.parent().and_then(Path::parent),
            &[".agents/skills"],
        ),
    ] {
        places.extend(
            home.into_iter()
                .flat_map(|home| inside.iter().map(|place| home.join(place))),
        );
    }
    if let Some(config) = homes.agy_home.parent().map(|home| home.join("config")) {
        places.extend(of_antigravity(&config, &config));
    }
    places
}

/// What Antigravity reads in one of its folders; the paths in its lists start at `base`.
fn of_antigravity(folder: &Path, base: &Path) -> Vec<PathBuf> {
    let mut places = vec![folder.join("skills"), folder.join("plugins")];
    for list in DECLARED {
        let list = folder.join(list);
        places.extend(declared(&list, base));
        places.push(list);
    }
    places
}

fn declared(list: &Path, base: &Path) -> Vec<PathBuf> {
    let read = || {
        let raw = fs::read_to_string(list).ok()?;
        let declared: serde_json::Value = serde_json::from_str(&raw).ok()?;
        let entries = declared.get("entries")?.as_array()?.iter();
        let paths = entries.filter_map(|entry| Some(base.join(entry.get("path")?.as_str()?)));
        Some(paths.collect())
    };
    read().unwrap_or_default()
}

/// Folders inside folders: Codex keeps some skills one level deeper, and Claude Code groups commands by folder.
const DEEPEST: usize = 4;
/// It bounds the work in a folder that is not what it seems.
const MOST_FILES: usize = 5000;

/// Another number when a file that a list comes from is new, changed or gone. It reads folders, so it blocks.
fn mark(folder: &Path, homes: &AdapterPaths) -> u64 {
    let mut seen = Vec::new();
    for place in places(folder, homes) {
        note(&place, DEEPEST, &mut seen);
    }
    seen.sort_unstable();
    let mut hasher = DefaultHasher::new();
    seen.hash(&mut hasher);
    hasher.finish()
}

/// `ctime` also changes when a file is put back with its old date.
type Seen = (PathBuf, u64, u64, i64, i64);

/// A file as it is; of a skill its `SKILL.md`; of another folder every Markdown file and every manifest of a plugin.
fn note(path: &Path, deeper: usize, seen: &mut Vec<Seen>) {
    let Ok(is) = fs::metadata(path) else {
        return;
    };
    if seen.len() >= MOST_FILES {
        return;
    }
    if !is.is_dir() {
        seen.push((
            path.to_owned(),
            is.ino(),
            is.len(),
            is.ctime(),
            is.ctime_nsec(),
        ));
        return;
    }
    let skill = path.join("SKILL.md");
    if skill.is_file() {
        return note(&skill, 0, seen);
    }
    let Ok(entries) = fs::read_dir(path) else {
        return;
    };
    if deeper == 0 {
        return;
    }
    for entry in entries.flatten() {
        let path = entry.path();
        if path
            .extension()
            .is_some_and(|end| end == "md" || end == "json")
            || path.is_dir()
        {
            note(&path, deeper - 1, seen);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use sigo_protocol::chat::v1::{ChatCommandKind, ChatCommandSource};

    use super::*;
    use crate::commands::entry;
    use crate::log::tests::TestDir;

    struct Asked {
        lists: Lists,
        homes: TestDir,
        times: Arc<AtomicUsize>,
    }

    impl Asked {
        fn new(fresh_for: Duration) -> Self {
            Self {
                lists: Lists {
                    fresh_for,
                    ..Lists::new(TaskTracker::new())
                },
                homes: TestDir::new(),
                times: Arc::default(),
            }
        }

        fn key(&self, folder: &str, home: &str) -> Key {
            Key {
                agent: "agent",
                folder: self.homes.join(folder),
                homes: AdapterPaths {
                    claude_home: self.homes.join(home),
                    codex_home: self.homes.join("codex"),
                    agy_home: self.homes.join("agy"),
                    reports: self.homes.join("reports"),
                },
            }
        }

        /// The one command says how many queries there were with its own; `fails` are those without an answer.
        async fn read(&self, key: Key, fails: &'static [usize]) -> Result<String, QueryFailed> {
            let times = Arc::clone(&self.times);
            let query = move || {
                std::thread::sleep(Duration::from_millis(100));
                let time = times.fetch_add(1, Ordering::Relaxed) + 1;
                if fails.contains(&time) {
                    return Err(QueryFailed::TookTooLong);
                }
                let (kind, source) = (ChatCommandKind::Command, ChatCommandSource::Builtin);
                Ok(entry(format!("/{time}"), "", "", kind, source)
                    .into_iter()
                    .collect())
            };
            let list = self.lists.read(key, Arc::new(query)).await?;
            Ok(list[0].name.clone())
        }
    }

    #[tokio::test]
    async fn an_old_list_is_answered_at_once_and_read_again_behind_it() {
        let asked = Asked::new(Duration::ZERO);
        let read = |fails| asked.read(asked.key("project", "home"), fails);
        assert_eq!(read(&[]).await.as_deref(), Ok("/1"));
        // The second query fails, and the list stays.
        assert_eq!(read(&[2]).await.as_deref(), Ok("/1"));
        assert_eq!(read(&[]).await.as_deref(), Ok("/1"));
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(asked.times.load(Ordering::Relaxed), 2);
        assert_eq!(read(&[]).await.as_deref(), Ok("/1"));
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(read(&[]).await.as_deref(), Ok("/3"));
    }

    #[tokio::test]
    async fn everybody_who_waits_for_a_query_hears_that_it_failed() {
        let asked = Asked::new(FRESH_FOR);
        let read = || asked.read(asked.key("project", "home"), &[1]);
        let failed = Err(QueryFailed::TookTooLong);
        assert_eq!(tokio::join!(read(), read()), (failed.clone(), failed));
        assert_eq!(read().await.as_deref(), Ok("/2"));
    }

    #[tokio::test]
    async fn a_query_that_began_before_a_change_is_not_the_answer_after_it() {
        let asked = Asked::new(FRESH_FOR);
        let read = || asked.read(asked.key("project", "home"), &[]);
        let changed = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            fs::create_dir_all(asked.homes.join("home/skills")).unwrap();
            fs::write(asked.homes.join("home/skills/new.md"), "New").unwrap();
            read().await
        };
        let (before, after) = tokio::join!(read(), changed);
        assert_eq!(before.as_deref(), Ok("/1"));
        assert_eq!(after.as_deref(), Ok("/2"));
    }

    #[tokio::test]
    async fn another_configuration_has_a_list_of_its_own_and_the_oldest_goes_when_there_are_many() {
        let asked = Asked::new(FRESH_FOR);
        assert_eq!(
            asked.read(asked.key("p", "a"), &[]).await.as_deref(),
            Ok("/1")
        );
        assert_eq!(
            asked.read(asked.key("p", "b"), &[]).await.as_deref(),
            Ok("/2")
        );
        for folder in 3..=MOST_KEPT {
            let key = asked.key(&folder.to_string(), "a");
            asked.read(key, &[]).await.unwrap();
        }
        // Read again, so it is not the oldest.
        assert_eq!(
            asked.read(asked.key("p", "a"), &[]).await.as_deref(),
            Ok("/1")
        );
        asked.read(asked.key("one more", "a"), &[]).await.unwrap();
        assert_eq!(asked.lists.slots.lock_unpoisoned().len(), MOST_KEPT);
        assert_eq!(
            asked.read(asked.key("p", "a"), &[]).await.as_deref(),
            Ok("/1")
        );
        let again = asked.read(asked.key("p", "b"), &[]).await.unwrap();
        assert_eq!(again, format!("/{}", MOST_KEPT + 2));
    }
}
