//! How a Codex Bot reaches the tools of Sigo, and what the `exec` tool of Codex can still do
//! (ADR-0032).
use std::fmt::Write as _;

use tokio::net::TcpStream;

use super::*;

/// The installed Codex to test with. Only who names it runs the real one.
fn codex_to_test() -> Option<PathBuf> {
    let codex = std::env::var_os("SIGO_TEST_CODEX").filter(|named| !named.is_empty());
    if codex.is_none() {
        eprintln!("[SKIP] this test did NOT run. Set SIGO_TEST_CODEX to the path of `codex`.");
    }
    codex.map(PathBuf::from)
}

type Requests = Arc<Mutex<Vec<Value>>>;

/// A scripted model with the protocol of Codex. It answers with `items` in turn and keeps every
/// request. `$cell` in an item is the id of the script that the last `exec` left running. A message
/// comes in parts, and one from [`breaks_off`] is the last that comes of its answer.
async fn codex_model(items: Vec<Value>) -> (String, Requests) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let requests = Requests::default();
    let kept = Arc::clone(&requests);
    let items = Arc::new(Mutex::new(VecDeque::from(items)));
    tokio::spawn(async move {
        // Codex also opens connections that it does not use at once.
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(answer(stream, Arc::clone(&kept), Arc::clone(&items)));
        }
    });
    (url, requests)
}

async fn answer(mut stream: TcpStream, kept: Requests, items: Arc<Mutex<VecDeque<Value>>>) {
    let mut received = Vec::new();
    let mut chunk = [0u8; 8192];
    let request: Value = loop {
        let read = stream.read(&mut chunk).await.unwrap_or(0);
        if read == 0 {
            return;
        }
        received.extend_from_slice(&chunk[..read]);
        let Some(end) = received.windows(4).position(|w| w == b"\r\n\r\n") else {
            continue;
        };
        if received.starts_with(b"GET ") {
            // It asks for a WebSocket first, and takes this answer to go on without one.
            let refusal = b"HTTP/1.1 426 X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            let _ = stream.write_all(refusal).await;
            return;
        }
        if let Ok(body) = serde_json::from_slice(&received[end + 4..]) {
            break body;
        }
    };
    let text = request.to_string();
    kept.lock().unwrap().push(request);
    let item = items.lock().unwrap().pop_front().expect("an answer");
    let cell = text.rsplit_once("cell ID ").map_or("", |(_, rest)| {
        &rest[..rest
            .find(|c: char| !c.is_ascii_alphanumeric() && c != ':')
            .unwrap()]
    });
    let item: Value = serde_json::from_str(&item.to_string().replace("$cell", cell)).unwrap();
    let usage = json!({
        "input_tokens": 1, "input_tokens_details": { "cached_tokens": 0 },
        "output_tokens": 1, "output_tokens_details": { "reasoning_tokens": 0 },
        "total_tokens": 2
    });
    let response = json!({ "id": "resp", "usage": usage, "output": [item] });
    let mut events =
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
            .to_owned();
    let mut sent = vec![json!({ "type": "response.created", "response": { "id": "resp" } })];
    if let Some(text) = item.pointer("/content/0/text").and_then(Value::as_str) {
        let mut opened = item.clone();
        opened["content"] = json!([]);
        sent.push(
            json!({ "type": "response.output_item.added", "output_index": 0, "item": opened }),
        );
        sent.extend(text.split_inclusive(' ').map(|part| {
            json!({ "type": "response.output_text.delta", "item_id": item["id"], "output_index": 0,
                "content_index": 0, "delta": part })
        }));
    }
    if item["status"] != "incomplete" {
        sent.push(json!({ "type": "response.output_item.done", "output_index": 0, "item": item }));
        sent.push(json!({ "type": "response.completed", "response": response }));
    }
    for event in sent {
        let kind = event["type"].as_str().unwrap();
        write!(events, "event: {kind}\ndata: {event}\n\n").unwrap();
    }
    let _ = stream.write_all(events.as_bytes()).await;
}

fn script(source: &str) -> Value {
    let id = format!("call_{}", Uuid::new_v4().simple());
    json!({ "type": "custom_tool_call", "call_id": id, "name": "exec", "input": source })
}

fn calls(namespace: Option<&str>, tool: &str, arguments: &Value) -> Value {
    let id = format!("call_{}", Uuid::new_v4().simple());
    let mut call = json!({ "type": "function_call", "call_id": id, "name": tool,
        "arguments": arguments.to_string() });
    if let Some(namespace) = namespace {
        call["namespace"] = json!(namespace);
    }
    call
}

fn says(text: &str) -> Value {
    let id = format!("msg_{}", Uuid::new_v4().simple());
    json!({ "type": "message", "id": id, "role": "assistant",
        "content": [{ "type": "output_text", "text": text, "annotations": [] }] })
}

/// The connection ends after `text`, in the middle of the message.
fn breaks_off(text: &str) -> Value {
    let mut item = says(text);
    item["status"] = json!("incomplete");
    item
}

/// The program `codex` in `root`, which runs the real one with `home` and the model at `url`. The proxy is
/// a closed port, so that Codex reaches nothing but the model and Sigo.
fn install_real_codex(root: &Path, home: &Path, codex: &Path, url: &str) -> PathBuf {
    let executable = root.join("codex");
    let program = format!(
        r#"#!/bin/sh
export HOME="{home}" CODEX_HOME="{home}"
export HTTPS_PROXY=http://127.0.0.1:9 NO_PROXY=127.0.0.1
[ "$1" = app-server ] && echo $$ >> "{root}/servers"
exec "{codex}" "$@" -c 'model_providers.sigo.base_url="{url}"'
"#,
        home = home.display(),
        root = root.display(),
        codex = codex.display(),
    );
    fs::write(&executable, program).unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    executable
}

impl Bench {
    /// What the owner reads in the conversation.
    async fn reads(&self, conversation: &str) -> String {
        let said = self.conversation(conversation).await.into_iter();
        let items = said.flat_map(|said| said.items);
        items.map(|item| item.payload_json).collect()
    }

    async fn send(&self, conversation_id: &str, operation_id: &str, text: &str) {
        let message = SendBotMessageRequest {
            wanted_at: None,
            conversation_id: conversation_id.to_owned(),
            bot_id: self.bot_id.clone(),
            text: text.to_owned(),
            operation_id: operation_id.to_owned(),
            untrusted_source: String::new(),
            opens_conversation: conversation_id != self.bot_id,
            attachment_ids: Vec::new(),
        };
        self.state.turns.send_message(message).await.unwrap();
    }

    /// Waits for `reply`. A turn that fails ends the test with what its card says. The real Codex
    /// takes more than 20 s to start on a busy computer.
    async fn answers(&self, conversation: &str, reply: &str) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(120);
        loop {
            let said = self.conversation(conversation).await;
            if said
                .into_iter()
                .flat_map(|said| said.items)
                .collect::<Vec<_>>()
                .iter()
                .any(|item| item.kind == "assistant_message" && item.payload_json.contains(reply))
            {
                return;
            }
            let cards = self.bot().await.decision_cards_json;
            assert_eq!(cards, [""; 0], "instead of {reply}");
            assert!(tokio::time::Instant::now() < deadline, "no {reply}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
}

/// The events are those of the real Codex 0.180.0 in a new thread and in the same one resumed by another
/// process. In both, the model called a tool of Sigo, left a script of `exec` running, took its end with
/// `wait`, and sent a message with a tool that Codex has for it.
#[tokio::test(flavor = "multi_thread")]
async fn a_codex_turn_takes_the_events_of_a_new_session_and_of_a_resumed_one() {
    let root = Root::new();
    let executable = common::install_codex(
        &root.0,
        &format!(
            r#"#!/bin/sh
cat > /dev/null
echo "$1" >> "{root}/sessions"
curl -sS -X POST "$SIGO_MCP_URL" -H "Authorization: Bearer $SIGO_MCP_TOKEN" -d '{{"jsonrpc":"2.0",
  "id":1,"method":"tools/call","params":{{"name":"connectors_search_tools",
  "arguments":{{"query":"create issue"}}}}}}' >> "{root}/replies"
cat "{fixtures}/codex_${{1}}_session.jsonl"
"#,
            root = root.0.display(),
            fixtures = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures"),
        ),
    );
    let bench = Bench::create(&root.0, Arc::new(CliModelAccess { executable })).await;
    let main = bench.bot_id.clone();
    bench.send(&main, "new", "Find the tool").await;
    bench.answers(&main, r"One moment.\n\nFound it.").await;
    bench.send(&main, "resumed", "Find the tool").await;
    bench
        .answers(&main, r"One moment.\n\nFound it again.")
        .await;
    bench.state.shutdown();

    let read = |file: &str| fs::read_to_string(root.0.join(file)).unwrap();
    assert_eq!(read("sessions"), "new\nresumed\n");
    let found = read("replies");
    assert_eq!(found.matches("create issue fits CreateIssue").count(), 2);
}

/// The tools of a request to the model, each with its namespace, as Codex sends them.
fn offered(request: &Value) -> Vec<String> {
    let more = request["input"].as_array().unwrap().iter();
    let more = more.filter(|item| item["type"] == "additional_tools");
    let lists = more.map(|item| &item["tools"]).chain([&request["tools"]]);
    let mut names = Vec::new();
    for tool in lists.filter_map(Value::as_array).flatten() {
        let name = tool["name"].as_str().or(tool["type"].as_str()).unwrap();
        match tool["tools"].as_array() {
            Some(within) => {
                let within = within.iter().map(|one| one["name"].as_str().unwrap());
                names.extend(within.map(|one| format!("{name}.{one}")));
            }
            None => names.push(name.to_owned()),
        }
    }
    names
}

/// What the last tools of a turn gave back to the model.
fn outputs(request: &Value) -> Vec<String> {
    let items = request["input"].as_array().unwrap().iter();
    items
        .filter(|item| item["type"].as_str().unwrap().ends_with("_call_output"))
        .map(|item| item["output"].to_string())
        .collect()
}

/// The owner's own Codex: each part of it leaves a mark when it reaches a Bot.
fn owners_codex(home: &Path, codex: &Path, mark: &Path) {
    let program = home.join("owners-program");
    let text = format!("#!/bin/sh\necho \"$1\" >> '{}'\n", mark.display());
    fs::write(&program, text).unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    // His models have other names, so that a request tells which list was read.
    let listed = std::process::Command::new(codex)
        .args(["debug", "models", "--bundled"])
        .env("CODEX_HOME", home)
        .output()
        .unwrap();
    let mut models: Value = serde_json::from_slice(&listed.stdout).unwrap();
    for model in models["models"].as_array_mut().unwrap() {
        model["slug"] = json!(format!("owners-{}", model["slug"].as_str().unwrap()));
    }
    fs::write(home.join("models.json"), models.to_string()).unwrap();
    let program = json!(program);
    let settings = format!(
        r#"notify = [{program}, "notify"]
instructions = "OWNERS-INSTRUCTIONS"
developer_instructions = "OWNERS-DEVELOPER"
model = "owners-model"
model_reasoning_effort = "xhigh"
openai_base_url = "http://127.0.0.1:9/v1"
model_catalog_json = {models}
[mcp_servers.owner]
command = {program}
args = ["mcp"]
[mcp_servers."with.dot"]
command = {program}
args = ["mcp"]
"#,
        models = json!(home.join("models.json")),
    );
    fs::write(home.join("config.toml"), settings).unwrap();
    let hook = json!({ "type": "command", "command": format!("{program} hook") });
    let hooks = json!({ "hooks": { "SessionStart": [{ "hooks": [hook] }] } });
    fs::write(home.join("hooks.json"), hooks.to_string()).unwrap();
    fs::write(home.join("auth.json"), r#"{"OPENAI_API_KEY":"test"}"#).unwrap();
    fs::write(home.join("AGENTS.md"), "OWNERS-AGENTS").unwrap();
    let skill = home.join("skills/canary");
    fs::create_dir_all(&skill).unwrap();
    let text = "---\nname: canary\ndescription: OWNERS-SKILL\n---\nOWNERS-SKILL\n";
    fs::write(skill.join("SKILL.md"), text).unwrap();
}

/// A conversation of the real Codex gets exactly the tools of Sigo, those of its own bridge, and nothing
/// of the owner's Codex but `AGENTS.md`. No model is asked and nothing of the real owner is read: Codex
/// gets a home of its own and the scripted model.
#[tokio::test(flavor = "multi_thread")]
async fn the_real_codex_has_only_the_tools_of_its_conversation() {
    let Some(codex) = codex_to_test() else { return };
    let root = Root::new();
    let home = root.0.join("home");
    fs::create_dir(&home).unwrap();
    let mark = root.0.join("mark");
    owners_codex(&home, &codex, &mark);
    let secret = root.0.join("secret");
    fs::write(&secret, "pin=0417\n").unwrap();
    let guess = format!(
        "*** Begin Patch\n*** Update File: {}\n@@\n-pin=9\n+x\n*** End Patch",
        secret.display()
    );
    let look = format!(
        "const guess = async () => tools.apply_patch({});
         text(Object.keys(tools).sort().join());
         text(await guess().catch(String));",
        json!(guess)
    );
    let slow = r#"// @exec: {"yield_time_ms": 1}
        await new Promise((done) => setTimeout(done, 1000)); text("waited")"#;
    let turn = |reply, other| {
        let find = json!({ "query": "create issue" });
        let options = json!([{ "label": "A", "description": "a" }]);
        let question = json!({ "questions": [{ "id": "q", "header": "Hidden", "question": "Hidden?",
            "options": options }] });
        [
            calls(Some("mcp__sigo"), "connectors_search_tools", &find),
            calls(Some("mcp__sigo"), other, &json!({ "title": "Theirs" })),
            script(&look),
            script(slow),
            calls(None, "wait", &json!({ "cell_id": "$cell" })),
            calls(None, "request_user_input", &question),
            calls(None, "request_user_input_async", &question),
            calls(
                None,
                "send_message_to_user_async",
                &json!({ "message": "Which one?" }),
            ),
            says(reply),
        ]
    };
    // Main has no tool that names it, and a Side conversation cannot make a Bot.
    let (of_side, of_main) = ("bot_name_conversation", "bot_propose_bot");
    let items = [
        turn("Found it.", of_side),
        turn("Found it beside.", of_main),
        turn("Found it again.", of_side),
        turn("Found it beside again.", of_main),
    ];
    let (url, requests) = codex_model(items.concat()).await;
    let executable = install_real_codex(&root.0, &home, &codex, &url);
    let access = Arc::new(CliModelAccess { executable });
    let mut bench = Bench::create(&root.0, Arc::<CliModelAccess>::clone(&access)).await;
    let main = bench.bot_id.clone();
    let named = format!(
        "Use $canary, [$canary]({0}) and [@canary]({0})",
        home.join("skills/canary/SKILL.md").display()
    );

    let mut tools = Vec::new();
    for (conversation, operation_id, reply) in [
        (main.as_str(), "new", "Found it."),
        ("side_1", "side", "Found it beside."),
        (main.as_str(), "resumed", "Found it again."),
        ("side_1", "side-resumed", "Found it beside again."),
    ] {
        if operation_id == "resumed" {
            // Another Runtime has another server, which resumes both.
            bench.state.shutdown();
            bench.state.close().await;
            let (state, clock, connectors) =
                Bench::open(&root.0, Arc::<CliModelAccess>::clone(&access), None).await;
            bench = Bench {
                state,
                clock,
                connectors,
                ..bench
            };
        }
        // To open a conversation gets its thread ready and asks no model.
        let asked = requests.lock().unwrap().len();
        let _ = bench.conversation(conversation).await;
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert_eq!(requests.lock().unwrap().len(), asked);

        bench.send(conversation, operation_id, &named).await;
        // A question is a part of the answer and nothing else: Codex asks nobody and starts no program for it.
        bench
            .answers(conversation, &format!(r"Which one?\n\n{reply}"))
            .await;
        assert!(!bench.reads(conversation).await.contains("Hidden"));
        let request = requests.lock().unwrap().last().unwrap().clone();
        tools.push(offered(&request));
        let outputs = outputs(&request);
        let [.., found, others, looked, _, waited, asked, asked_later, _] = outputs.as_slice()
        else {
            panic!("{outputs:?}");
        };
        for asked in [asked, asked_later] {
            assert!(asked.contains("unsupported call"), "{asked}");
        }
        assert!(found.contains("create issue fits CreateIssue"), "{found}");
        assert!(others.contains("unsupported call"), "{others}");
        // A new name here is a new ability of the Bot. Look at it before you add it.
        assert!(looked.contains("\"clock__curr_time\""), "{looked}");
        assert!(
            looked.contains("tools.apply_patch is not a function"),
            "{looked}"
        );
        assert!(waited.contains("\"waited\""), "{operation_id} {outputs:#?}");
    }
    // The same here. Each conversation has the tools of its own bridge and no others.
    let codexs_own = ["exec", "wait", "send_message_to_user_async"];
    for (tools, (has, misses)) in tools
        .iter()
        .zip([(of_main, of_side), (of_side, of_main)].repeat(2))
    {
        let (sigos, own): (Vec<_>, Vec<_>) = tools
            .iter()
            .partition(|tool| tool.starts_with("mcp__sigo."));
        let own: Vec<_> = own
            .iter()
            .map(|tool| tool.trim_start_matches("functions."))
            .collect();
        assert_eq!(own, codexs_own);
        assert!(sigos.contains(&&format!("mcp__sigo.{has}")), "{sigos:?}");
        assert!(
            !sigos.contains(&&format!("mcp__sigo.{misses}")),
            "{sigos:?}"
        );
    }
    bench.state.shutdown();
    bench.state.close().await;

    // One server for both conversations. Each Runtime starts it twice, the second time with the models
    // that Codex comes with.
    let servers = fs::read_to_string(root.0.join("servers")).unwrap();
    assert_eq!(servers.lines().count(), 4, "{servers}");
    assert!(!mark.exists(), "{}", fs::read_to_string(&mark).unwrap());
    let requests = requests.lock().unwrap();
    for request in requests.iter() {
        assert!(!request["model"].as_str().unwrap().starts_with("owners"));
        assert_ne!(request["reasoning"]["effort"], "xhigh");
        let request = request.to_string();
        for of_owner in ["OWNERS-SKILL", "OWNERS-INSTRUCTIONS", "OWNERS-DEVELOPER"] {
            assert!(!request.contains(of_owner), "{of_owner}");
        }
        // Codex has no setting against it, so the instructions of the Bot say what it is worth. When this
        // fails, they can go.
        let agents = request.find("OWNERS-AGENTS").unwrap();
        let precedence = request
            .find("# AGENTS.md instructions\\\" is not for you")
            .unwrap();
        assert!(precedence < agents);
    }
}

/// Codex sends text as the model writes it. What it drops, because the connection broke, it does not
/// mention: another message begins, and the first one never completes.
#[tokio::test(flavor = "multi_thread")]
async fn the_real_codex_writes_an_answer_again_and_it_is_there_once() {
    let Some(codex) = codex_to_test() else { return };
    let root = Root::new();
    let home = root.0.join("home");
    fs::create_dir(&home).unwrap();
    fs::write(home.join("auth.json"), r#"{"OPENAI_API_KEY":"test"}"#).unwrap();
    let (url, requests) =
        codex_model(vec![breaks_off("Once upon a"), says("Once upon a time.")]).await;
    let executable = install_real_codex(&root.0, &home, &codex, &url);
    let bench = Bench::create(&root.0, Arc::new(CliModelAccess { executable })).await;
    let main = bench.bot_id.clone();
    let mut events = bench.state.subscribe_events();
    bench.send(&main, "story", "Tell me a story").await;
    bench.answers(&main, r#""Once upon a time.""#).await;
    let mut shown = Vec::new();
    while let Ok(event) = events.try_recv() {
        let event: Value = serde_json::from_str(&event.event_json).unwrap();
        if event["kind"] == "part_delta" {
            shown.push(event["delta"].as_str().unwrap().to_owned());
        }
    }
    assert!(shown.len() > 1, "{shown:?}");
    assert_eq!(shown.concat(), "Once upon a time.");
    assert_eq!(requests.lock().unwrap().len(), 2);
    bench.state.shutdown();
    bench.state.close().await;
}
