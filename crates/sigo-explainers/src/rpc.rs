//! Mount the Explainer services on the Host's authenticated RPC router.

use std::sync::Arc;

use sigo_access::DaemonAuthorizer;
use sigo_protocol::conversations::v1::NativeExplainerServiceServer;
use sigo_protocol::explainers::v1::{ExplainerPublicationServiceServer, ExplainerServiceServer};
use sigo_protocol::files::v1::SourceComparisonServiceServer;
use sigo_rpc::RpcRouter;

use crate::Explainers;
use crate::explainer_follow_ups::ExplainerFollowUps;
use crate::explainer_native::NativeExplainer;
use crate::explainer_outbox::ExplainerPublicationRpc;
use crate::source_comparison_rpc::SourceComparison;

impl Explainers {
    pub fn register(&self, router: RpcRouter<DaemonAuthorizer>) -> RpcRouter<DaemonAuthorizer> {
        router
            .with_service(SourceComparisonServiceServer::new(SourceComparison::new(
                Arc::clone(&self.0),
            )))
            .with_service(ExplainerPublicationServiceServer::new(
                ExplainerPublicationRpc::new(Arc::clone(&self.0)),
            ))
            .with_service(NativeExplainerServiceServer::new(NativeExplainer::new(
                Arc::clone(&self.0),
            )))
            .with_service(ExplainerServiceServer::new(ExplainerFollowUps::new(
                Arc::clone(&self.0),
            )))
    }
}
