//! What Sigo learns about the sight of a model on a custom endpoint (SIGO-1497), over HTTPS from a
//! local endpoint that takes the place of the vendor.

use std::io::{Read, Write};
use std::net::TcpListener as StdListener;
use std::sync::{Arc, Mutex};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject};
use serde_json::{Value, json};

use super::*;

/// What the model behind the endpoint does with a picture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Sight {
    /// Names what is in it.
    Sees,
    /// Takes the request and never looks at the picture.
    Ignores,
    /// Refuses the request.
    Refuses,
    /// Is broken now.
    Fails,
}

struct Endpoint {
    base_url: String,
    certificate: PathBuf,
    sight: Arc<Mutex<Sight>>,
    /// The model of each request with a picture.
    asked: Arc<Mutex<Vec<String>>>,
    dir: PathBuf,
}

impl Drop for Endpoint {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

impl Endpoint {
    fn start(sight: Sight) -> Self {
        let dir = std::env::temp_dir().join(format!("sigo-sight-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let (key, certificate) = (dir.join("key.pem"), dir.join("cert.pem"));
        let made = Command::new("openssl")
            .args([
                "req", "-x509", "-newkey", "rsa:2048", "-days", "1", "-nodes",
            ])
            .args(["-subj", "/CN=127.0.0.1"])
            .args(["-addext", "subjectAltName=IP:127.0.0.1"])
            .arg("-keyout")
            .arg(&key)
            .arg("-out")
            .arg(&certificate)
            .output()
            .unwrap();
        assert!(made.status.success(), "{made:?}");
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let tls = rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![CertificateDer::from_pem_file(&certificate).unwrap()],
                PrivateKeyDer::from_pem_file(&key).unwrap(),
            )
            .unwrap();
        let tls = Arc::new(tls);
        let listener = StdListener::bind("127.0.0.1:0").unwrap();
        let base_url = format!("https://{}/v1", listener.local_addr().unwrap());
        let sight = Arc::new(Mutex::new(sight));
        let asked = Arc::new(Mutex::new(Vec::new()));
        let (sight_now, log) = (Arc::clone(&sight), Arc::clone(&asked));
        std::thread::spawn(move || {
            for socket in listener.incoming() {
                let connection = rustls::ServerConnection::new(Arc::clone(&tls)).unwrap();
                let mut stream = rustls::StreamOwned::new(connection, socket.unwrap());
                let Some((path, body)) = read_request(&mut stream) else {
                    continue;
                };
                let picture = picture_in(&body);
                if picture.is_some() {
                    let model = body["model"].as_str().unwrap().to_owned();
                    log.lock().unwrap().push(model);
                }
                let sight = *sight_now.lock().unwrap();
                let (status, answer) = answer(&path, picture.as_deref(), sight);
                let answer = answer.to_string();
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{answer}",
                    answer.len()
                );
                stream.conn.send_close_notify();
                let _ = stream.flush();
            }
        });
        Self {
            base_url,
            certificate,
            sight,
            asked,
            dir,
        }
    }

    fn now(&self, sight: Sight) {
        *self.sight.lock().unwrap() = sight;
    }

    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut self.asked.lock().unwrap())
    }
}

fn read_request(stream: &mut impl Read) -> Option<(String, Value)> {
    let (mut seen, mut buffer) = (Vec::new(), [0; 8192]);
    loop {
        let read = stream.read(&mut buffer).ok().filter(|read| *read > 0)?;
        seen.extend_from_slice(&buffer[..read]);
        let Some(end) = seen.windows(4).position(|four| four == b"\r\n\r\n") else {
            continue;
        };
        let head = String::from_utf8_lossy(&seen[..end]).to_ascii_lowercase();
        let length = head
            .lines()
            .find_map(|line| line.strip_prefix("content-length:")?.trim().parse().ok())
            .unwrap_or(0);
        if seen.len() >= end + 4 + length {
            let path = head.split_whitespace().nth(1)?.to_owned();
            return Some((path, serde_json::from_slice(&seen[end + 4..]).ok()?));
        }
    }
}

/// The bytes of the picture in the last message, in the form of either API.
fn picture_in(body: &Value) -> Option<Vec<u8>> {
    body["messages"][0]["content"]
        .as_array()?
        .iter()
        .find_map(|part| {
            let data = part["image_url"]["url"]
                .as_str()
                .and_then(|url| url.strip_prefix("data:image/png;base64,"))
                .or_else(|| part["source"]["data"].as_str())?;
            STANDARD.decode(data).ok()
        })
}

/// Looks at the pixels, so that a picture which arrives broken is not seen.
fn colors_of(picture: &[u8]) -> String {
    let picture = image::load_from_memory(picture).unwrap().to_rgb8();
    let name = |x| match picture.get_pixel(x, picture.height() / 2).0 {
        [red, _, blue] if blue > 200 && red < 50 => "Blue",
        [red, green, _] if red > 200 && green > 180 => "yellow",
        other => panic!("{other:?}"),
    };
    format!("{} and {}.", name(2), name(picture.width() - 3))
}

fn answer(path: &str, picture: Option<&[u8]>, sight: Sight) -> (u16, Value) {
    let anthropic = path.ends_with("/messages");
    let Some(picture) = picture else {
        return if anthropic {
            (
                200,
                json!({"content": [{"type": "tool_use", "id": "t", "name": "x", "input": {}}]}),
            )
        } else {
            (
                200,
                json!({"choices": [{"message": {"tool_calls": [{"id": "t"}]}}]}),
            )
        };
    };
    let text = match sight {
        Sight::Sees => colors_of(picture),
        Sight::Ignores => "none".to_owned(),
        Sight::Refuses => {
            return (
                400,
                json!({"error": {"message": "image input is not supported"}}),
            );
        }
        Sight::Fails => return (503, json!({"error": {"message": "try later"}})),
    };
    if anthropic {
        (200, json!({"content": [{"type": "text", "text": text}]}))
    } else {
        (200, json!({"choices": [{"message": {"content": text}}]}))
    }
}

struct Host {
    session: MuxSession,
    daemon: DaemonGuard,
    rpc: RpcClient,
}

impl Host {
    async fn start(endpoint: &Endpoint) -> Self {
        let certificate = endpoint.certificate.to_str().unwrap().to_owned();
        let (daemon, _, socket) = spawn_daemon(&[
            ("NODE_EXTRA_CA_CERTS", certificate),
            ("SIGO_CUSTOM_ENDPOINT_ALLOW_LOOPBACK", "1".to_owned()),
        ]);
        let (session, rpc) = connect_rpc(&socket).await;
        Self {
            session,
            daemon,
            rpc,
        }
    }

    fn stop(self) {
        self.session.close("test done");
        drop(self.daemon);
    }

    async fn new_bot(&self) -> String {
        let created: CreateBotResponse = self
            .rpc
            .unary(
                bots_service::methods::CREATE_BOT,
                &CreateBotRequest {
                    name: "Ada".to_owned(),
                    preset: "blank".to_owned(),
                    avatar: Some(BotAvatar { seed: 4, tone: 2 }),
                    runtime: "local".to_owned(),
                    agent_driver: "claude-code".to_owned(),
                    ..Default::default()
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        created.bot.unwrap().id
    }

    /// Returns the ID of the credential.
    async fn connect(&self, endpoint: &Endpoint, protocol: &str, model: &str, bot: &str) -> String {
        let connected: ConnectCustomEndpointResponse = self
            .rpc
            .unary(
                model_access_service::methods::CONNECT_CUSTOM_ENDPOINT,
                &ConnectCustomEndpointRequest {
                    base_url: endpoint.base_url.clone(),
                    protocol: protocol.to_owned(),
                    api_key: String::new(),
                    model_id: model.to_owned(),
                    bot_id: bot.to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        connected.credential.unwrap().id
    }

    async fn choose(&self, bot: &str, credential: &str, model: &str) {
        let _: UpdateSlotsResponse = self
            .rpc
            .unary(
                model_access_service::methods::UPDATE_SLOTS,
                &UpdateSlotsRequest {
                    bot_id: bot.to_owned(),
                    brain: Some(ModelSlotTarget {
                        mode: "custom_https".to_owned(),
                        provider: "custom".to_owned(),
                        model_id: model.to_owned(),
                        credential_id: credential.to_owned(),
                        ..Default::default()
                    }),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
    }

    async fn check(&self, credential: &str) {
        let checked: RecheckCredentialResponse = self
            .rpc
            .unary(
                model_access_service::methods::RECHECK_CREDENTIAL,
                &RecheckCredentialRequest {
                    credential_id: credential.to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(checked.ok);
    }

    async fn sees_images(&self, bot: &str) -> Option<bool> {
        let overview: GetOverviewResponse = self
            .rpc
            .unary(
                model_access_service::methods::GET_OVERVIEW,
                &GetOverviewRequest {
                    bot_id: bot.to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        overview.bot_sees_images
    }
}

#[tokio::test]
async fn a_custom_model_is_asked_once_when_it_is_chosen_and_the_answer_is_kept() {
    let endpoint = Endpoint::start(Sight::Sees);
    let host = Host::start(&endpoint).await;
    let bot = host.new_bot().await;

    let credential = host
        .connect(&endpoint, "openai-completions", "seeing", &bot)
        .await;
    assert_eq!(host.sees_images(&bot).await, Some(true));
    assert_eq!(endpoint.asked(), ["seeing"]);

    // Another model of the endpoint takes the request, and never looks at the picture.
    endpoint.now(Sight::Ignores);
    host.choose(&bot, &credential, "blind").await;
    assert_eq!(host.sees_images(&bot).await, Some(false));
    assert_eq!(endpoint.asked(), ["blind"]);

    // Both answers are kept, for every Bot.
    let other = host.new_bot().await;
    host.choose(&bot, &credential, "seeing").await;
    host.choose(&other, &credential, "blind").await;
    assert_eq!(host.sees_images(&bot).await, Some(true));
    assert_eq!(host.sees_images(&other).await, Some(false));
    assert_eq!(endpoint.asked(), [""; 0]);
    host.stop();
}

#[tokio::test]
async fn a_custom_model_that_gave_no_answer_cannot_see_and_is_asked_again() {
    let endpoint = Endpoint::start(Sight::Fails);
    let host = Host::start(&endpoint).await;
    let bot = host.new_bot().await;
    let credential = host
        .connect(&endpoint, "anthropic-messages", "gateway", &bot)
        .await;
    assert_eq!(host.sees_images(&bot).await, Some(false));

    // Chosen again.
    endpoint.now(Sight::Sees);
    host.choose(&bot, &credential, "gateway").await;
    assert_eq!(host.sees_images(&bot).await, Some(true));
    assert_eq!(endpoint.asked(), ["gateway", "gateway"]);

    // A check asks again as well. What was learned stays while the endpoint is broken.
    endpoint.now(Sight::Fails);
    host.check(&credential).await;
    assert_eq!(host.sees_images(&bot).await, Some(true));
    endpoint.now(Sight::Refuses);
    host.check(&credential).await;
    assert_eq!(host.sees_images(&bot).await, Some(false));
    assert_eq!(endpoint.asked(), ["gateway", "gateway"]);
    host.stop();
}
