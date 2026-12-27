//! Whether a `git` command changes the main branch. That depends on the branch that is checked out
//! where it runs, so a command line is followed from the directory of the agent on. What cannot be known
//! counts as main.

use std::path::{Path, PathBuf};

use super::shell::{Command, Words};
use super::wrappers::moves_git;

/// Places that are followed at once. A line with more of them is not followed any further.
const MAX_SPOTS: usize = 32;

pub(super) fn is_main(name: &str) -> bool {
    let name = name.strip_prefix('+').unwrap_or(name);
    let name = name
        .strip_prefix("refs/heads/")
        .or_else(|| name.strip_prefix("heads/"))
        .unwrap_or(name);
    matches!(name, "main" | "master")
}

/// Whether a shell or a program puts something else in place of the word.
pub(super) fn is_open(word: &str) -> bool {
    word.contains(['$', '{', '*', '?', '`'])
}

fn may_be_main(name: &str) -> bool {
    is_main(name) || is_open(name)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Branch {
    Main,
    /// Another one, or none at all.
    Other,
    Unknown,
}

impl Branch {
    fn named(name: &str) -> Self {
        match name {
            name if is_main(name) => Self::Main,
            name if is_open(name) || name == "-" || name.contains("@{") => Self::Unknown,
            _ => Self::Other,
        }
    }

    /// The branch that is checked out in `git_dir`. In the middle of a rebase it is the one that is
    /// rebased.
    fn of(git_dir: &Path) -> Self {
        let read = |name: &str| std::fs::read_to_string(git_dir.join(name)).ok();
        let of_ref = |text: &str| match text.trim().strip_prefix("refs/heads/") {
            // Another store of refs is in use, and this file says nothing.
            None | Some("" | ".invalid") => Self::Unknown,
            Some(name) => Self::named(name),
        };
        let Some(head) = read("HEAD") else {
            return Self::Unknown;
        };
        if let Some(name) = head.strip_prefix("ref:") {
            return of_ref(name);
        }
        if !head.trim().chars().all(|c| c.is_ascii_hexdigit()) {
            return Self::Unknown;
        }
        match read("rebase-merge/head-name").or_else(|| read("rebase-apply/head-name")) {
            Some(name) if name.trim() != "detached HEAD" => of_ref(&name),
            _ => Self::Other,
        }
    }
}

/// Where a command may run.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Spot {
    directory: Option<PathBuf>,
    /// The directory in which Git keeps what belongs to this checkout.
    git_dir: Option<PathBuf>,
    branch: Branch,
}

impl Spot {
    const UNKNOWN: Self = Self {
        directory: None,
        git_dir: None,
        branch: Branch::Unknown,
    };

    fn at(directory: &Path) -> Self {
        let Ok(directory) = directory.canonicalize() else {
            return Self::UNKNOWN;
        };
        let git_dir = directory.ancestors().find_map(|folder| {
            let git = folder.join(".git");
            if git.is_dir() {
                return Some(git);
            }
            let text = std::fs::read_to_string(git).ok()?;
            Some(folder.join(text.strip_prefix("gitdir:")?.trim()))
        });
        Self {
            branch: git_dir.as_deref().map_or(Branch::Unknown, Branch::of),
            git_dir,
            directory: Some(directory),
        }
    }

    /// The same after `cd to`. `None` is no word that says where.
    fn moved(&self, to: Option<&str>) -> Self {
        let home = || std::env::var_os("HOME").map(PathBuf::from);
        let to = match to {
            Some("~") => home(),
            Some(to) if to.starts_with("~/") => home().map(|home| home.join(&to[2..])),
            Some(to) if is_open(to) || to.starts_with(['~', '-', '+']) => None,
            Some(to) if Path::new(to).is_absolute() => Some(PathBuf::from(to)),
            Some(to) => self.directory.as_ref().map(|from| from.join(to)),
            None => None,
        };
        let Some(to) = to else {
            return Self::UNKNOWN;
        };
        let mut spot = Self::at(&to);
        // The line may have checked something out here before.
        if spot.git_dir.is_some() && spot.git_dir == self.git_dir {
            spot.branch = self.branch;
        }
        spot
    }
}

/// The places that a command line has been to.
#[derive(Clone)]
struct Walk {
    /// Where the next command runs when all before it succeeded.
    now: Vec<Spot>,
    /// Where it may run when one of them failed.
    ever: Vec<Spot>,
    /// The line checked out something that cannot be known, in a place that may come up again.
    lost: bool,
}

impl Walk {
    fn go(&mut self, to: Vec<Spot>) {
        self.now.clear();
        for mut spot in to {
            if self.lost {
                spot.branch = Branch::Unknown;
            }
            if !self.now.contains(&spot) {
                self.now.push(spot);
            }
        }
        self.remember();
    }

    fn remember(&mut self) {
        for spot in &self.now {
            if !self.ever.contains(spot) {
                self.ever.push(spot.clone());
            }
        }
        if self.ever.len() > MAX_SPOTS {
            self.now = vec![Spot::UNKNOWN];
            self.ever = vec![Spot::UNKNOWN];
        }
    }

    fn get_lost(&mut self) {
        self.lost = true;
        self.go(vec![Spot::UNKNOWN]);
    }
}

/// Whether one of `commands` changes the main branch when they run in `directory`, or may do so for
/// all that Sigo can tell.
pub(super) fn changes_main(commands: &[Command], directory: Option<&Path>) -> bool {
    let start = vec![directory.map_or(Spot::UNKNOWN, Spot::at)];
    let mut walk = Walk {
        now: start.clone(),
        ever: start,
        lost: false,
    };
    follow(commands, &mut walk)
}

fn follow(commands: &[Command], walk: &mut Walk) -> bool {
    for command in commands {
        if !command.after_success {
            walk.now.clone_from(&walk.ever);
        }
        let mut nested = walk.clone();
        if command.elsewhere {
            nested.now = vec![Spot::UNKNOWN];
            nested.ever = vec![Spot::UNKNOWN];
        }
        if command.unread
            || follow(&command.inner, &mut nested)
            || super::hosts::merges(&command.words)
            || step(&command.words, &mut nested)
        {
            return true;
        }
        if command.elsewhere {
            walk.lost |= nested.lost;
        } else {
            nested.remember();
            *walk = nested;
        }
    }
    false
}

/// Programs whose arguments are text, names or files, so `git merge` there is no action.
const READS_ITS_WORDS: &[&str] = &[
    "ack", "ag", "apt", "awk", "basename", "bat", "brew", "cat", "chmod", "code", "cp", "diff",
    "dirname", "echo", "egrep", "fd", "fgrep", "file", "find", "grep", "head", "jq", "less", "ln",
    "ls", "man", "mkdir", "more", "mv", "open", "printf", "rg", "rm", "rmdir", "sed", "sort",
    "stat", "tail", "tee", "touch", "tree", "type", "vim", "wc", "whatis", "whereis", "which",
];

/// What follows the word that runs `program`, by its name or its path.
pub(super) fn after_program<'a>(words: &'a Words, program: &str) -> Option<&'a [String]> {
    let first = words.first()?;
    if READS_ITS_WORDS.contains(&first.as_str()) {
        return None;
    }
    // `$GIT push origin main`
    if first.starts_with('$') {
        return words.get(1..);
    }
    let at = words
        .iter()
        .position(|word| word.rsplit('/').next() == Some(program))?;
    words.get(at + 1..)
}

/// Whether one command changes main. Otherwise `walk` goes where the command leads.
fn step(words: &Words, walk: &mut Walk) -> bool {
    let names = || words.iter().skip(1).map(String::as_str);
    match words.first().map(String::as_str) {
        Some("cd" | "pushd" | "chdir") => {
            let to = names().find(|word| !matches!(*word, "-P" | "-L" | "-n" | "--" | "-q"));
            walk.go(walk.now.iter().map(|spot| spot.moved(to)).collect());
            return false;
        }
        Some("popd") => {
            walk.go(vec![Spot::UNKNOWN]);
            return false;
        }
        Some("export" | "declare" | "typeset" | "set") if names().any(moves_git) => {
            walk.get_lost();
            return false;
        }
        // The branch of a pull request can have any name.
        Some("gh" | "glab" | "hub" | "tea" | "gt")
            if names().any(|it| it == "checkout" || it == "co") =>
        {
            walk.get_lost();
        }
        _ => {}
    }
    let rest = words.get(1..).unwrap_or_default();
    match words.first().map(String::as_str) {
        Some("git") => git_changes_main(rest, Git::Itself, walk),
        // Has the subcommands of `git` and some more.
        Some("hub") => git_changes_main(rest, Git::Like, walk),
        _ => after_program(words, "git")
            .is_some_and(|words| git_changes_main(words, Git::Behind, walk)),
    }
}

/// The words after the subcommand, sorted.
struct Arguments<'a> {
    all: &'a [String],
    /// Neither options nor their values.
    names: Vec<&'a str>,
    /// Whether `--` stands among them.
    has_dashes: bool,
}

impl<'a> Arguments<'a> {
    /// `takes` are the options with a value of their own in the next word.
    fn read(all: &'a [String], takes: &[&str]) -> Self {
        let mut names = Vec::new();
        let mut is_value = false;
        let mut has_dashes = false;
        for word in all {
            if std::mem::replace(&mut is_value, takes.contains(&word.as_str())) {
                continue;
            }
            has_dashes |= word == "--";
            if has_dashes || !word.starts_with('-') || word == "-" {
                names.push(word.as_str());
            }
        }
        names.retain(|word| *word != "--");
        Self {
            all,
            names,
            has_dashes,
        }
    }

    /// Whether one of `options` is given: `--force`, or `-f` alone or with others (`-uf`).
    fn has(&self, options: &[&str]) -> bool {
        self.all.iter().take_while(|it| *it != "--").any(|word| {
            let name = word.split_once('=').map_or(word.as_str(), |(name, _)| name);
            options.iter().any(|option| {
                name == *option
                    || (option.len() == 2
                        && word.starts_with('-')
                        && !word.starts_with("--")
                        && option
                            .chars()
                            .nth(1)
                            .is_some_and(|flag| word.contains(flag)))
            })
        })
    }

    /// The value of the first of `options`.
    fn value(&self, options: &[&str]) -> Option<&'a str> {
        self.all.iter().enumerate().find_map(|(at, word)| {
            if options.contains(&word.as_str()) {
                return self.all.get(at + 1).map(String::as_str);
            }
            let (name, value) = word.split_once('=')?;
            options.contains(&name).then_some(value)
        })
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Git {
    Itself,
    Like,
    /// It stands behind a program that Sigo does not know.
    Behind,
}

fn git_changes_main(words: &[String], git: Git, walk: &mut Walk) -> bool {
    let mut is_here = git != Git::Behind;
    let mut spots = if is_here {
        walk.now.clone()
    } else {
        vec![Spot::UNKNOWN]
    };
    // Options before the subcommand.
    let mut at = 0;
    while let Some(word) = words.get(at).filter(|word| word.starts_with('-')) {
        let value = words.get(at + 1).map(String::as_str);
        at += 1;
        match word.as_str() {
            "-C" => {
                spots = spots.iter().map(|spot| spot.moved(value)).collect();
                is_here = false;
                at += 1;
            }
            "-c" | "--config-env" => {
                // It can give a command another name, or read a file that does.
                if value.is_some_and(|it| it.starts_with("alias.") || it.starts_with("include")) {
                    return true;
                }
                at += 1;
            }
            "--git-dir" | "--work-tree" | "--namespace" => {
                spots = vec![Spot::UNKNOWN];
                is_here = false;
                at += 1;
            }
            word if word.starts_with("--git-dir=") || word.starts_with("--work-tree=") => {
                spots = vec![Spot::UNKNOWN];
                is_here = false;
            }
            _ => {}
        }
    }
    let Some((subcommand, rest)) = words.get(at..).and_then(<[String]>::split_first) else {
        return false;
    };
    if rest.iter().any(|word| word == "--help") {
        return false;
    }
    let on_main = spots.iter().any(|spot| spot.branch != Branch::Other);
    let mut leads_to = None;
    let mut may_be_path = false;
    let hits = match subcommand.as_str() {
        "push" => push(rest, on_main),
        "merge" | "revert" | "cherry-pick" | "am" | "pull" => moves_head(rest, on_main),
        "rebase" => rebase(rest, on_main, &mut leads_to),
        "reset" => on_main && resets(rest, &spots),
        "checkout" => check_out(rest, &mut leads_to, Some(&mut may_be_path)),
        "switch" => check_out(rest, &mut leads_to, None),
        "branch" => branch(rest, on_main),
        "update-ref" => {
            let of = Arguments::read(rest, &["-m"]);
            of.has(&["--stdin"])
                || of.names.first().is_some_and(|name| {
                    may_be_main(name) || (on_main && matches!(*name, "HEAD" | "@"))
                })
        }
        "symbolic-ref" => {
            let of = Arguments::read(rest, &["-m"]);
            let target = of.names.get(1).copied();
            leads_to = target;
            target.is_some_and(may_be_main)
        }
        "fetch" => fetches_into_main(&Arguments::read(rest, TAKES_FETCH)),
        "worktree" => Arguments::read(rest, &[])
            .value(&["-B"])
            .is_some_and(may_be_main),
        "subtree" => {
            let of = Arguments::read(
                rest,
                &["--prefix", "-P", "-m", "--message", "-b", "--branch"],
            );
            match of.names.first().copied() {
                Some("push") => of.names.iter().any(|name| may_be_main(target_of(name))),
                Some("split") => of.value(&["-b", "--branch"]).is_some_and(may_be_main),
                _ => on_main,
            }
        }
        "stash" => {
            let of = Arguments::read(rest, &[]);
            if let [first, name, ..] = of.names.as_slice()
                && *first == "branch"
            {
                leads_to = Some(name);
            }
            false
        }
        "svn" | "p4" => rest
            .iter()
            .any(|it| matches!(it.as_str(), "dcommit" | "submit")),
        "fast-import" | "filter-branch" | "http-push" | "send-pack" => true,
        // Only `git` itself is known by all its names. This one is an alias or a program of the owner.
        name => git == Git::Itself && !HARMLESS.contains(&name),
    };
    if hits {
        return true;
    }
    if let Some(name) = leads_to {
        let branch = Branch::named(name);
        if is_here && branch != Branch::Unknown {
            let is_path = |spot: &Spot| {
                may_be_path
                    && spot
                        .directory
                        .as_ref()
                        .is_none_or(|it| it.join(name).exists())
            };
            let mut next: Vec<Spot> = walk.now.iter().filter(|it| is_path(it)).cloned().collect();
            next.extend(walk.now.iter().cloned().map(|spot| Spot { branch, ..spot }));
            walk.go(next);
        } else if branch == Branch::Unknown {
            walk.lost = true;
            walk.go(walk.now.clone());
        }
    }
    false
}

/// Subcommands that change no branch, or only by adding a commit of the agent's own.
const HARMLESS: &[&str] = &[
    "absorb",
    "add",
    "annotate",
    "apply",
    "archive",
    "bisect",
    "blame",
    "bugreport",
    "bundle",
    "cat-file",
    "check-attr",
    "check-ignore",
    "check-mailmap",
    "check-ref-format",
    "cherry",
    "clean",
    "clone",
    "column",
    "commit",
    "commit-graph",
    "commit-tree",
    "config",
    "count-objects",
    "credential",
    "crypt",
    "describe",
    "diagnose",
    "diff",
    "diff-files",
    "diff-index",
    "diff-tree",
    "difftool",
    "fmt-merge-msg",
    "for-each-ref",
    "format-patch",
    "fsck",
    "gc",
    "grep",
    "hash-object",
    "help",
    "index-pack",
    "init",
    "interpret-trailers",
    "lfs",
    "log",
    "ls-files",
    "ls-remote",
    "ls-tree",
    "mailinfo",
    "maintenance",
    "merge-base",
    "merge-file",
    "merge-index",
    "merge-tree",
    "mergetool",
    "mktag",
    "mktree",
    "mv",
    "name-rev",
    "notes",
    "pack-objects",
    "pack-refs",
    "prune",
    "range-diff",
    "read-tree",
    "reflog",
    "remote",
    "repack",
    "replace",
    "request-pull",
    "rerere",
    "restore",
    "rev-list",
    "rev-parse",
    "rm",
    "secrets",
    "shortlog",
    "show",
    "show-branch",
    "show-index",
    "show-ref",
    "sparse-checkout",
    "status",
    "stripspace",
    "submodule",
    "tag",
    "unpack-objects",
    "update-index",
    "var",
    "verify-commit",
    "verify-pack",
    "verify-tag",
    "version",
    "whatchanged",
    "write-tree",
];

const TAKES_FETCH: &[&str] = &[
    "--depth",
    "--deepen",
    "--shallow-since",
    "--shallow-exclude",
    "-j",
    "--jobs",
    "-o",
    "--server-option",
    "--upload-pack",
    "--refmap",
    "--negotiation-tip",
];

/// Where a refspec writes to.
fn target_of(refspec: &str) -> &str {
    refspec.rsplit(':').next().unwrap_or(refspec)
}

fn push(rest: &[String], on_main: bool) -> bool {
    let of = Arguments::read(
        rest,
        &["-o", "--push-option", "--receive-pack", "--exec", "--repo"],
    );
    if of.has(&["--dry-run"]) || rest.iter().any(|word| word == "-n") {
        return false;
    }
    let forced = of.has(&["-f"])
        || rest
            .iter()
            .any(|word| word.starts_with("--force") || word.starts_with('+'));
    let remote = usize::from(of.value(&["--repo"]).is_none());
    let refs = of.names.get(remote..).unwrap_or_default();
    forced
        || of.has(&["--all", "--mirror", "--branches"])
        // Where it goes is then in the settings of the branch, and can be main.
        || refs.is_empty()
        || refs.iter().any(|name| {
            let target = target_of(name);
            target.is_empty()
                || may_be_main(target)
                || is_open(name)
                || (on_main && matches!(target, "HEAD" | "@"))
        })
}

/// `merge` and others that add to the branch that is checked out.
fn moves_head(rest: &[String], on_main: bool) -> bool {
    let of = Arguments::read(
        rest,
        &["-m", "-s", "-X", "-F", "--strategy", "--strategy-option"],
    );
    if of.has(&["--abort", "--quit", "--show-current-patch"]) {
        return false;
    }
    on_main || fetches_into_main(&of)
}

fn rebase<'a>(rest: &'a [String], on_main: bool, leads_to: &mut Option<&'a str>) -> bool {
    let of = Arguments::read(
        rest,
        &[
            "--onto",
            "-s",
            "--strategy",
            "-X",
            "--strategy-option",
            "-x",
            "--exec",
            "-C",
        ],
    );
    if of.has(&["--abort", "--quit", "--show-current-patch", "--edit-todo"]) {
        return false;
    }
    // `git rebase base branch` checks the branch out first.
    let branch = of.names.get(usize::from(!of.has(&["--root"]))).copied();
    *leads_to = branch;
    branch.map_or(on_main, may_be_main)
}

/// Whether `git reset` moves the branch: with a commit other than the one it is at, and no paths.
fn resets(rest: &[String], spots: &[Spot]) -> bool {
    let of = Arguments::read(rest, &["--pathspec-from-file"]);
    let [commit] = of.names.as_slice() else {
        return false;
    };
    let is_path = || {
        let has_mode = of.has(&["--hard", "--soft", "--mixed", "--keep", "--merge"]);
        !has_mode
            && spots.iter().all(|spot| {
                let directory = spot.directory.as_ref();
                directory.is_some_and(|it| it.join(commit).exists())
            })
    };
    !of.has_dashes && !matches!(*commit, "HEAD" | "@") && !is_path()
}

/// `may_be_path` is for `checkout`, which also takes files.
fn check_out<'a>(
    rest: &'a [String],
    leads_to: &mut Option<&'a str>,
    may_be_path: Option<&mut bool>,
) -> bool {
    let of = Arguments::read(rest, &["--conflict"]);
    let forced = of.value(&["-B", "-C", "--force-create"]);
    if let Some(name) = forced {
        *leads_to = Some(name);
        return may_be_main(name);
    }
    if let Some(name) = of.value(&["-b", "-c", "--create", "--orphan"]) {
        *leads_to = Some(name);
        return false;
    }
    let [name] = of.names.as_slice() else {
        // Paths, which change no branch.
        return false;
    };
    // `git checkout -- main` is about a file, `git checkout main --` is not.
    if may_be_path.is_some()
        && rest
            .iter()
            .find(|it| *it == "--" || it == name)
            .is_some_and(|it| it == "--")
    {
        return false;
    }
    if of.has(&["--detach", "-d"]) {
        *leads_to = Some("HEAD");
        return false;
    }
    *leads_to = Some(name);
    if let Some(may_be_path) = may_be_path {
        *may_be_path = true;
    }
    // Leaves the branch of the Task for the main one; a merge or a commit there follows. With
    // `--track`, `origin/main` makes a branch `main`.
    let tracks = of.has(&["-t", "--track"]);
    is_main(name) || (tracks && name.split_once('/').is_some_and(|(_, name)| is_main(name)))
}

fn branch(rest: &[String], on_main: bool) -> bool {
    let of = Arguments::read(rest, &["-u", "--set-upstream-to"]);
    let any = || of.names.iter().any(|name| may_be_main(name));
    if of.has(&["-d", "-D", "--delete"]) {
        return any();
    }
    if of.has(&["-m", "-M", "--move"]) {
        return any() || (on_main && of.names.len() == 1);
    }
    if of.has(&["-C"]) || (of.has(&["-c", "--copy"]) && of.has(&["-f", "--force"])) {
        return of.names.last().is_some_and(|name| may_be_main(name));
    }
    of.has(&["-f", "--force"]) && of.names.first().is_some_and(|name| may_be_main(name))
}

/// Whether a refspec behind the name of the remote writes to main here.
fn fetches_into_main(of: &Arguments<'_>) -> bool {
    of.has(&["--stdin"])
        || of.names.iter().skip(1).any(|refspec| {
            let target = refspec.split_once(':').map(|(_, target)| target);
            match target {
                Some(target) => {
                    may_be_main(target)
                        && !["refs/remotes/", "refs/tags/"]
                            .iter()
                            .any(|place| target.starts_with(place))
                }
                None => refspec.starts_with('$'),
            }
        })
}
