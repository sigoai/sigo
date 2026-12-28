//! The skills that Antigravity finds, by the rules that agy 1.6.1 was seen to follow (SIGO-1302, SIGO-1307). Its own
//! list (`agy -p /skills`) needs the network and more time than a menu has, so Sigo reads the folders itself (ADR-0099).

use std::collections::HashSet;
use std::ffi::OsString;
use std::fs::{self, File};
use std::io::Read as _;
use std::path::{Component, Path, PathBuf};

use crate::chat::ChatCommandSource;
use serde_json::Value;

/// More than any front matter has. A file whose front matter does not end within it is left out.
const HEAD_BYTES: u64 = 64 * 1024;
const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;
/// How many lists may inherit from one another.
const MAX_INHERITS: usize = 4;
/// The folders of a project, the winner first.
const PROJECT_FOLDERS: &[&str] = &[".agent", ".agents", "_agent", "_agents"];
/// What is in each of them, and the lists of more folders beside those.
const KINDS: &[&str] = &["skills", "plugins"];
const LISTS: &[&str] = &["skills.json", "plugins.json"];
/// In the person's home.
const PERSONS_SKILLS: &str = ".agents/skills";
/// What the first character of a YAML value without quotes cannot be.
const NOT_PLAIN: &[char] = &[
    '[', ']', '{', '}', '"', '\'', '*', '&', '!', '%', '@', '`', '|', '>', '#', ',',
];
const PLUGIN_MANIFESTS: &[&str] = &[
    "plugin.json",
    ".antigravity-plugin/plugin.json",
    ".gemini-plugin/plugin.json",
];

pub(super) struct Skill {
    /// Without its mark.
    pub name: String,
    pub description: String,
    pub hint: String,
    pub source: ChatCommandSource,
    /// Only the model may use it: it is not in the menu.
    pub hidden: bool,
}

/// Every skill for a terminal in `cwd`. Of equal names, the first is the one that Antigravity uses.
pub(super) fn skills(cwd: &Path, agy_home: &Path) -> Vec<Skill> {
    let homes = Homes::of(agy_home);
    let project = Project::of(cwd, homes.person.as_deref());
    let mut found = plugin_skills(&project, &homes);
    let mut add = |folders: Vec<PathBuf>, source| {
        found.extend(
            folders
                .iter()
                .filter_map(|folder| read_skill(folder, source)),
        );
    };
    add(project.found("skills"), ChatCommandSource::Project);
    add(
        project.declared("skills.json", &homes, is_skill),
        ChatCommandSource::Project,
    );
    add(homes.found("skills"), ChatCommandSource::Personal);
    add(
        homes.declared("skills.json", is_skill),
        ChatCommandSource::Personal,
    );
    if let Some(person) = &homes.person {
        add(
            folders_in(&person.join(PERSONS_SKILLS)),
            ChatCommandSource::Personal,
        );
    }
    found
}

/// Every file and folder that [`skills`] looks into, also those that are not there yet.
pub(super) fn places(cwd: &Path, agy_home: &Path) -> Vec<PathBuf> {
    let homes = Homes::of(agy_home);
    let project = Project::of(cwd, homes.person.as_deref());
    let mut places = Vec::new();
    for (level, folder) in project.folders() {
        let relative = project.bases(level);
        let bases = Bases {
            person: homes.person.as_deref(),
            relative: &relative,
        };
        places.extend(LISTS.iter().flat_map(|list| {
            let list = folder.join(list);
            places_of_list(list, &bases, MAX_INHERITS)
        }));
        places.extend(KINDS.iter().map(|kind| folder.join(kind)));
    }
    for home in &homes.all {
        places.extend(KINDS.iter().map(|kind| home.join(kind)));
    }
    if let Some(config) = &homes.config {
        let bases = Bases {
            person: homes.person.as_deref(),
            relative: &[config],
        };
        places.extend(
            LISTS
                .iter()
                .flat_map(|list| places_of_list(config.join(list), &bases, MAX_INHERITS)),
        );
        places.push(config.join("config.json"));
    }
    places.extend(homes.person.as_ref().map(|home| home.join(PERSONS_SKILLS)));
    // A plugin can name folders outside its own.
    for (folders, _) in plugin_folders(&project, &homes) {
        for plugin in folders {
            let bases = Bases {
                person: None,
                relative: &[&plugin],
            };
            places.extend(places_of_list(
                plugin.join("skills.json"),
                &bases,
                MAX_INHERITS,
            ));
            if let Some(manifest) = read_plugin(&plugin) {
                places.extend(named_skills(&plugin, &manifest));
            }
        }
    }
    places
}

/// The list itself, and all it and those it inherits from can lead to.
fn places_of_list(list: PathBuf, bases: &Bases<'_>, inherits: usize) -> Vec<PathBuf> {
    let read = read_json(&list);
    let mut places = vec![list];
    let Some(read) = read else {
        return places;
    };
    let paths = |key: &str| {
        let entries = read.get(key).and_then(Value::as_array);
        entries
            .into_iter()
            .flatten()
            .filter_map(|entry| entry.get("path")?.as_str())
            .flat_map(|path| bases.candidates(path))
            .collect::<Vec<_>>()
    };
    places.extend(paths("entries"));
    if let Some(inherits) = inherits.checked_sub(1) {
        for list in paths("inherits") {
            places.extend(places_of_list(list, bases, inherits));
        }
    }
    places
}

/// Where the person keeps skills and plugins for every project.
struct Homes {
    /// The winner first.
    all: Vec<PathBuf>,
    /// The one that has lists and settings.
    config: Option<PathBuf>,
    person: Option<PathBuf>,
}

impl Homes {
    fn of(agy_home: &Path) -> Self {
        let mut all = vec![agy_home.to_owned()];
        // The daemon can be told another folder. Nothing is known about what is beside that one.
        let gemini = agy_home
            .parent()
            .filter(|gemini| gemini.ends_with(".gemini"));
        let config = gemini.map(|gemini| gemini.join("config"));
        all.extend(config.clone());
        all.extend(gemini.map(Path::to_owned));
        Self {
            all,
            config,
            person: gemini.and_then(Path::parent).map(Path::to_owned),
        }
    }

    fn found(&self, kind: &str) -> Vec<PathBuf> {
        self.all
            .iter()
            .flat_map(|home| folders_in(&home.join(kind)))
            .collect()
    }

    fn declared(&self, list: &str, is_one: fn(&Path) -> bool) -> Vec<PathBuf> {
        let Some(config) = &self.config else {
            return Vec::new();
        };
        let bases = Bases {
            person: self.person.as_deref(),
            relative: &[config],
        };
        declared(&config.join(list), &bases, is_one, MAX_INHERITS)
    }

    /// The person's own choice for a plugin, which wins over what the plugin says.
    fn turned_on(&self, plugin: &str) -> Option<bool> {
        let config = read_json(&self.config.as_ref()?.join("config.json"))?;
        config
            .get("plugins")?
            .get(plugin)?
            .get("enabled")?
            .as_bool()
    }
}

struct Project {
    /// From the root of the repository down to the terminal's folder: the first wins.
    levels: Vec<PathBuf>,
    /// Without symbolic links. Nothing is read from outside it.
    repository: Option<PathBuf>,
}

impl Project {
    fn of(cwd: &Path, person: Option<&Path>) -> Self {
        let mut levels = Vec::new();
        let mut repository = None;
        for level in cwd.ancestors() {
            // The person's own `.agents` is not a project's.
            if Some(level) == person {
                break;
            }
            levels.push(level.to_owned());
            if level.join(".git").exists() {
                repository = level.canonicalize().ok();
                break;
            }
        }
        levels.reverse();
        Self { levels, repository }
    }

    fn folders(&self) -> impl Iterator<Item = (&PathBuf, PathBuf)> {
        self.levels.iter().flat_map(|level| {
            PROJECT_FOLDERS
                .iter()
                .map(move |folder| (level, level.join(folder)))
        })
    }

    fn found(&self, kind: &str) -> Vec<PathBuf> {
        self.folders()
            .flat_map(|(_, folder)| folders_in(&folder.join(kind)))
            .filter(|folder| self.holds(folder))
            .collect()
    }

    fn declared(&self, list: &str, homes: &Homes, is_one: fn(&Path) -> bool) -> Vec<PathBuf> {
        self.folders()
            .flat_map(|(level, folder)| {
                let relative = self.bases(level);
                let bases = Bases {
                    person: homes.person.as_deref(),
                    relative: &relative,
                };
                declared(&folder.join(list), &bases, is_one, MAX_INHERITS)
            })
            .filter(|folder| self.holds(folder))
            .collect()
    }

    /// A relative path in a list of `level` starts there, or at the topmost level.
    fn bases<'a>(&'a self, level: &'a Path) -> Vec<&'a Path> {
        let mut bases = vec![level];
        bases.extend(self.levels.first().map(PathBuf::as_path));
        bases
    }

    fn holds(&self, folder: &Path) -> bool {
        self.repository.as_ref().is_none_or(|repository| {
            folder
                .canonicalize()
                .is_ok_and(|folder| folder.starts_with(repository))
        })
    }
}

/// The folders of plugins, the winner first, and whether Antigravity found them itself: then it puts the plugin's name
/// before a skill.
fn plugin_folders(project: &Project, homes: &Homes) -> [(Vec<PathBuf>, bool); 4] {
    [
        (project.found("plugins"), true),
        (project.declared("plugins.json", homes, is_plugin), false),
        (homes.found("plugins"), true),
        (homes.declared("plugins.json", is_plugin), false),
    ]
}

/// A plugin is known by the name of its folder: the first with a name hides the others, also when it is turned off.
fn plugin_skills(project: &Project, homes: &Homes) -> Vec<Skill> {
    let mut seen = HashSet::<OsString>::new();
    let mut skills = Vec::new();
    for (folders, named) in plugin_folders(project, homes) {
        for folder in folders {
            let Some((manifest, name)) = read_plugin(&folder).zip(folder.file_name()) else {
                continue;
            };
            if !seen.insert(name.to_owned()) {
                continue;
            }
            let name = name.to_string_lossy();
            let ships_off = manifest.get("disabled").and_then(Value::as_bool) == Some(true);
            if !homes.turned_on(&name).unwrap_or(!ships_off) {
                continue;
            }
            for skill_folder in skill_folders(&folder, &manifest) {
                let Some(mut skill) = read_skill(&skill_folder, ChatCommandSource::Plugin) else {
                    continue;
                };
                if named {
                    let Some(place) = place_in_plugin(&folder, &skill_folder) else {
                        continue;
                    };
                    skill.name = format!("{name}:{place}{}", skill.name);
                }
                skills.push(skill);
            }
        }
    }
    skills
}

fn skill_folders(plugin: &Path, manifest: &Value) -> Vec<PathBuf> {
    let mut folders = folders_in(&plugin.join("skills"));
    for path in named_skills(plugin, manifest) {
        folders.extend(one_or_all_in(path, is_skill));
    }
    let bases = Bases {
        person: None,
        relative: &[plugin],
    };
    folders.extend(declared(
        &plugin.join("skills.json"),
        &bases,
        is_skill,
        MAX_INHERITS,
    ));
    folders
}

/// The paths in the manifest itself.
fn named_skills(plugin: &Path, manifest: &Value) -> Vec<PathBuf> {
    let named = match manifest.get("skills") {
        Some(Value::Array(paths)) => paths.iter().collect(),
        Some(path) => vec![path],
        None => Vec::new(),
    };
    let paths = named.into_iter().filter_map(Value::as_str);
    paths.map(|path| plugin.join(path)).collect()
}

/// What stands between the names of a plugin and its skill: nothing for `skills/<skill>`, `..:more:` for
/// `more/<skill>`. None for a skill outside the plugin.
fn place_in_plugin(plugin: &Path, skill: &Path) -> Option<String> {
    let mut steps = Vec::new();
    for step in skill.parent()?.strip_prefix(plugin).ok()?.components() {
        match step {
            Component::Normal(step) => steps.push(step.to_str()?),
            Component::CurDir => {}
            _ => return None,
        }
    }
    if steps.first() == Some(&"skills") {
        steps.remove(0);
    } else {
        steps.insert(0, "..");
    }
    // Ends in a colon when there is a step.
    steps.push("");
    Some(steps.join(":"))
}

fn is_skill(folder: &Path) -> bool {
    folder.join("SKILL.md").is_file()
}

fn is_plugin(folder: &Path) -> bool {
    read_plugin(folder).is_some()
}

fn read_plugin(folder: &Path) -> Option<Value> {
    PLUGIN_MANIFESTS
        .iter()
        .find_map(|manifest| read_json(&folder.join(manifest)))
        .filter(Value::is_object)
}

/// What the paths in a list start from.
struct Bases<'a> {
    person: Option<&'a Path>,
    /// For a relative path: the first where it exists.
    relative: &'a [&'a Path],
}

impl Bases<'_> {
    fn resolve(&self, path: &str) -> Option<PathBuf> {
        self.candidates(path).into_iter().find(|path| path.exists())
    }

    /// Where `path` can be, the winner first.
    fn candidates(&self, path: &str) -> Vec<PathBuf> {
        if let Some(path) = path.strip_prefix("~/") {
            return self
                .person
                .map(|home| home.join(path))
                .into_iter()
                .collect();
        }
        // An absolute path stays as it is.
        self.relative.iter().map(|base| base.join(path)).collect()
    }
}

/// The folders that a `skills.json` or `plugins.json` names, one by one or by the folder they are in.
fn declared(
    list: &Path,
    bases: &Bases<'_>,
    is_one: fn(&Path) -> bool,
    inherits: usize,
) -> Vec<PathBuf> {
    let Some(list) = read_json(list) else {
        return Vec::new();
    };
    let read = |key: &str, folders: &dyn Fn(PathBuf) -> Vec<PathBuf>| {
        let entries = list.get(key).and_then(Value::as_array);
        entries
            .into_iter()
            .flatten()
            .filter_map(|entry| {
                let path = bases.resolve(entry.get("path")?.as_str()?)?;
                let mut folders = folders(path);
                folders.retain(|folder| is_chosen(entry, folder));
                Some(folders)
            })
            .flatten()
            .collect::<Vec<_>>()
    };
    let mut folders = read("entries", &|path| one_or_all_in(path, is_one));
    if let Some(inherits) = inherits.checked_sub(1) {
        folders.extend(read("inherits", &|path| {
            declared(&path, bases, is_one, inherits)
        }));
    }
    folders
}

fn is_chosen(entry: &Value, folder: &Path) -> bool {
    let matches = |pattern: &Value| {
        pattern.as_str().is_some_and(|pattern| {
            if pattern.contains('/') {
                folder.to_string_lossy().ends_with(pattern)
            } else {
                folder.file_name().is_some_and(|name| name == pattern)
            }
        })
    };
    let patterns = |key: &str| entry.get(key).and_then(Value::as_array);
    patterns("include_only").is_none_or(|only| only.iter().any(matches))
        && !patterns("exclude").is_some_and(|not| not.iter().any(matches))
}

fn one_or_all_in(path: PathBuf, is_one: fn(&Path) -> bool) -> Vec<PathBuf> {
    if is_one(&path) {
        vec![path]
    } else {
        folders_in(&path)
    }
}

/// The folders right in `folder`, by name.
fn folders_in(folder: &Path) -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    folders.sort();
    folders
}

/// None when there is no `SKILL.md`, or Antigravity could not read it either.
fn read_skill(folder: &Path, source: ChatCommandSource) -> Option<Skill> {
    let fields = front_matter_of(&folder.join("SKILL.md"))?;
    let text = |key: &str| match fields.get(key) {
        None | Some(Value::Null) => Some(String::new()),
        Some(Value::String(text)) => Some(text.clone()),
        Some(value @ (Value::Number(_) | Value::Bool(_))) => Some(value.to_string()),
        Some(_) => None,
    };
    let mut name = text("name")?;
    if name.is_empty() {
        folder.file_name()?.to_str()?.clone_into(&mut name);
    }
    Some(Skill {
        name,
        description: text("description")?,
        hint: text("argument-hint").unwrap_or_default(),
        source,
        hidden: !matches!(
            fields.get("disable-slash-command"),
            None | Some(Value::Null | Value::Bool(false))
        ),
    })
}

/// What stands above the text of a Markdown file.
pub(crate) fn front_matter_of(file: &Path) -> Option<Value> {
    front_matter(&String::from_utf8_lossy(&read_start(file, HEAD_BYTES)?))
}

fn front_matter(head: &str) -> Option<Value> {
    let mut lines = head.lines().skip_while(|line| line.trim().is_empty());
    if lines.next()?.trim_end() != "---" {
        return None;
    }
    let mut yaml = Vec::new();
    loop {
        let line = lines.next()?;
        if line.trim_end() == "---" {
            break;
        }
        yaml.push(line.to_owned());
    }
    let parse = |lines: &[String]| {
        serde_saphyr::from_str::<Value>(&lines.join("\n"))
            .ok()
            .filter(Value::is_object)
    };
    parse(&yaml).or_else(|| {
        // Antigravity also takes a description with a colon in it that has no quotes.
        for line in &mut yaml {
            if let Some(words) = line.strip_prefix("description: ")
                && !words.trim_start().starts_with(NOT_PLAIN)
            {
                *line = format!("description: {}", Value::from(words.trim()));
            }
        }
        parse(&yaml)
    })
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&read_start(path, MAX_MANIFEST_BYTES)?).ok()
}

/// At most `bytes` of a regular file.
fn read_start(path: &Path, bytes: u64) -> Option<Vec<u8>> {
    // Opening a pipe would wait for ever.
    if !path.is_file() {
        return None;
    }
    let mut start = Vec::new();
    File::open(path)
        .ok()?
        .take(bytes)
        .read_to_end(&mut start)
        .ok()?;
    Some(start)
}
