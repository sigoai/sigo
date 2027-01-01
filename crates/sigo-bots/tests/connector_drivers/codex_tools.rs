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
/// request. `$cell` in an item is the id of the script that the last `exec` left running.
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
        &rest[..rest.find(|c: char| !c.is_ascii_alphanumeric()).unwrap()]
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
    for event in [
        json!({ "type": "response.created", "response": { "id": "resp" } }),
        json!({ "type": "response.output_item.done", "output_index": 0, "item": item }),
        json!({ "type": "response.completed", "response": response }),
    ] {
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
    json!({ "type": "message", "role": "assistant",
        "content": [{ "type": "output_text", "text": text, "annotations": [] }] })
}

/// Puts `program` where the Bot finds its Codex.
fn install(root: &Root, program: &str) -> Arc<CliModelAccess> {
    let executable = root.0.join("codex");
    fs::write(&executable, program).unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    Arc::new(CliModelAccess { executable })
}

impl Bench {
    async fn send(&self, operation_id: &str) {
        let message = SendBotMessageRequest {
            wanted_at: None,
            conversation_id: self.bot_id.clone(),
            bot_id: self.bot_id.clone(),
            text: "Find the tool".to_owned(),
            operation_id: operation_id.to_owned(),
            untrusted_source: String::new(),
            opens_conversation: false,
            attachment_ids: Vec::new(),
        };
        self.state.turns.send_message(message).await.unwrap();
    }

    /// Waits for `reply`. A turn that fails ends the test with what its card says. The real Codex
    /// takes more than 20 s to start on a busy computer.
    async fn answers(&self, reply: &str) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(120);
        loop {
            let said = self.main().await.items;
            if said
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

/// The events are those of Codex 0.180.0 in a new session and in its resume. In both, the model
/// called a tool of Sigo from `exec`, left a script running and took its end with `wait`.
#[tokio::test(flavor = "multi_thread")]
async fn a_codex_turn_goes_on_after_a_tool_call_in_a_new_session_and_in_a_resumed_one() {
    let root = Root::new();
    let codex = install(
        &root,
        &format!(
            r#"#!/bin/sh
cat > /dev/null
printf '%s\n' "$@" >> "{root}/args"
curl -sS -X POST "$SIGO_MCP_URL" -H "Authorization: Bearer $SIGO_MCP_TOKEN" -d '{{"jsonrpc":"2.0",
  "id":1,"method":"tools/call","params":{{"name":"connectors_search_tools",
  "arguments":{{"query":"create issue"}}}}}}' >> "{root}/replies"
if [ "$2" = resume ]; then session=resumed; else session=new; fi
cat "{fixtures}/codex_${{session}}_session.jsonl"
"#,
            root = root.0.display(),
            fixtures = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures"),
        ),
    );
    let bench = Bench::create(&root.0, codex).await;
    bench.send("new").await;
    bench.answers("Found it.").await;
    bench.send("resumed").await;
    bench.answers("Found it again.").await;
    bench.state.shutdown();

    let count = |file: &str, text: &str| {
        let written = fs::read_to_string(root.0.join(file)).unwrap();
        written.matches(text).count()
    };
    assert_eq!(count("replies", "create issue fits CreateIssue"), 2);
    for setting in [
        "-c\nfeatures.code_mode.excluded_tool_namespaces=[\"functions\"]\n",
        "-c\nfeatures.code_mode.direct_only_tool_namespaces=[\"mcp__sigo\"]\n",
    ] {
        assert_eq!(count("args", setting), 2, "{setting}");
    }
}

/// What a model can do in one turn of the real Codex, through Sigo: call a tool of Sigo, look at
/// the tools inside `exec`, test a guess about a file there, and use `wait`. No model is asked and
/// nothing of the owner is read: Codex gets a home of its own and the scripted model.
#[tokio::test(flavor = "multi_thread")]
async fn the_real_codex_calls_the_tools_of_sigo_and_cannot_look_at_files() {
    let Some(codex) = codex_to_test() else { return };
    let root = Root::new();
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
    let turn = |reply| {
        [
            calls(
                Some("mcp__sigo"),
                "connectors_search_tools",
                &json!({ "query": "create issue" }),
            ),
            script(&look),
            script(slow),
            calls(None, "wait", &json!({ "cell_id": "$cell" })),
            says(reply),
        ]
    };
    let items = [turn("Found it."), turn("Found it again.")].concat();
    let (url, requests) = codex_model(items).await;
    let home = root.0.join("home");
    fs::create_dir(&home).unwrap();
    // The proxy is a closed port, so that Codex reaches nothing but the model and Sigo.
    let codex = install(
        &root,
        &format!(
            r#"#!/bin/sh
export HOME="{home}" CODEX_HOME="{home}" CODEX_API_KEY=test
export HTTPS_PROXY=http://127.0.0.1:9 NO_PROXY=127.0.0.1
command=$1
shift
if [ "$1" = resume ]; then command="exec resume"; shift; fi
exec "{codex}" $command -c 'openai_base_url="{url}"' "$@"
"#,
            home = home.display(),
            codex = codex.display(),
        ),
    );
    let bench = Bench::create(&root.0, codex).await;
    for (operation_id, reply) in [("new", "Found it."), ("resumed", "Found it again.")] {
        bench.send(operation_id).await;
        bench.answers(reply).await;

        let request = requests.lock().unwrap().last().unwrap().clone();
        let outputs: Vec<String> = request["input"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["type"].as_str().unwrap().ends_with("_call_output"))
            .map(|item| item["output"].to_string())
            .collect();
        let [.., found, looked, _, waited] = outputs.as_slice() else {
            panic!("{outputs:?}");
        };
        assert!(found.contains("create issue fits CreateIssue"), "{found}");
        // A new name here is a new ability of the Bot. Look at it before you add it.
        let tools = "\"clock__curr_time,message_user__request_user_input\"";
        assert!(looked.contains(tools), "{looked}");
        assert!(
            looked.contains("tools.apply_patch is not a function"),
            "{looked}"
        );
        assert!(waited.contains("\"waited\""), "{waited}");
    }
    bench.state.shutdown();
}
