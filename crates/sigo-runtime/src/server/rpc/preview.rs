use sigo_bots::LivePreview;
use sigo_protocol::runtime::v1::PrepareLivePreviewResponse;

pub(crate) fn to_response(preview: LivePreview) -> PrepareLivePreviewResponse {
    let (reason, note) = match preview {
        LivePreview::Ready {
            bot,
            attempt,
            title,
            target_url,
            terminal,
        } => {
            let (terminal_core_id, terminal_address) = terminal
                .map(|terminal| {
                    (
                        terminal.core_id.into_inner(),
                        terminal.terminal_id.into_inner(),
                    )
                })
                .unzip();
            return PrepareLivePreviewResponse {
                ok: true,
                attempt_id: Some(attempt.as_str().to_owned()),
                bot_id: Some(bot.into_inner()),
                title: Some(title),
                target_url: Some(target_url),
                terminal_core_id,
                terminal_address,
                ..Default::default()
            };
        }
        LivePreview::NotFound => ("not_found", None),
        LivePreview::NotPreviewable { note } => ("not_previewable", note),
        LivePreview::Asleep { note } => ("asleep", note),
        LivePreview::InvalidTarget => (
            "invalid_target",
            Some("Preview target must be a local environment service.".to_owned()),
        ),
    };
    PrepareLivePreviewResponse {
        reason: Some(reason.to_owned()),
        note,
        ..Default::default()
    }
}
