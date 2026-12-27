use sigo_live_preview::{PreviewResult, PreviewRuntime};
use sigo_rpc::Trailer;
use sigo_types::{
    BoxFuture,
    id::{AttemptId, BotId},
};

use crate::RuntimeSupervisor;

impl PreviewRuntime for RuntimeSupervisor {
    fn prepare<'a>(
        &'a self,
        bot: &'a BotId,
        attempt: &'a AttemptId,
        wake: bool,
    ) -> BoxFuture<'a, Result<PreviewResult, Trailer>> {
        Box::pin(async move {
            self.prepare_live_preview(bot, attempt, wake)
                .await
                .map_err(Into::into)
        })
    }
}
