//! What a Task hands to its agents beside its words (ADR-0124).

use std::fs;
use std::io::Cursor;
use std::path::PathBuf;

use rusqlite::Connection;
use sigo_protocol::bots::v1::{
    BotAttachment, BotAttachmentRef, NewBotAttachment, PutBotAttachmentRequest,
    RemoveBotAttachmentRequest, bot_attachment::Bytes, put_bot_attachment_request::Target,
    remove_bot_attachment_request::Target as Remove,
};

use super::*;

/// A picture of one color, so that two of them differ.
fn png(color: u8) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    image::RgbImage::from_pixel(3, 2, image::Rgb([color, 1, 2]))
        .write_to(&mut out, image::ImageFormat::Png)
        .unwrap();
    out.into_inner()
}

fn restarts(when: &str) -> Reply {
    Reply::when(when)
        .call("bot_restart_task", json!({ "taskId": { "copy": TASK } }))
        .say("Once more.")
}

fn creates_with(repository: &Path, attachments: &[&str]) -> Reply {
    Reply::when("the login page")
        .call(
            "bot_create_task",
            json!({
                "title": "Fix the login page",
                "repository": repository,
                "attachments": attachments,
            }),
        )
        .say("On it.")
}

impl Office {
    async fn put(&self, name: &str, data: Vec<u8>) -> String {
        let request = PutBotAttachmentRequest {
            bot_id: self.bot.clone(),
            target: Some(Target::New(NewBotAttachment {
                conversation_id: self.bot.clone(),
                operation_id: format!("up-{name}"),
                name: name.to_owned(),
            })),
            data,
        };
        let put = self.client.put_bot_attachment(&request, options()).await;
        put.unwrap().attachment.unwrap().id
    }

    /// Sends them, and waits until the Bot has answered.
    async fn shows(&self, bench: &TestBench, attachments: &[&str]) {
        bench.brain_replies(&Reply::when("Look at this").say("Seen."));
        let request = SendBotMessageRequest {
            wanted_at: None,
            conversation_id: self.bot.clone(),
            bot_id: self.bot.clone(),
            text: "Look at this".to_owned(),
            operation_id: "op-look".to_owned(),
            untrusted_source: String::new(),
            attachment_ids: attachments.iter().map(|id| (*id).to_owned()).collect(),
            opens_conversation: false,
        };
        let sent = self.client.send_bot_message(&request, options()).await;
        sent.unwrap();
        self.until_said("Seen.").await;
    }

    async fn remove(&self, attachment: &str) {
        let request = RemoveBotAttachmentRequest {
            bot_id: self.bot.clone(),
            target: Some(Remove::One(BotAttachmentRef {
                conversation_id: self.bot.clone(),
                attachment_id: attachment.to_owned(),
            })),
        };
        let removed = self.client.remove_bot_attachment(&request, options()).await;
        removed.unwrap();
    }
}

fn change(bench: &TestBench, sql: &str) {
    let db = Connection::open(bench.state_dir().join("bots.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(10)).unwrap();
    db.execute_batch(sql).unwrap();
}

/// Every file below `folder`, without following links.
fn files_below(folder: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        if entry.file_type().unwrap().is_dir() {
            files.extend(files_below(&entry.path()));
        } else {
            files.push(entry.path());
        }
    }
    files
}

fn copies(bench: &TestBench) -> Vec<PathBuf> {
    let mut copies = files_below(&bench.state_dir().join("attempt-files"));
    copies.sort();
    copies
}

async fn no_copies(bench: &TestBench, why: &str) {
    let what = format!("the copies to go: {why}");
    eventually(&what, async || copies(bench).is_empty().then_some(())).await;
    // The Runtime is needed until they are gone, and not after that.
    eventually("the wake hint to go", async || {
        (!sigo_host_state::has_unfinished_attempts(&bench.state_dir())).then_some(())
    })
    .await;
}

/// The files that the agent found where its latest message says, as the ending of the path and what
/// is in it.
async fn read(agent: &Script, count: usize) -> Vec<(String, String)> {
    let read = agent.nth_event("read", count).await["files"].clone();
    let files = read.as_array().unwrap().iter().map(|file| {
        assert_eq!(file["mode"], 0o400, "{file}");
        let path = file["path"].as_str().unwrap();
        let (_, name) = path.rsplit_once('/').unwrap();
        (name.to_owned(), file["held"].as_str().unwrap().to_owned())
    });
    files.collect()
}

fn base64(bytes: &[u8]) -> String {
    let mut encode = Command::new("base64")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    std::io::Write::write_all(&mut encode.stdin.take().unwrap(), bytes).unwrap();
    let encoded = encode.wait_with_output().unwrap().stdout;
    String::from_utf8(encoded).unwrap().replace('\n', "")
}

#[test]
fn an_agent_reads_the_files_of_its_task_and_they_go_with_its_attempt() {
    isolated(
        an_agent_reads_the_files_of_its_task_and_they_go_with_its_attempt,
        async |bench| {
            let office = Office::new(&bench).await;
            let (shot, log) = (png(1), png(2));
            let picture = office.put("shot.png", shot.clone()).await;
            let file = office.put("log.png", log.clone()).await;
            office.shows(&bench, &[&picture, &file]).await;
            // A file is stored like a picture, and has no size.
            change(
                &bench,
                &format!(
                    "UPDATE bot_attachments SET name = 'log.txt', media_type = 'text/plain',
                         width = NULL, height = NULL WHERE id = '{file}'"
                ),
            );
            let agent = bench.next_agent([
                Step::ReadFiles,
                Step::edit("login.txt", "fixed\n"),
                Step::Stop,
            ]);
            bench.brain_replies(&creates_with(&bench.repo("app"), &[&file, &picture, &file]));
            office.says("Fix the login page").await;

            let expected = [
                ("1-log.txt".to_owned(), base64(&log)),
                ("2-shot.png".to_owned(), base64(&shot)),
            ];
            assert_eq!(read(&agent, 1).await, expected);
            let started = agent.event("started").await;
            let prompt = started["prompt"].as_str().unwrap();
            assert!(prompt.contains("must not run any of them"), "{prompt}");
            // Claude Code may read this folder without asking, and nothing else is allowed.
            let first = copies(&bench);
            let folder = fs::canonicalize(first[0].parent().unwrap().parent().unwrap()).unwrap();
            let allowed = format!("--allowedTools=Read(/{}/**)", folder.display());
            let args = started["args"].as_array().unwrap();
            let grants = args.iter().filter(|arg| {
                let arg = arg.as_str().unwrap();
                arg.starts_with("--allow") || arg.starts_with("--add-dir")
            });
            assert_eq!(grants.collect::<Vec<_>>(), [&json!(allowed)]);
            // The Task keeps the ids, and shows the records as they are.
            let task = office
                .task("its files", |task| !task.attachments.is_empty())
                .await;
            let named: Vec<_> = task
                .attachments
                .iter()
                .map(|named| {
                    assert_eq!(named.conversation_id, office.bot);
                    named.attachment.as_ref().unwrap().id.clone()
                })
                .collect();
            assert_eq!(named, [file.clone(), picture.clone()]);
            // Nothing of them is where the agent works.
            agent.event("stopped").await;
            let cwd = started["cwd"].as_str().unwrap();
            assert_eq!(
                git(Path::new(cwd), &["status", "--porcelain"]),
                "?? login.txt"
            );

            // The agent keeps what it was handed until its Attempt ends, and then nothing is left.
            office.remove(&picture).await;
            assert_eq!(copies(&bench).len(), 2);
            bench.brain_replies(&presents());
            office.report(&agent, DONE, "Fixed it").await;
            let task = office.task("r1", |task| !task.revisions.is_empty()).await;
            assert_eq!(captured(&task), ["login.txt"]);
            no_copies(&bench, "delivered").await;
            let holds = |bytes: &[u8]| {
                let mut files = files_below(&bench.state_dir());
                files.retain(|path| fs::read(path).is_ok_and(|held| held == bytes));
                files
            };
            assert_eq!(holds(&shot), Vec::<PathBuf>::new());
            // What was not removed is only where Attachments are.
            let kept = holds(&log);
            let of_bots = bench.state_dir().join("bots");
            assert!(!kept.is_empty() && kept.iter().all(|path| path.starts_with(&of_bots)));
            office.stop().await;
        },
    );
}

#[test]
fn the_files_go_however_an_attempt_ends_and_the_next_one_gets_its_own() {
    isolated(
        the_files_go_however_an_attempt_ends_and_the_next_one_gets_its_own,
        async |bench| {
            let mut office = Office::new(&bench).await;
            let picture = office.put("shot.png", png(1)).await;
            let gone = office.put("old \"one\".png", png(2)).await;
            let lost = office.put("lost.png", png(3)).await;
            office.shows(&bench, &[&picture, &gone, &lost]).await;
            office.remove(&gone).await;
            let agents: Vec<_> = (0..4)
                .map(|_| bench.next_agent([Step::ReadFiles, Step::Stop]))
                .collect();
            let named = [gone.as_str(), &picture, &lost];
            bench.brain_replies(&creates_with(&bench.repo("app"), &named));
            bench.brain_replies(&restarts("its agent gave up."));
            bench.brain_replies(&Reply::when(" has ended: it was lost.").say("Your turn."));
            office.says("Fix the login page").await;

            // One that was removed does not hold up the agent, which is told of it.
            assert_eq!(read(&agents[0], 1).await.len(), 2);
            let prompt = agents[0].event("started").await["prompt"].to_string();
            assert!(prompt.contains("so you do not have them"), "{prompt}");
            assert!(prompt.contains(r"\n- old one.png\n"), "{prompt}");
            let mut seen = vec![copies(&bench)];

            // It gives up. The conversation of one is deleted meanwhile, and its record with it.
            change(
                &bench,
                &format!("DELETE FROM bot_attachments WHERE id = '{lost}'"),
            );
            office.report(&agents[0], GAVE_UP, "No access").await;
            assert_eq!(read(&agents[1], 1).await.len(), 1);
            let prompt = agents[1].event("started").await["prompt"].to_string();
            assert!(prompt.contains(r"\n- lost.png\n"), "{prompt}");
            let mut only_new = async |what: &str| {
                eventually(what, async || {
                    let now = copies(&bench);
                    let is_new = now.len() == 1 && !seen.contains(&now);
                    is_new.then(|| seen.push(now))
                })
                .await;
            };
            only_new("the copies after giving up").await;

            // Its terminal is gone.
            agents[1].event("stopped").await;
            end_terminal(&bench, &running(&office, 2).await);
            office.until_said("Your turn.").await;
            no_copies(&bench, "lost").await;

            // The owner starts it again, and stops the Task.
            let restart = async |office: &Office, count: usize| {
                let request = AnswerTaskFailureRequest {
                    task_id: office.tasks().await[0].id.clone(),
                    attempt_id: office.tasks().await[0].attempts[count].id.clone(),
                    operation_id: format!("again-{count}"),
                    restart: true,
                    text: String::new(),
                };
                let answered = office.tasks.answer_task_failure(&request, options()).await;
                answered.unwrap();
            };
            restart(&office, 1).await;
            assert_eq!(read(&agents[2], 1).await.len(), 1);
            only_new("the copies of the third").await;

            // The Runtime goes away and comes back while the agent works: it still has them.
            let kept = copies(&bench);
            running(&office, 3).await;
            office = office.restart(&bench, |_| {}).await;
            running(&office, 3).await;
            assert_eq!(copies(&bench), kept);

            let cancel = sigo_protocol::bots::v1::CancelLocalTaskRequest {
                task_id: office.tasks().await[0].id.clone(),
                operation_id: "cancel".to_owned(),
            };
            let canceled = office.tasks.cancel_local_task(&cancel, options()).await;
            canceled.unwrap();
            no_copies(&bench, "canceled").await;
            office.stop().await;
        },
    );
}

/// The owner sends a screenshot while the agent works, and the Bot passes it on.
#[test]
fn a_file_that_comes_later_reaches_the_next_agent() {
    isolated(
        a_file_that_comes_later_reaches_the_next_agent,
        async |bench| {
            let office = Office::new(&bench).await;
            let mut ids = Vec::new();
            for color in 1..=3 {
                ids.push(office.put(&format!("{color}.png"), png(color)).await);
            }
            office.shows(&bench, &[&ids[0], &ids[1], &ids[2]]).await;
            let first = bench.next_agent([
                Step::ReadFiles,
                Step::edit("login.txt", "fixed\n"),
                Step::Stop,
            ]);
            let second = bench.next_agent([Step::ReadFiles, Step::Stop]);
            bench.brain_replies(&creates_with(&bench.repo("app"), &[&ids[0]]));
            let checks = bench.brain_replies(
                &Reply::when("its agent reported it done")
                    .call(
                        "bot_send_back",
                        json!({
                            "taskId": { "copy": TASK }, "attemptId": { "copy": ATTEMPT },
                            "feedback": "See the new one.", "checks": [], "attachments": [ids[1]],
                        }),
                    )
                    .say("Not yet."),
            );
            bench.brain_replies(
                &Reply::when(" has ended: it was lost.")
                    .call(
                        "bot_restart_task",
                        json!({ "taskId": { "copy": TASK }, "attachments": [ids[2]] }),
                    )
                    .say("Once more."),
            );
            office.says("Fix the login page").await;
            let names = async |agent: &Script| -> Vec<String> {
                let read = read(agent, 1).await;
                read.into_iter().map(|(name, _)| name).collect()
            };
            assert_eq!(names(&first).await, ["1-1.png"]);
            first.event("stopped").await;
            office.report(&first, DONE, "Fixed it").await;
            office.until_sent_back().await;
            // It came to Main, and the turn about the Task reads nothing of Main.
            let prompt = checks.event("prompted").await["prompt"].to_string();
            assert!(prompt.contains(&ids[1]), "{prompt}");
            let sent_back = office.tasks().await.remove(0);
            assert_eq!(sent_back.attachments.len(), 2);
            end_terminal(&bench, &sent_back.attempts[0].id);
            assert_eq!(names(&second).await, ["1-1.png", "2-2.png", "3-3.png"]);
            office.stop().await;
        },
    );
}

/// What a kill leaves at the worst moments: the ending is stored and the copies are still there, or
/// they are half made and nobody told the agent.
#[test]
fn what_a_killed_runtime_left_goes_at_the_next_start() {
    isolated(
        what_a_killed_runtime_left_goes_at_the_next_start,
        async |bench| {
            let office = Office::new(&bench).await;
            let picture = office.put("shot.png", png(1)).await;
            office.shows(&bench, &[&picture]).await;
            let agent = bench.next_agent([Step::ReadFiles, Step::Stop]);
            bench.brain_replies(&creates_with(&bench.repo("app"), &[&picture]));
            office.says("Fix the login page").await;
            read(&agent, 1).await;
            running(&office, 1).await;
            office.stop().await;
            tokio::time::sleep(Duration::from_millis(200)).await;
            let copy = copies(&bench).pop().unwrap();
            change(
                &bench,
                r#"UPDATE attempt_history SET status = 'ended', ending = '{"lost":"terminal_gone"}',
                       ended_at = 2, failure_question = 'open', placed = 1"#,
            );
            // Also a link that somebody put there, which leads out of the folder.
            let outside = bench.root().join("outside");
            fs::create_dir(&outside).unwrap();
            fs::write(outside.join("mine.txt"), "mine").unwrap();
            let folder = bench.state_dir().join("attempt-files");
            std::os::unix::fs::symlink(&outside, folder.join("link")).unwrap();
            std::os::unix::fs::symlink(&outside, copy.with_file_name("link")).unwrap();

            // The supervisor wakes a Runtime for it.
            assert!(sigo_host_state::has_unfinished_attempts(&bench.state_dir()));
            let office = Office::open(&bench, office.bot).await;
            no_copies(&bench, "killed").await;
            assert!(outside.join("mine.txt").exists());
            office.stop().await;
        },
    );
}

#[test]
fn an_agent_waits_for_a_file_that_is_on_its_way() {
    isolated(
        an_agent_waits_for_a_file_that_is_on_its_way,
        async |bench| {
            let office = Office::new(&bench).await;
            let picture = office.put("shot.png", png(1)).await;
            office.shows(&bench, &[&picture]).await;
            change(
                &bench,
                &format!(
                    "UPDATE bot_attachments SET bytes = 'awaited', stored_size = 0,
                         awaited_environment = 'env_old', awaited_computer = 'Old Mac'
                     WHERE id = '{picture}'"
                ),
            );
            let agent = bench.next_agent([Step::Stop]);
            bench.brain_replies(&creates_with(&bench.repo("app"), &[&picture]));
            let asked = bench.brain_replies(
                &Reply::when("How far is it")
                    .call("bot_read_tasks", json!({}))
                    .say("It waits."),
            );
            office.says("Fix the login page").await;
            office.until_said("On it.").await;
            office.says("How far is it?").await;
            let told = asked.event("called").await["reply"].to_string();
            assert!(told.contains("on its way from Old Mac"), "{told}");
            assert_eq!(bench.terminals(), Vec::<Value>::new());
            let task = office.tasks().await.remove(0);
            assert_eq!(task.attempts[0].state(), TaskAttemptState::Queued);
            let Some(BotAttachment {
                bytes: Some(Bytes::Awaited(_)),
                ..
            }) = &task.attachments[0].attachment
            else {
                panic!("{task:?}");
            };

            // The owner gives up on it.
            office.remove(&picture).await;
            let prompt = agent.event("started").await["prompt"].to_string();
            assert!(prompt.contains(r"\n- shot.png\n"), "{prompt}");
            office.stop().await;
        },
    );
}

#[test]
fn a_task_takes_only_what_came_to_the_conversation_of_the_turn() {
    isolated(
        a_task_takes_only_what_came_to_the_conversation_of_the_turn,
        async |bench| {
            let ada = Office::new(&bench).await;
            let hers = ada.put("hers.png", png(1)).await;
            ada.shows(&bench, &[&hers]).await;
            let unsent = ada.put("unsent.png", png(2)).await;
            let iris = ada.with_bot().await;
            let repo = bench.repo("app");
            let refused =
                [&hers, &unsent].map(|id| bench.brain_replies(&creates_with(&repo, &[id])));
            for (count, (brain, id)) in refused.iter().zip([&hers, &unsent]).enumerate() {
                iris.says(&format!("Fix the login page {count}")).await;
                let why = call_error(brain, 1).await;
                assert!(
                    why.contains(&format!("no attachment {id} in this")),
                    "{why}"
                );
            }
            // The Task was not made without it.
            assert_eq!(iris.tasks().await, []);
            iris.stop().await;
        },
    );
}

/// The writes for the Service are all that leaves this computer for a Workspace Task.
#[test]
fn the_files_of_a_workspace_task_stay_on_the_computer() {
    isolated(
        the_files_of_a_workspace_task_stay_on_the_computer,
        async |bench| {
            let office = Office::new(&bench).await;
            let picture = office.put("private.png", png(1)).await;
            office.shows(&bench, &[&picture]).await;
            let attempts = office.state.local_tasks().unwrap().attempts.clone();
            let start = sigo_bots::WorkspaceStart {
                recovery_generation: 1,
                service: "https://sigo.test".to_owned(),
                account: "account".parse().unwrap(),
                workspace: "workspace".parse().unwrap(),
                task: "remote".parse().unwrap(),
                environment: "env".parse().unwrap(),
                agent: "Claude Code".to_owned(),
                title: "Fix it".to_owned(),
                description: String::new(),
                place: sigo_bots::StartPlace::Terminal {
                    terminal: sigo_bots::LentTerminal(sigo_types::id::TerminalRef {
                        core_id: "core".parse().unwrap(),
                        terminal_id: "term".parse().unwrap(),
                    }),
                    conversation: "conversation".parse().unwrap(),
                    directory: "/repo".into(),
                },
                take_over: false,
                active_work: None,
            };
            attempts.start_workspace(start).await.unwrap();
            change(
                &bench,
                &format!(
                    "INSERT INTO bot_task_attachments
                     SELECT task_id, 0, '{picture}', 'private.png' FROM attempt_workspace_tasks"
                ),
            );
            let task = attempts
                .snapshot(|_, conn| sigo_bots::Attempts::all_tasks(conn))
                .await
                .unwrap()
                .remove(0);
            let (work, _) = attempts.read(&task).await.unwrap();
            let attempt = work.attempts[0].id.clone();
            let ended =
                sigo_bots::AttemptInput::System(sigo_bots::SystemEvent::TerminalLost { attempt });
            let mut written = String::new();
            let mut take = async || {
                while let Some(write) = attempts.pending_workspace_writes().await.unwrap().pop() {
                    written.push_str(&write.payload.to_string());
                    attempts.ack_workspace_write(write.id).await.unwrap();
                }
            };
            take().await;
            let event = sigo_bots::EventId::new("end");
            attempts.apply(&task, event, ended).await.unwrap();
            take().await;
            assert!(written.contains(r#""outcome":"lost""#), "{written}");
            for private in ["private", picture.as_str(), &base64(&png(1))] {
                assert!(!written.contains(private), "{written}");
            }
            office.stop().await;
        },
    );
}
