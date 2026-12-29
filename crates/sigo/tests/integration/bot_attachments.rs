//! The real `sigo` reads pictures in a program of its own (SIGO-1490, ADR-0124).

use std::time::Duration;

use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_protocol::bots::v1::{
    BotAttachmentForm, BotAttachmentRef, BotAvatar, BotImage, BotsServiceClient, CreateBotRequest,
    ListBotsRequest, NewBotAttachment, PutBotAttachmentRequest, ReadBotAttachmentRequest,
    bot_attachment::Kind, put_bot_attachment_request::Target,
};
use sigo_rpc::{RpcCallOptions, RpcError};
use sigo_store::ensure_private_dir;
use sigo_types::error::codes;

use crate::runtime_host::{SpawnedDaemon, runtime_child_pids, temp_dir};

/// Noise, which no format makes smaller.
fn large_png() -> Vec<u8> {
    let mut state = 1_u32;
    let picture = image::RgbImage::from_fn(2200, 2000, |_, _| {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let [_, red, green, blue] = state.to_le_bytes();
        image::Rgb([red, green, blue])
    });
    let mut out = std::io::Cursor::new(Vec::new());
    picture.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

#[tokio::test]
async fn a_large_image_and_a_broken_one_go_through_the_real_program() {
    let root = temp_dir("sigo-attachment");
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    let daemon = SpawnedDaemon::start(&root, &state_dir, &root.join("absent-core.sock"), &[]);
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(3))
        .await
        .unwrap();
    let bots = BotsServiceClient::new(client.rpc().clone());
    let created = bots
        .create_bot(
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
    let bot = created.bot.unwrap().id;
    let runtime = runtime_child_pids(daemon.pid);
    let put = async |operation: &str, data: Vec<u8>| {
        let request = PutBotAttachmentRequest {
            bot_id: bot.clone(),
            target: Some(Target::New(NewBotAttachment {
                conversation_id: bot.clone(),
                operation_id: operation.to_owned(),
                name: "noise.png".to_owned(),
            })),
            data,
        };
        bots.put_bot_attachment(&request, RpcCallOptions::default())
            .await
    };

    let original = large_png();
    assert!(original.len() > 12 * 1024 * 1024, "{}", original.len());
    let (large, broken, listed) = tokio::join!(
        put("large", original.clone()),
        put("broken", original[..original.len() / 2].to_vec()),
        // The Runtime answers others meanwhile.
        bots.list_bots(&ListBotsRequest {}, RpcCallOptions::default()),
    );
    assert_eq!(listed.unwrap().bots.len(), 1);
    match broken.unwrap_err() {
        RpcError::Status { domain_code, .. } => {
            assert_eq!(domain_code, codes::ATTACHMENT_NOT_READABLE);
        }
        other => panic!("{other:?}"),
    }
    let attachment = large.unwrap().attachment.unwrap();
    let size = BotImage {
        width: 2200,
        height: 2000,
    };
    assert_eq!(attachment.kind, Some(Kind::Image(size)));

    let read = async |form: BotAttachmentForm| {
        let request = ReadBotAttachmentRequest {
            bot_id: bot.clone(),
            attachment: Some(BotAttachmentRef {
                conversation_id: bot.clone(),
                attachment_id: attachment.id.clone(),
            }),
            form: form.into(),
        };
        let options = RpcCallOptions::default();
        bots.read_bot_attachment(&request, options).await.unwrap()
    };
    let same = read(BotAttachmentForm::Original).await.data == original;
    assert!(same, "the bytes changed");
    let preview = read(BotAttachmentForm::Preview).await;
    let shown = image::load_from_memory(&preview.data).unwrap();
    assert_eq!((shown.width(), shown.height()), (512, 465));
    assert_eq!(runtime_child_pids(daemon.pid), runtime);
    daemon.stop();
    std::fs::remove_dir_all(root).unwrap();
}
